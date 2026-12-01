// Departures for one ride leg on one service day, with real-time overlay. Pure.

import type { NetworkIndex, ServiceCal } from "./gtfs/static.js";
import type { RtFeed, RtTripUpdate } from "./gtfs/rt.js";
import { resolveStopIds } from "./stops.js";
import { DEFAULT_TZ, localMidnight } from "./time.js";
import { modeOf, rideTarget, type Departure, type RideLeg } from "./types.js";


export function serviceActive(cal: ServiceCal | undefined, date: string): boolean {
  if (!cal) return false;
  const ymd = date.replaceAll("-", "");
  if (cal.remove.includes(ymd)) return false;
  if (cal.add.includes(ymd)) return true;
  if (!cal.start || ymd < cal.start || ymd > cal.end) return false;
  const [y, m, d] = date.split("-").map(Number);
  const wd = (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
  return cal.days[wd] === "1";
}

/** Stop ids a leg needs from this network's index (for building the index). */
export function legStopIds(index: Pick<NetworkIndex, "stops">, leg: RideLeg): string[] {
  return [...resolveStopIds(index.stops, leg.from), ...resolveStopIds(index.stops, rideTarget(leg))];
}

export function legDepartures(index: NetworkIndex, leg: RideLeg, date: string, tz = DEFAULT_TZ): Departure[] {
  const from = resolveStopIds(index.stops, leg.from);
  const to = resolveStopIds(index.stops, rideTarget(leg));
  const base = localMidnight(date, tz);
  const arrivals = new Map<string, [number, number, string]>(); // trip -> [seq, arr, stop]
  for (const id of to) for (const [trip, seq, arr] of index.stopTimes[id] ?? []) {
    const prev = arrivals.get(trip);
    if (!prev || seq < prev[0]) arrivals.set(trip, [seq, arr, id]);
  }
  const out: Departure[] = [];
  for (const id of from) for (const [trip, seq, , dep] of index.stopTimes[id] ?? []) {
    const a = arrivals.get(trip);
    if (!a || a[0] <= seq) continue;
    const t = index.trips[trip];
    if (!t || !serviceActive(index.services[t[1]], date)) continue;
    const line = index.routes[t[0]]?.short || index.routes[t[0]]?.long || t[0];
    if (leg.lines?.length && !leg.lines.includes(line)) continue;
    out.push({
      network: index.network, line, routeId: t[0], mode: modeOf(index.routes[t[0]]?.type), headsign: t[2], tripId: trip, fromStop: id, toStop: a[2], fromSeq: seq,
      ...(t[3] ? { trainNumber: t[3] } : {}),
      dep: base + dep, arr: base + a[1], live: false,
    });
  }
  return out.sort((x, y) => x.dep - y.dep);
}

/** Train number in SNCF-style trip ids ("…SN17410FERRE…"), used when ids differ between feeds. */
const trainNumber = (id: string) => /SN(\d+)F/.exec(id)?.[1];

function estimate(tu: RtTripUpdate, stopId: string, sched: number, which: "arr" | "dep"): number | undefined {
  // GTFS-RT: a stop without its own update inherits the delay of the last earlier update.
  let delay: number | undefined;
  for (const s of tu.stops) {
    const time = which === "dep" ? s.departureTime ?? s.arrivalTime : s.arrivalTime ?? s.departureTime;
    const d = which === "dep" ? s.departureDelay ?? s.arrivalDelay : s.arrivalDelay ?? s.departureDelay;
    if (s.stopId === stopId) {
      if (time !== undefined) return time;
      if (d !== undefined) return sched + d;
      break;
    }
    if (d !== undefined) delay = d;
  }
  return delay === undefined ? undefined : sched + delay;
}

/**
 * Overlay a trip-updates feed on departures (returns new objects). Departures the
 * feed shows as already past the boarding stop are dropped.
 */
export function applyRealtime(deps: Departure[], feed: RtFeed, index: Pick<NetworkIndex, "trips"> | undefined, date: string): Departure[] {
  const ymd = date.replaceAll("-", "");
  const byId = new Map<string, RtTripUpdate>();
  const byNumber = new Map<string, RtTripUpdate>();
  for (const tu of feed.tripUpdates) {
    if (!tu.tripId || (tu.startDate && tu.startDate !== ymd)) continue;
    byId.set(tu.tripId, tu);
    const n = trainNumber(tu.tripId);
    if (n) byNumber.set(n, tu);
  }
  return deps.flatMap((d): Departure[] => {
    const tu = byId.get(d.tripId) ?? byNumber.get(d.trainNumber || index?.trips[d.tripId]?.[3] || trainNumber(d.tripId) || "-");
    if (!tu) return [d];
    // Feeds list only the stops still ahead; if every listed stop comes after ours, the vehicle has passed it.
    const own = tu.stops.some((s) => s.stopId === d.fromStop);
    if (!own && d.fromSeq !== undefined && tu.stops.length && tu.stops.every((s) => s.stopSequence !== undefined && s.stopSequence > d.fromSeq!)) return [];
    if (tu.relationship === 3) return [{ ...d, live: true, cancelled: true }];
    const skipped = tu.stops.some((s) => s.relationship === 1 && (s.stopId === d.fromStop || s.stopId === d.toStop));
    return [{
      ...d, live: true, cancelled: skipped || undefined,
      depLive: estimate(tu, d.fromStop, d.dep, "dep"),
      arrLive: estimate(tu, d.toStop, d.arr, "arr"),
    }];
  });
}

export const depTime = (d: Departure) => d.depLive ?? d.dep;
export const arrTime = (d: Departure) => d.arrLive ?? d.arr;
