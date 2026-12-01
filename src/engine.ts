// Node-side glue: registry + config + cached indexes + live feeds -> plans.

import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, getGtfsZip, readStops, type NetworkIndex } from "./gtfs/static.js";
import { buildTable, type NetworkTable } from "./gtfs/table.js";
import { buildDayGraph, findJourneys, type DayGraph, type Journey } from "./router.js";
import { resolvePlace, type Geocoder, type ResolvedPlace } from "./places.js";
import { fetchLive, noLive, planDay, type DayPack, type FeedSpec, type FeedWarning, type LiveData, type RoutePlan } from "./day.js";
export type { FeedWarning, RoutePlan } from "./day.js";
import { findNetwork, type Registry } from "./networks.js";
import { legDepartures } from "./timetable.js";
import { resolveStopIds, searchStops } from "./stops.js";
import { DEFAULT_TZ, localDate, localMidnight, parseClock } from "./time.js";
import { isWalk, legOptions, rideTarget, type Config, type RideLeg, type Route, type Stop } from "./types.js";

export const HOME = process.env.NAVETTE_HOME ?? join(homedir(), ".navette");
const PKG = join(dirname(fileURLToPath(import.meta.url)), "..");

export async function loadRegistry(region = "fr-paca"): Promise<Registry> {
  return JSON.parse(await readFile(join(PKG, "networks", `${region}.json`), "utf8")) as Registry;
}

export async function loadConfig(path = process.env.NAVETTE_CONFIG ?? join(HOME, "config.json")): Promise<Config> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as Config;
  } catch (e) {
    throw new Error(`no config at ${path} (copy config.example.json there): ${(e as Error).message}`);
  }
}

export interface EngineOptions {
  cacheDir?: string;
  refresh?: boolean;
  log?: (msg: string) => void;
  /** The network registry; default: networks/<cfg.region>.json next to the package (not available when bundled). */
  registry?: Registry;
}

// Indexes kept in memory between calls (an embedding app plans every few minutes).
const memo = new Map<string, { at: number; index: NetworkIndex }>();
const MEMO_MS = 6 * 3600 * 1000;

/** Ride legs of all routes, grouped by network. */
function ridesByNetwork(routes: Route[]): Map<string, RideLeg[]> {
  const m = new Map<string, RideLeg[]>();
  for (const r of routes) for (const leg of r.legs) for (const o of legOptions(leg)) {
    if (!isWalk(o)) (m.get(o.network) ?? m.set(o.network, []).get(o.network)!).push(o);
  }
  return m;
}

/** Indexes for every network the routes use (cached on disk, rebuilt when the zip or the watched stops change). */
export async function loadIndexes(reg: Registry, routes: Route[], opt: EngineOptions = {}): Promise<Map<string, NetworkIndex>> {
  const dir = opt.cacheDir ?? join(HOME, "cache");
  await mkdir(dir, { recursive: true });
  const out = new Map<string, NetworkIndex>();
  for (const [netId, legs] of ridesByNetwork(routes)) {
    const net = findNetwork(reg, netId);
    const memoKey = `${dir}|${netId}|${JSON.stringify(legs.map((l) => [l.from, rideTarget(l)]))}`;
    const hit = memo.get(memoKey);
    if (hit && !opt.refresh && Date.now() - hit.at < MEMO_MS) { out.set(netId, hit.index); continue; }
    const { zip, source } = await getGtfsZip(net, { dir, refresh: opt.refresh, log: opt.log });
    const stops = readStops(zip);
    const watched = new Set<string>();
    for (const leg of legs) {
      for (const name of [leg.from, rideTarget(leg)]) {
        const ids = resolveStopIds(stops, name);
        if (!ids.size) throw new Error(`${netId}: no stop matches "${name}" (try: navette stops ${netId} "${name}")`);
        ids.forEach((id) => watched.add(id));
      }
    }
    const key = createHash("sha1").update("v2:" + zip.length + ":" + source + ":" + [...watched].sort().join(",")).digest("hex").slice(0, 12);
    const file = join(dir, `${netId}.index.${key}.json`);
    let index: NetworkIndex;
    try {
      index = JSON.parse(await readFile(file, "utf8")) as NetworkIndex;
    } catch {
      opt.log?.(`${netId}: indexing timetable…`);
      index = buildIndex(netId, zip, watched, source);
      await writeFile(file, JSON.stringify(index));
    }
    memo.set(memoKey, { at: Date.now(), index });
    out.set(netId, index);
  }
  return out;
}

