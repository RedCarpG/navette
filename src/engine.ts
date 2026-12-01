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
import { fetchFeed, type RtFeed } from "./gtfs/rt.js";
import { cancelledTrains, daysIn, matchAlert, onDate, stationKeys, toDisruption, type AlertContext } from "./alerts.js";
import { findNetwork, type Registry } from "./networks.js";
import { planRoute, type Plan, type PlanOption } from "./plan.js";
import { applyRealtime, legDepartures } from "./timetable.js";
import { resolveStopIds, searchStops } from "./stops.js";
import { DEFAULT_TZ, localDate, localMidnight, parseClock, weekday } from "./time.js";
import { isWalk, legOptions, rideTarget, type Config, type Departure, type Disruption, type RideLeg, type Route, type Stop } from "./types.js";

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

/** Trip-update and alert feeds for the networks (and the networks they borrow live data from). Failures are reported, not thrown. */
export async function loadLive(reg: Registry, networks: Iterable<string>, log?: (m: string) => void) {
  const trips = new Map<string, RtFeed>();
  const alerts = new Map<string, RtFeed>();
  const ids = new Set<string>();
  for (const id of networks) { ids.add(id); for (const x of findNetwork(reg, id).also_live ?? []) ids.add(x); }
  await Promise.all([...ids].map(async (id) => {
    const rt = findNetwork(reg, id).realtime ?? {};
    if (rt.trip_updates) await fetchFeed(rt.trip_updates).then((f) => trips.set(id, f), (e) => log?.(`${id}: live data unavailable (${e.message})`));
    if (rt.service_alerts) await fetchFeed(rt.service_alerts).then((f) => alerts.set(id, f), (e) => log?.(`${id}: alerts unavailable (${e.message})`));
  }));
  return { trips, alerts };
}

/** One feed with a network's own trip updates plus the borrowed ones (own entries win). */
function mergedTrips(reg: Registry, id: string, trips: Map<string, RtFeed>): RtFeed | undefined {
  const own = trips.get(id);
  const borrowed = (findNetwork(reg, id).also_live ?? []).map((x) => trips.get(x)).filter((f): f is RtFeed => !!f);
  if (!own && !borrowed.length) return undefined;
  return {
    timestamp: Math.max(own?.timestamp ?? 0, ...borrowed.map((f) => f.timestamp)),
    tripUpdates: [...borrowed.flatMap((f) => f.tripUpdates), ...(own?.tripUpdates ?? [])],
    alerts: [],
  };
}

/** A network's timetable ends soon (`covered`: the day is still in it) or already ended before the day. */
export interface FeedWarning {
  network: string;
  ends: string;
  covered: boolean;
}

export interface RoutePlan {
  route: Route;
  date: string;
  plans: Plan[];
  disruptions: Disruption[];
  /** Alerts about the next seven days (works, strikes announced ahead), not this day. */
  upcoming: Disruption[];
  /** Departures in the plans' time band that the live feeds show as cancelled. */
  cancelled: Departure[];
  /** Train number -> the departure it is on the route that day (to say which of your trains an alert is about). */
  trains: Record<string, Departure>;
  /** Networks whose departures are timetable-only (no live feed). */
  timetableOnly: string[];
  feedWarnings: FeedWarning[];
  /** Whether live data was used (only for today). */
  live: boolean;
  stopName: (network: string, id: string) => string;
}

