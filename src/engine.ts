// Node-side glue: registry + config + cached indexes + live feeds -> plans.

import { createHash } from "node:crypto";
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildIndex, getGtfsZip, readStops, type NetworkIndex } from "./gtfs/static.js";
import { fetchFeed, type RtFeed, CAUSES, EFFECTS } from "./gtfs/rt.js";
import { findNetwork, type Registry } from "./networks.js";
import { planRoute, type Plan, type PlanOption } from "./plan.js";
import { applyRealtime, legDepartures } from "./timetable.js";
import { resolveStopIds } from "./stops.js";
import { DEFAULT_TZ, localDate, localMidnight, parseClock } from "./time.js";
import { isWalk, legOptions, rideTarget, type Config, type Disruption, type RideLeg, type Route } from "./types.js";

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
}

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
    const key = createHash("sha1").update(zip.length + ":" + source + ":" + [...watched].sort().join(",")).digest("hex").slice(0, 12);
    const file = join(dir, `${netId}.index.${key}.json`);
    let index: NetworkIndex;
    try {
      index = JSON.parse(await readFile(file, "utf8")) as NetworkIndex;
    } catch {
      opt.log?.(`${netId}: indexing timetable…`);
      index = buildIndex(netId, zip, watched, source);
      await writeFile(file, JSON.stringify(index));
    }
    out.set(netId, index);
  }
  return out;
}

/** Trip-update and alert feeds for the networks that have them. Failures are reported, not thrown. */
export async function loadLive(reg: Registry, networks: Iterable<string>, log?: (m: string) => void) {
  const trips = new Map<string, RtFeed>();
  const alerts = new Map<string, RtFeed>();
  await Promise.all([...networks].map(async (id) => {
    const rt = findNetwork(reg, id).realtime ?? {};
    if (rt.trip_updates) await fetchFeed(rt.trip_updates).then((f) => trips.set(id, f), (e) => log?.(`${id}: live data unavailable (${e.message})`));
    if (rt.service_alerts) await fetchFeed(rt.service_alerts).then((f) => alerts.set(id, f), (e) => log?.(`${id}: alerts unavailable (${e.message})`));
  }));
  return { trips, alerts };
}

export interface RoutePlan {
  route: Route;
  date: string;
  plans: Plan[];
  disruptions: Disruption[];
  /** Networks whose departures are timetable-only (no live feed). */
  timetableOnly: string[];
  feedWarnings: string[];
  stopName: (network: string, id: string) => string;
}

/** Plan a route for a date. Live data is used when the date is today. */
export async function planFor(route: Route, date: string, cfg: Config, opt: EngineOptions & { live?: boolean } = {}): Promise<RoutePlan> {
  const tz = cfg.timezone ?? DEFAULT_TZ;
  const reg = await loadRegistry(cfg.region);
  const indexes = await loadIndexes(reg, cfg.routes, opt);
  const isToday = date === localDate(Date.now(), tz);
  const live = opt.live !== false && isToday
    ? await loadLive(reg, indexes.keys(), opt.log)
    : { trips: new Map<string, RtFeed>(), alerts: new Map<string, RtFeed>() };

  const routeIds = new Set<string>();
  const options: PlanOption[][] = route.legs.map((leg) => legOptions(leg).map((o): PlanOption => {
    if (isWalk(o)) return { kind: "walk", minutes: o.walk_minutes };
    const index = indexes.get(o.network)!;
    let deps = legDepartures(index, o, date, tz);
    const feed = live.trips.get(o.network);
    if (feed) deps = applyRealtime(deps, feed, index, date);
    deps.forEach((d) => routeIds.add(d.routeId));
    return { kind: "ride", leg: o, departures: deps };
  }));

  let anchor: { leg: number; times: number[] } | undefined;
  route.legs.forEach((leg, i) => {
    for (const o of legOptions(leg)) if (!isWalk(o) && o.prefer_departures?.length && !anchor) {
      anchor = { leg: i, times: o.prefer_departures.map((t) => localMidnight(date, tz) + parseClock(t)) };
    }
  });
  const base = localMidnight(date, tz);
  const plans = planRoute(options, {
    transferMinutes: route.min_transfer_minutes,
    anchor,
    departAt: route.depart_at ? base + parseClock(route.depart_at) : undefined,
    arriveBy: route.arrive_by ? base + parseClock(route.arrive_by) : undefined,
  });

  // Alerts that name one of the route's lines or stops and are active that day.
  const dayStart = base, dayEnd = base + 86400;
  const stopIds = new Set([...indexes.values()].flatMap((i) => i.watched));
  const disruptions: Disruption[] = [];
  for (const [net, feed] of live.alerts) for (const a of feed.alerts) {
    if (!a.routes.some((r) => routeIds.has(r)) && !a.stops.some((s) => stopIds.has(s))) continue;
    if (a.periods.length && !a.periods.some((p) => (p.start ?? 0) < dayEnd && (p.end ?? Infinity) > dayStart)) continue;
    disruptions.push({
      network: net, id: a.id, header: a.header.fr ?? a.header.en ?? Object.values(a.header)[0] ?? "",
      description: a.description.fr ?? a.description.en ?? Object.values(a.description)[0] ?? "",
      routes: a.routes, stops: a.stops, trips: a.trips,
      start: a.periods[0]?.start, end: a.periods[0]?.end,
      effect: a.effect ? EFFECTS[a.effect] : undefined, cause: a.cause ? CAUSES[a.cause] : undefined,
    });
  }

  const feedWarnings: string[] = [];
  for (const [id, ix] of indexes) {
    if (ix.feedEnd && ix.feedEnd < localDate(Date.now(), tz, 7)) feedWarnings.push(`${id}: timetable data ends ${ix.feedEnd}`);
  }
  const names = new Map([...indexes].map(([id, ix]) => [id, new Map(ix.stops.map((s) => [s.id, s.name]))]));
  return {
    route, date, plans, disruptions,
    timetableOnly: [...indexes.keys()].filter((id) => !live.trips.has(id)),
    feedWarnings,
    stopName: (network, id) => names.get(network)?.get(id) ?? id,
  };
}