/** Live feeds of networks and the networks they borrow from (for DayPack.feeds). */
export function feedSpecs(reg: Registry, networks: Iterable<string>): FeedSpec[] {
  const ids = new Set<string>();
  for (const id of networks) { ids.add(id); for (const x of findNetwork(reg, id).also_live ?? []) ids.add(x); }
  return [...ids].map((id) => {
    const n = findNetwork(reg, id);
    return { id, ...(n.realtime?.trip_updates ? { trip_updates: n.realtime.trip_updates } : {}), ...(n.realtime?.service_alerts ? { service_alerts: n.realtime.service_alerts } : {}), ...(n.also_live?.length ? { also_live: n.also_live } : {}) };
  });
}

/** Trip-update and alert feeds for the networks (and the networks they borrow live data from). Failures are reported, not thrown. */
export async function loadLive(reg: Registry, networks: Iterable<string>, log?: (m: string) => void): Promise<LiveData> {
  return fetchLive(feedSpecs(reg, networks), log);
}

/** Cut one route's day out of the timetables (no live data): what planDay() needs, as plain JSON. */
export async function buildDayPack(route: Route, date: string, cfg: Config, opt: EngineOptions = {}): Promise<DayPack> {
  const tz = cfg.timezone ?? DEFAULT_TZ;
  const reg = opt.registry ?? (await loadRegistry(cfg.region));
  const indexes = await loadIndexes(reg, cfg.routes, opt);
  const used = new Set<string>();
  const stopNames: DayPack["stopNames"] = {};
  const name = (net: string, id: string) => {
    const n = indexes.get(net)?.stops.find((s) => s.id === id)?.name;
    if (n) (stopNames[net] ??= {})[id] = n;
  };
  const options: DayPack["options"] = route.legs.map((leg) => legOptions(leg).map((o) => {
    if (isWalk(o)) return { kind: "walk" as const, minutes: o.walk_minutes };
    used.add(o.network);
    const departures = legDepartures(indexes.get(o.network)!, o, date, tz);
    for (const d of departures) { name(o.network, d.fromStop); name(o.network, d.toStop); }
    return { kind: "ride" as const, network: o.network, departures };
  }));
  const stopIds: string[] = [];
  const stationNames: string[] = [];
  for (const leg of route.legs) for (const o of legOptions(leg)) {
    if (isWalk(o)) continue;
    const ix = indexes.get(o.network)!;
    for (const q of [o.from, rideTarget(o)]) for (const id of resolveStopIds(ix.stops, q)) {
      stopIds.push(id);
      const n = ix.stops.find((s) => s.id === id)?.name ?? q;
      stationNames.push(n);
      (stopNames[o.network] ??= {})[id] = n;
    }
  }
  const feedEnds: DayPack["feedEnds"] = {};
  for (const id of used) feedEnds[id] = indexes.get(id)?.feedEnd;
  return { v: 1, route, date, tz, options, stopNames, stopIds: [...new Set(stopIds)], stationNames, feeds: feedSpecs(reg, used), feedEnds };
}

/** Plan a route for a date. Live data is used when the date is today; alerts are read for today and tomorrow. */
export async function planFor(route: Route, date: string, cfg: Config, opt: EngineOptions & { live?: boolean } = {}): Promise<RoutePlan> {
  const tz = cfg.timezone ?? DEFAULT_TZ;
  const pack = await buildDayPack(route, date, cfg, opt);
  const today = localDate(Date.now(), tz);
  const wantLive = opt.live !== false && date >= today && date <= localDate(Date.now(), tz, 1);
  const live = wantLive ? await fetchLive(pack.feeds, opt.log) : noLive();
  if (date !== today) live.trips.clear(); // live positions only mean something today; alerts are kept for tomorrow
  return planDay(pack, live);
}

/** Search stops by name in one network (downloads its timetable if needed). */
export async function findStops(reg: Registry, network: string, query: string, opt: EngineOptions = {}): Promise<Stop[]> {
  const { zip } = await getGtfsZip(findNetwork(reg, network), { dir: opt.cacheDir ?? join(HOME, "cache"), refresh: opt.refresh, log: opt.log });
  const seen = new Set<string>();
  return searchStops(readStops(zip), query).filter((s) => !seen.has(s.name) && seen.add(s.name));
}

// ---- Journey search (one-off trips) ----

const tableMemo = new Map<string, { at: number; table: NetworkTable }>();
const graphMemo = new Map<string, DayGraph>();

/** Networks searched for trips: configured, or the region's ones with a known timetable plus those the routes use. */
export function tripNetworks(reg: Registry, cfg: Config): string[] {
  if (cfg.trip_networks?.length) return cfg.trip_networks;
  const used = new Set(cfg.routes.flatMap((r) => r.legs.flatMap((l) => legOptions(l).filter((o): o is RideLeg => !isWalk(o)).map((o) => o.network))));
  return reg.networks.filter((n) => n.gtfs && (n.id !== "sncf" || used.has(n.id))).map((n) => n.id).concat([...used].filter((id) => !reg.networks.some((n) => n.id === id && n.gtfs)));
}

