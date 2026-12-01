// Journey search over one service day: the Connection Scan Algorithm (CSA) with walking
// between nearby stops. Pure; times are seconds after the day's local midnight.
//
// Earliest arrival is found by scanning the day's connections (one vehicle between two
// consecutive stops) in departure order. Several options come from searching again just after
// the previous option's first departure; "arrive by" collects options and keeps the latest ones.

import type { NetworkTable } from "./gtfs/table.js";
import { distance } from "./stops.js";
import { serviceActive } from "./timetable.js";
import type { Mode, Stop } from "./types.js";

export interface GraphStop extends Stop {
  network: string;
}

export interface DayGraph {
  date: string;
  stops: GraphStop[];
  /** Connections sorted by departure. */
  from: Int32Array;
  to: Int32Array;
  dep: Int32Array;
  arr: Int32Array;
  trip: Int32Array;
  trips: { network: string; line: string; mode: Mode; headsign: string; short: string; routeId: string }[];
  /** Walking between nearby stops: stop -> [other stop, seconds][] */
  walks: [number, number][][];
}

export interface GraphOptions {
  /** Longest walk between two stops for a transfer (metres). */
  maxWalkMeters?: number;
}

/** Walking time for a straight-line distance: 1.2 m/s with 25% detour, at least a minute. */
export const walkSeconds = (meters: number) => Math.max(60, Math.round((meters * 1.25) / 1.2));

/** Cut one service day out of the networks' tables. */
export function buildDayGraph(tables: NetworkTable[], date: string, opt: GraphOptions = {}): DayGraph {
  const stops: GraphStop[] = [];
  const offsets: number[] = [];
  for (const t of tables) {
    offsets.push(stops.length);
    for (const s of t.stops) stops.push({ ...s, network: t.network });
  }
  const trips: DayGraph["trips"] = [];
  const conns: [number, number, number, number, number][] = [];
  tables.forEach((t, ti) => {
    const active = new Map<string, boolean>();
    for (const trip of t.trips) {
      let on = active.get(trip.service);
      if (on === undefined) active.set(trip.service, (on = serviceActive(t.services[trip.service], date)));
      if (!on) continue;
      const r = t.routes[trip.route];
      const id = trips.length;
      trips.push({ network: t.network, line: r?.short || r?.long || trip.route, mode: r?.mode ?? "other", headsign: trip.headsign, short: trip.short, routeId: trip.route });
      for (let i = 0; i + 1 < trip.stops.length; i++) {
        conns.push([offsets[ti] + trip.stops[i], offsets[ti] + trip.stops[i + 1], trip.dep[i], trip.arr[i + 1], id]);
      }
    }
  });
  conns.sort((a, b) => a[2] - b[2] || a[3] - b[3]);
  const n = conns.length;
  const g: DayGraph = {
    date, stops, trips,
    from: new Int32Array(n), to: new Int32Array(n), dep: new Int32Array(n), arr: new Int32Array(n), trip: new Int32Array(n),
    walks: nearbyWalks(stops, opt.maxWalkMeters ?? 400),
  };
  conns.forEach((c, i) => { g.from[i] = c[0]; g.to[i] = c[1]; g.dep[i] = c[2]; g.arr[i] = c[3]; g.trip[i] = c[4]; });
  return g;
}

