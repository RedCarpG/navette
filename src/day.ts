// One route on one day, computed from a DayPack: departures already cut from the timetable,
// plus live data and alerts. Pure apart from fetch (fetchLive), so it runs in Node and in Workers.
//
// The desktop builds packs from GTFS (engine.ts buildDayPack) and can hand them to a server,
// which then plans with planDay() and live feeds without touching any timetable file.

import { cancelledTrains, daysIn, matchAlert, onDate, stationKeys, toDisruption, type AlertContext } from "./alerts.js";
import { fetchFeed, type RtFeed } from "./gtfs/rt.js";
import { planRoute, type Plan, type PlanOption } from "./plan.js";
import { DEFAULT_TZ, localDate, localMidnight, parseClock, weekday } from "./time.js";
import { applyRealtime } from "./timetable.js";
import { isWalk, legOptions, type Departure, type Disruption, type Route } from "./types.js";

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

/** Where a network's live feeds are, and which other networks' feeds also cover its vehicles. */
export interface FeedSpec {
  id: string;
  trip_updates?: string;
  service_alerts?: string;
  also_live?: string[];
}

/** Everything needed to plan one route on one day without the timetable files. JSON-serialisable. */
export interface DayPack {
  v: 1;
  route: Route;
  date: string;
  tz: string;
  /** Per leg, per option: walking, or the day's departures (timetable times, no live data). */
  options: ({ kind: "walk"; minutes: number } | { kind: "ride"; network: string; departures: Departure[] })[][];
  /** network -> stop id -> name, for the stops the departures use. */
  stopNames: Record<string, Record<string, string>>;
  /** Stops of the route (all platforms), for matching alerts. */
  stopIds: string[];
  /** Station names of the route, for spotting them in alert text. */
  stationNames: string[];
  /** Live feeds of the networks the route uses and the ones they borrow from. */
  feeds: FeedSpec[];
  /** network -> last day of its timetable. */
  feedEnds: Record<string, string | undefined>;
}

export interface LiveData {
  trips: Map<string, RtFeed>;
  alerts: Map<string, RtFeed>;
}

export const noLive = (): LiveData => ({ trips: new Map(), alerts: new Map() });

/** Fetch the trip-update and alert feeds. Failures are reported, not thrown. */
export async function fetchLive(feeds: FeedSpec[], log?: (m: string) => void, init?: RequestInit): Promise<LiveData> {
  const live = noLive();
  await Promise.all(feeds.map(async (f) => {
    if (f.trip_updates) await fetchFeed(f.trip_updates, init).then((x) => live.trips.set(f.id, x), (e: Error) => log?.(`${f.id}: live data unavailable (${e.message})`));
    if (f.service_alerts) await fetchFeed(f.service_alerts, init).then((x) => live.alerts.set(f.id, x), (e: Error) => log?.(`${f.id}: alerts unavailable (${e.message})`));
  }));
  return live;
}

/** A network's own trip updates plus the borrowed ones (own entries win). */
export function mergedTrips(feeds: FeedSpec[], id: string, trips: Map<string, RtFeed>): RtFeed | undefined {
  const own = trips.get(id);
  const borrowed = (feeds.find((f) => f.id === id)?.also_live ?? []).map((x) => trips.get(x)).filter((f): f is RtFeed => !!f);
  if (!own && !borrowed.length) return undefined;
  return {
    timestamp: Math.max(own?.timestamp ?? 0, ...borrowed.map((f) => f.timestamp)),
    tripUpdates: [...borrowed.flatMap((f) => f.tripUpdates), ...(own?.tripUpdates ?? [])],
    alerts: [],
  };
}

/** Networks a pack's route rides on. */
export const packNetworks = (pack: DayPack) => [...new Set(pack.options.flat().flatMap((o) => (o.kind === "ride" ? [o.network] : [])))];

/**
 * Plan a pack. Live trip data is applied when the pack's date is today (by `nowMs`); alerts are
 * used for whatever `live` holds (the caller fetches them for today and tomorrow).
 */