/** Whole timetables of networks (cached on disk and in memory). */
export async function loadTables(reg: Registry, ids: string[], opt: EngineOptions = {}): Promise<NetworkTable[]> {
  const dir = opt.cacheDir ?? join(HOME, "cache");
  await mkdir(dir, { recursive: true });
  const out: NetworkTable[] = [];
  for (const id of ids) {
    const net = findNetwork(reg, id);
    const { zip, source } = await getGtfsZip(net, { dir, refresh: opt.refresh, log: opt.log });
    const key = createHash("sha1").update(`table1:${zip.length}:${source}`).digest("hex").slice(0, 12);
    const hit = tableMemo.get(key);
    if (hit && Date.now() - hit.at < MEMO_MS) { out.push(hit.table); continue; }
    const file = join(dir, `${id}.table.${key}.json`);
    let table: NetworkTable;
    try {
      table = JSON.parse(await readFile(file, "utf8")) as NetworkTable;
    } catch {
      opt.log?.(`${id}: indexing the whole timetable for trip search…`);
      table = buildTable(id, zip);
      await writeFile(file, JSON.stringify(table));
    }
    tableMemo.set(key, { at: Date.now(), table });
    out.push(table);
  }
  return out;
}

export interface TripQuery {
  from: string;
  to: string;
  date: string;
  /** "HH:MM": leave at or after. */
  after?: string;
  /** "HH:MM": arrive by. */
  arriveBy?: string;
  count?: number;
}

export interface TripResult {
  from: ResolvedPlace;
  to: ResolvedPlace;
  date: string;
  journeys: Journey[];
  graph: DayGraph;
  /** Epoch seconds of the day's midnight, to turn journey times into clock times. */
  base: number;
  networks: string[];
  feedWarnings: FeedWarning[];
}

/** Search journeys between two places on a day. */
export async function findTrips(q: TripQuery, cfg: Config, opt: EngineOptions & { geocode?: Geocoder } = {}): Promise<TripResult> {
  const tz = cfg.timezone ?? DEFAULT_TZ;
  const reg = opt.registry ?? (await loadRegistry(cfg.region));
  const networks = tripNetworks(reg, cfg);
  const tables = await loadTables(reg, networks, opt);
  const gkey = `${q.date}|${networks.join(",")}|${tables.map((t) => t.trips.length).join(",")}`;
  let graph = graphMemo.get(gkey);
  if (!graph) {
    graph = buildDayGraph(tables, q.date);
    graphMemo.clear(); // one day at a time is enough
    graphMemo.set(gkey, graph);
  }
  const from = await resolvePlace(graph, q.from, cfg.places, opt.geocode);
  const to = await resolvePlace(graph, q.to, cfg.places, opt.geocode);
  const base = localMidnight(q.date, tz);
  const now = Date.now() / 1000;
  const after = q.after ? parseClock(q.after) : q.arriveBy ? undefined : Math.max(0, Math.floor(now - base)); // today: from now; other days: from midnight
  const journeys = findJourneys(graph, from.endpoints, to.endpoints, {
    after: after !== undefined ? Math.max(0, after) : undefined,
    arriveBy: q.arriveBy ? parseClock(q.arriveBy) : undefined,
    count: q.count ?? 3,
  });
  const feedWarnings: FeedWarning[] = tables
    .filter((t) => t.feedEnd && t.feedEnd < q.date)
    .map((t) => ({ network: t.network, ends: t.feedEnd!, covered: false }));
  return { from, to, date: q.date, journeys, graph, base, networks, feedWarnings };
}

/** Turn a found journey into a route used only on that day (so plans, live data and alerts work as for daily routes). */
export function journeyToRoute(j: Journey, g: DayGraph, name: string, date: string): Route {
  const legs: Route["legs"] = [];
  const mins = (s: number) => Math.max(1, Math.round(s / 60));
  if (j.walkStart >= 60) legs.push({ walk_minutes: mins(j.walkStart) });
  let first = true;
  for (const l of j.legs) {
    if (l.kind === "walk") { legs.push({ walk_minutes: mins(l.seconds) }); continue; }
    const leg: RideLeg = { network: l.network, lines: [l.line], from: g.stops[l.from].name, to: g.stops[l.to].name };
    if (first) {
      const h = Math.floor(l.dep / 3600), m = Math.floor((l.dep % 3600) / 60);
      leg.prefer_departures = [`${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`];
      first = false;
    }
    legs.push(leg);
  }
  if (j.walkEnd >= 60) legs.push({ walk_minutes: mins(j.walkEnd) });
  return { name, date, min_transfer_minutes: 2, legs };
}