/** Plan a route for a date. Live data is used when the date is today; alerts are read for today and tomorrow. */
export async function planFor(route: Route, date: string, cfg: Config, opt: EngineOptions & { live?: boolean } = {}): Promise<RoutePlan> {
  const tz = cfg.timezone ?? DEFAULT_TZ;
  const reg = opt.registry ?? (await loadRegistry(cfg.region));
  const indexes = await loadIndexes(reg, cfg.routes, opt);
  const today = localDate(Date.now(), tz);
  const useLive = opt.live !== false && date === today;
  const readAlerts = opt.live !== false && date >= today && date <= localDate(Date.now(), tz, 1);
  const used = new Set(route.legs.flatMap((l) => legOptions(l).filter((o): o is RideLeg => !isWalk(o)).map((o) => o.network)));
  const live = useLive || readAlerts
    ? await loadLive(reg, used, opt.log)
    : { trips: new Map<string, RtFeed>(), alerts: new Map<string, RtFeed>() };

  const base = localMidnight(date, tz);
  const all: Departure[] = [];
  const options: PlanOption[][] = route.legs.map((leg) => legOptions(leg).map((o): PlanOption => {
    if (isWalk(o)) return { kind: "walk", minutes: o.walk_minutes };
    const index = indexes.get(o.network)!;
    let deps = legDepartures(index, o, date, tz);
    const feed = useLive ? mergedTrips(reg, o.network, live.trips) : undefined;
    if (feed) deps = applyRealtime(deps, feed, index, date);
    all.push(...deps);
    return { kind: "ride", leg: o, departures: deps };
  }));

  // Trains an alert says won't run, for this day (alerts are only read for today and tomorrow).
  const known = new Set(all.map((d) => d.trainNumber).filter((n): n is string => !!n));
  const cancelledBy = new Map<string, string>();
  for (const feed of live.alerts.values()) for (const a of feed.alerts) {
    const active = !a.periods.length || a.periods.some((p) => (p.start ?? 0) < base + 86400 && (p.end ?? Infinity) > base);
    if (!active) continue;
    for (const n of cancelledTrains(a, known)) cancelledBy.set(n, a.id);
  }
  if (cancelledBy.size) for (const opts of options) for (const o of opts) if (o.kind === "ride") {
    o.departures = o.departures.map((d) => (d.trainNumber && cancelledBy.has(d.trainNumber) ? { ...d, cancelled: true, cancelledByAlert: cancelledBy.get(d.trainNumber) } : d));
  }
  all.splice(0, all.length, ...options.flat().flatMap((o) => (o.kind === "ride" ? o.departures : [])));

  let anchor: { leg: number; times: number[] } | undefined;
  route.legs.forEach((leg, i) => {
    for (const o of legOptions(leg)) if (!isWalk(o) && o.prefer_departures?.length && !anchor) {
      anchor = { leg: i, times: o.prefer_departures.map((t) => base + parseClock(t)) };
    }
  });
  const plans = planRoute(options, {
    transferMinutes: route.min_transfer_minutes,
    anchor,
    departAt: route.depart_at ? base + parseClock(route.depart_at) : undefined,
    arriveBy: route.arrive_by ? base + parseClock(route.arrive_by) : undefined,
  });

  // The time band the route is used in: an hour around the plans (whole day if none).
  const ends = plans.filter((p) => p.steps.length).flatMap((p) => [p.start, p.end]);
  const band: [number, number] = ends.length ? [Math.min(...ends) - 3600, Math.max(...ends) + 3600] : [base, base + 86400];
  const inBand = all.filter((d) => d.dep >= band[0] && d.dep <= band[1]);

  const names = new Map([...indexes].map(([id, ix]) => [id, new Map(ix.stops.map((s) => [s.id, s.name]))]));
  const stopIds = new Set<string>();
  const stationNames: string[] = [];
  for (const leg of route.legs) for (const o of legOptions(leg)) {
    if (isWalk(o)) continue;
    const ix = indexes.get(o.network)!;
    for (const q of [o.from, rideTarget(o)]) for (const id of resolveStopIds(ix.stops, q)) {
      stopIds.add(id);
      stationNames.push(names.get(o.network)?.get(id) ?? q);
    }
  }
  const ctx: AlertContext = {
    routeIds: new Set(all.map((d) => d.routeId)),
    stopIds,
    tripIds: new Set(inBand.map((d) => d.tripId)),
    trainNumbers: new Set(inBand.map((d) => d.trainNumber).filter((n): n is string => !!n)),
    stationNames: stationKeys(stationNames),
    window: [Math.max(base, band[0]), Math.min(base + 86400, band[1])],
  };
  const order = { train: 0, line: 1, stop: 2, mention: 3 };
  const seen = new Set<string>();
  const disruptions: Disruption[] = [];
  const upcoming: Disruption[] = [];
  const weekAhead = localDate(Date.parse(date + "T12:00:00Z"), tz, 7);
  for (const [net, feed] of live.alerts) for (const a of feed.alerts) {
    // Look at the alert over the whole coming week: notices are published days ahead.
    const m = matchAlert(a, { ...ctx, window: [ctx.window[0], base + 8 * 86400] });
    if (!m) continue;
    const d = toDisruption(net, a, m, today);
    const dup = `${d.header}|${d.start}`; // the same alert is often in both the regional and the national feed
    if (seen.has(dup)) continue;
    seen.add(dup);
    if (d.dates!.length) {
      if (onDate(d.dates!, date)) disruptions.push(d);
      else if (daysIn(d.dates!).some((x) => x > date && x <= weekAhead && (!route.days || route.days.includes(weekday(x))))) upcoming.push(d);
    } else if (!a.periods.length || a.periods.some((p) => (p.start ?? 0) < ctx.window[1] && (p.end ?? Infinity) > ctx.window[0])) {
      disruptions.push(d);
    }
  }
  disruptions.sort((a, b) => order[a.match!] - order[b.match!]);
  upcoming.sort((a, b) => a.dates![0][0].localeCompare(b.dates![0][0]));

  const feedWarnings: FeedWarning[] = [];
  for (const [id, ix] of indexes) {
    if (!used.has(id) || !ix.feedEnd) continue;
    if (ix.feedEnd < date) feedWarnings.push({ network: id, ends: ix.feedEnd, covered: false });
    else if (ix.feedEnd < localDate(Date.now(), tz, 7)) feedWarnings.push({ network: id, ends: ix.feedEnd, covered: true });
  }
  return {
    route, date, plans, disruptions, upcoming,
    cancelled: inBand.filter((d) => d.cancelled),
    trains: Object.fromEntries(inBand.filter((d) => d.trainNumber).map((d) => [d.trainNumber!, d])),
    timetableOnly: useLive ? [...used].filter((id) => !mergedTrips(reg, id, live.trips)) : [...used],
    feedWarnings, live: useLive,
    stopName: (network, id) => names.get(network)?.get(id) ?? id,
  };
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