export function planDay(pack: DayPack, live: LiveData, nowMs = Date.now()): RoutePlan {
  const { route, date } = pack;
  const tz = pack.tz || DEFAULT_TZ;
  const today = localDate(nowMs, tz);
  const useLive = date === today && live.trips.size > 0;
  const used = packNetworks(pack);
  const base = localMidnight(date, tz);

  const all: Departure[] = [];
  const options: PlanOption[][] = pack.options.map((opts, li) => {
    const leg = route.legs[li];
    const rides = leg ? legOptions(leg).filter((o) => !isWalk(o)) : [];
    return opts.map((o): PlanOption => {
      if (o.kind === "walk") return { kind: "walk", minutes: o.minutes };
      const rideLeg = rides.shift() ?? { network: o.network, from: "", to: "" };
      let deps = o.departures;
      const feed = useLive ? mergedTrips(pack.feeds, o.network, live.trips) : undefined;
      if (feed) deps = applyRealtime(deps, feed, undefined, date);
      all.push(...deps);
      return { kind: "ride", leg: rideLeg as Extract<PlanOption, { kind: "ride" }>["leg"], departures: deps };
    });
  });

  // Trains an alert says won't run, for this day.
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

  const ctx: AlertContext = {
    routeIds: new Set(all.map((d) => d.routeId)),
    stopIds: new Set(pack.stopIds),
    tripIds: new Set(inBand.map((d) => d.tripId)),
    trainNumbers: new Set(inBand.map((d) => d.trainNumber).filter((n): n is string => !!n)),
    stationNames: stationKeys(pack.stationNames),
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
  for (const id of used) {
    const end = pack.feedEnds[id];
    if (!end) continue;
    if (end < date) feedWarnings.push({ network: id, ends: end, covered: false });
    else if (end < localDate(nowMs, tz, 7)) feedWarnings.push({ network: id, ends: end, covered: true });
  }
  return {
    route, date, plans, disruptions, upcoming,
    cancelled: inBand.filter((d) => d.cancelled),
    trains: Object.fromEntries(inBand.filter((d) => d.trainNumber).map((d) => [d.trainNumber!, d])),
    timetableOnly: useLive ? used.filter((id) => !mergedTrips(pack.feeds, id, live.trips)) : used,
    feedWarnings, live: useLive,
    stopName: (network, id) => pack.stopNames[network]?.[id] ?? id,
  };
}

/**
 * A smaller pack for sending elsewhere: departures more than `hours` away from when the route is
 * used (its usual departures, depart_at or arrive_by) are dropped. Without any of those it is unchanged.
 */
export function trimPack(pack: DayPack, hours = 3): DayPack {
  const base = localMidnight(pack.date, pack.tz || DEFAULT_TZ);
  const times: number[] = [];
  for (const leg of pack.route.legs) for (const o of legOptions(leg)) if (!isWalk(o)) for (const t of o.prefer_departures ?? []) times.push(base + parseClock(t));
  if (pack.route.depart_at) times.push(base + parseClock(pack.route.depart_at));
  if (pack.route.arrive_by) times.push(base + parseClock(pack.route.arrive_by));
  if (!times.length) return pack;
  const lo = Math.min(...times) - hours * 3600, hi = Math.max(...times) + hours * 3600;
  const used = new Set<string>();
  const options = pack.options.map((opts) => opts.map((o) => {
    if (o.kind === "walk") return o;
    const departures = o.departures.filter((d) => d.dep >= lo && d.dep <= hi);
    for (const d of departures) { used.add(`${o.network}|${d.fromStop}`); used.add(`${o.network}|${d.toStop}`); }
    return { ...o, departures };
  }));
  const stopNames: DayPack["stopNames"] = {};
  for (const [net, names] of Object.entries(pack.stopNames)) {
    stopNames[net] = Object.fromEntries(Object.entries(names).filter(([id]) => used.has(`${net}|${id}`) || pack.stopIds.includes(id)));
  }
  return { ...pack, options, stopNames };
}