/** Pairs of stops within `max` metres (grid lookup). */
function nearbyWalks(stops: Stop[], max: number): [number, number][][] {
  const cell = max / 111_000; // degrees of latitude per cell; longitude cells are a bit narrower, still covered by the 3×3 scan
  const grid = new Map<string, number[]>();
  const key = (lat: number, lon: number) => `${Math.floor(lat / cell)}:${Math.floor(lon / cell)}`;
  stops.forEach((s, i) => {
    if (!Number.isFinite(s.lat) || !Number.isFinite(s.lon)) return;
    const k = key(s.lat, s.lon);
    (grid.get(k) ?? grid.set(k, []).get(k)!).push(i);
  });
  const out: [number, number][][] = stops.map(() => []);
  stops.forEach((s, i) => {
    if (!Number.isFinite(s.lat)) return;
    const cy = Math.floor(s.lat / cell), cx = Math.floor(s.lon / cell);
    for (let dy = -1; dy <= 1; dy++) for (let dx = -2; dx <= 2; dx++) {
      for (const j of grid.get(`${cy + dy}:${cx + dx}`) ?? []) {
        if (j === i) continue;
        const d = distance(s, stops[j]);
        if (d <= max) out[i].push([j, walkSeconds(d)]);
      }
    }
  });
  return out;
}

/** Where a journey can start or end: a stop and the walk to/from it (seconds). */
export interface Endpoint {
  stop: number;
  walk: number;
}

export type JourneyLeg =
  | { kind: "walk"; from: number; to: number; seconds: number; start: number; end: number }
  | {
      kind: "ride"; from: number; to: number; dep: number; arr: number;
      network: string; line: string; mode: Mode; headsign: string; trainNumber: string; routeId: string;
    };

export interface Journey {
  legs: JourneyLeg[];
  /** When to leave the starting point (seconds). */
  leave: number;
  /** When you get to the destination. */
  arrive: number;
  rides: number;
  /** Walk from the starting point to the first stop, and from the last stop to the destination (seconds). */
  walkStart: number;
  walkEnd: number;
}

export interface SearchOptions {
  /** Changing between two vehicles at the same stop (seconds). */
  changeSeconds?: number;
}

const NONE = 0, ORIGIN = 1, RIDE = 2, WALK = 3;

/** Earliest arrival leaving the origins at or after `after`. */
export function earliestJourney(g: DayGraph, origins: Endpoint[], dests: Endpoint[], after: number, opt: SearchOptions = {}): Journey | undefined {
  const change = opt.changeSeconds ?? 120;
  const n = g.stops.length;
  const S = new Float64Array(n).fill(Infinity);
  const kind = new Int8Array(n);
  const ja = new Int32Array(n);
  const jb = new Int32Array(n);
  const enter = new Int32Array(g.trips.length).fill(-1);
  const destWalk = new Map<number, number>();
  for (const d of dests) destWalk.set(d.stop, Math.min(d.walk, destWalk.get(d.stop) ?? Infinity));
  let best = Infinity;
  let bestStop = -1;
  const reach = (s: number, t: number) => {
    const w = destWalk.get(s);
    if (w !== undefined && t + w < best) { best = t + w; bestStop = s; }
  };
  const relax = (s: number) => {
    for (const [m, w] of g.walks[s]) {
      if (S[s] + w < S[m]) { S[m] = S[s] + w; kind[m] = WALK; ja[m] = s; jb[m] = w; reach(m, S[m]); }
    }
  };
  for (const o of origins) {
    if (after + o.walk < S[o.stop]) { S[o.stop] = after + o.walk; kind[o.stop] = ORIGIN; jb[o.stop] = o.walk; reach(o.stop, S[o.stop]); }
  }
  for (const o of origins) relax(o.stop);

  // first connection departing at or after `after`
  let lo = 0, hi = g.dep.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (g.dep[mid] < after) lo = mid + 1; else hi = mid; }
  for (let c = lo; c < g.dep.length; c++) {
    const dep = g.dep[c];
    if (dep >= best) break;
    const t = g.trip[c];
    const f = g.from[c];
    if (enter[t] === -1) {
      const ready = S[f] + (kind[f] === RIDE ? change : 0);
      if (ready > dep) continue;
      enter[t] = c;
    }
    const to = g.to[c];
    const arr = g.arr[c];
    if (arr < S[to]) {
      S[to] = arr; kind[to] = RIDE; ja[to] = enter[t]; jb[to] = c;
      reach(to, arr);
      relax(to);
    }
  }
  if (bestStop < 0) return undefined;

  // walk back along the pointers
  const legs: JourneyLeg[] = [];
  let s = bestStop;
  let walkStart = 0;
  for (let guard = 0; guard < 64; guard++) {
    if (kind[s] === RIDE) {
      const e = ja[s], x = jb[s];
      const tr = g.trips[g.trip[e]];
      legs.unshift({ kind: "ride", from: g.from[e], to: s, dep: g.dep[e], arr: g.arr[x], network: tr.network, line: tr.line, mode: tr.mode, headsign: tr.headsign, trainNumber: tr.short, routeId: tr.routeId });
      s = g.from[e];
    } else if (kind[s] === WALK) {
      legs.unshift({ kind: "walk", from: ja[s], to: s, seconds: jb[s], start: S[s] - jb[s], end: S[s] });
      s = ja[s];
    } else {
      if (kind[s] === ORIGIN) walkStart = jb[s];
      break;
    }
    if (kind[s] === NONE) break;
  }
  const rides = legs.filter((l) => l.kind === "ride") as Extract<JourneyLeg, { kind: "ride" }>[];
  if (!rides.length) return undefined; // walking all the way isn't a transit journey
  // Leave as late as the first vehicle allows: walks before it are done just in time.
  const firstRide = legs.findIndex((l) => l.kind === "ride");
  let t = rides[0].dep;
  for (let i = firstRide - 1; i >= 0; i--) {
    const w = legs[i] as Extract<JourneyLeg, { kind: "walk" }>;
    w.end = t; w.start = t - w.seconds; t = w.start;
  }
  const walkEnd = destWalk.get(bestStop) ?? 0;
  return { legs, leave: t - walkStart, arrive: best, rides: rides.length, walkStart, walkEnd };
}

export interface FindOptions extends SearchOptions {
  /** Leave at or after (seconds). */
  after?: number;
  /** Arrive by (seconds); options are the latest that make it. */
  arriveBy?: number;
  /** How many options. */
  count?: number;
}

/** A few journey options: the next ones after `after`, or the latest ones arriving by `arriveBy`. */
export function findJourneys(g: DayGraph, origins: Endpoint[], dests: Endpoint[], opt: FindOptions): Journey[] {
  const count = opt.count ?? 3;
  const out: Journey[] = [];
  const add = (j: Journey) => {
    // A journey that leaves later and arrives no later makes the previous ones pointless.
    while (out.length && out[out.length - 1].arrive >= j.arrive) out.pop();
    out.push(j);
  };
  if (opt.arriveBy !== undefined) {
    let t = opt.arriveBy - 3 * 3600;
    for (let i = 0; i < 40; i++) {
      const j = earliestJourney(g, origins, dests, Math.max(0, t), opt);
      if (!j || j.arrive > opt.arriveBy) break;
      add(j);
      t = firstDep(j) - j.walkStart + 60;
    }
    return out.slice(-count);
  }
  let t = opt.after ?? 0;
  for (let i = 0; i < count * 4 && out.length < count; i++) {
    const j = earliestJourney(g, origins, dests, t, opt);
    if (!j) break;
    if (!out.length || j.arrive > out[out.length - 1].arrive || firstDep(j) > firstDep(out[out.length - 1])) add(j);
    t = firstDep(j) - j.walkStart + 60;
  }
  return out.slice(0, count);
}

const firstDep = (j: Journey) => (j.legs.find((l) => l.kind === "ride") as Extract<JourneyLeg, { kind: "ride" }>).dep;

/** Stops of the graph within `meters` of a point, as endpoints with walking time. */
export function stopsNear(g: DayGraph, lat: number, lon: number, meters = 700): Endpoint[] {
  const p = { id: "", name: "", lat, lon };
  const out: Endpoint[] = [];
  g.stops.forEach((s, i) => {
    const d = distance(p, s);
    if (d <= meters) out.push({ stop: i, walk: d < 30 ? 0 : walkSeconds(d) });
  });
  return out;
}
