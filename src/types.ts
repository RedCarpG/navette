/** A stop as Navette keeps it (from GTFS stops.txt). */
export interface Stop {
  id: string;
  name: string;
  lat: number;
  lon: number;
  parent?: string;
}

/** Kind of vehicle, from GTFS route_type. */
export type Mode = "tram" | "metro" | "rail" | "bus" | "coach" | "ferry" | "cable" | "other";

/** GTFS route_type (basic and extended) -> Mode. */
export function modeOf(routeType: number | string | undefined): Mode {
  const t = Number(routeType);
  if (!Number.isFinite(t)) return "other";
  if (t === 0 || t === 5 || (t >= 900 && t < 1000)) return "tram";
  if (t === 1 || t === 12 || (t >= 400 && t < 500)) return "metro";
  if (t === 2 || (t >= 100 && t < 200)) return "rail";
  if (t === 3 || t === 11 || (t >= 700 && t < 800) || t === 800) return "bus";
  if (t >= 200 && t < 300) return "coach";
  if (t === 4 || (t >= 1000 && t < 1300)) return "ferry";
  if (t === 6 || t === 7 || (t >= 1300 && t < 1500)) return "cable";
  return "other";
}

/** One planned or live vehicle passage between two stops of a leg. Times are epoch seconds. */
export interface Departure {
  network: string;
  line: string;
  routeId: string;
  /** Kind of vehicle (tram, rail, bus…); a rail line's replacement coaches come out as bus. */
  mode: Mode;
  headsign: string;
  tripId: string;
  fromStop: string;
  toStop: string;
  /** Train number (GTFS trip_short_name), when the network has one. */
  trainNumber?: string;
  /** stop_sequence of fromStop in the trip. */
  fromSeq?: number;
  /** Timetable times. */
  dep: number;
  arr: number;
  /** Real-time estimates, when a feed covers this trip. */
  depLive?: number;
  arrLive?: number;
  cancelled?: boolean;
  /** Set when the cancellation comes from a service alert rather than the live trip data. */
  cancelledByAlert?: string;
  /** True when a real-time feed was read and covered this trip. */
  live: boolean;
}

export interface RideLeg {
  network: string;
  lines?: string[];
  from: string;
  /** Stop to get off at. `towards` is accepted as an alias (ride to the terminus). */
  to?: string;
  towards?: string;
  prefer_departures?: string[];
}
export interface WalkLeg {
  walk_minutes: number;
}
export type LegOption = RideLeg | WalkLeg;
export type Leg = LegOption | { choose: LegOption[] };

export interface Route {
  name: string;
  /** A one-off trip: only on this day (YYYY-MM-DD). */
  date?: string;
  days?: string[];
  depart_at?: string;
  arrive_by?: string;
  min_transfer_minutes?: number;
  legs: Leg[];
  fallbacks?: string[];
}

export interface Config {
  region?: string;
  timezone?: string;
  routes: Route[];
  /** Named places for trip search: "家": "Masséna", "朋友家": { "address": "…" }. */
  places?: Record<string, string | { stop?: string; network?: string; lat?: number; lon?: number; address?: string }>;
  /** Networks to search journeys in (default: the region's networks with a known timetable, plus those the routes use). */
  trip_networks?: string[];
}

/** Whether a route is used on a date (its weekdays, or its one-off date). */
export function routeRunsOn(r: Route, date: string, weekdayOf: (d: string) => string): boolean {
  if (r.date) return r.date === date;
  return !r.days || r.days.includes(weekdayOf(date));
}

/** A service alert relevant to a route. */
export interface Disruption {
  network: string;
  id: string;
  header: string;
  description: string;
  routes: string[];
  stops: string[];
  trips: string[];
  start?: number;
  end?: number;
  effect?: string;
  cause?: string;
  /** How it concerns the route: by train number, line, stop, or because the text names a station. */
  match?: "train" | "line" | "stop" | "mention";
  /** Our train numbers the alert names. */
  trains?: string[];
  /** Day ranges written in the alert's text (YYYY-MM-DD). */
  dates?: [string, string][];
  /** Changes when the alert's text or period changes: use it to say each thing once. */
  key?: string;
}

export const isWalk = (o: LegOption): o is WalkLeg => "walk_minutes" in o;
export const legOptions = (leg: Leg): LegOption[] => ("choose" in leg ? leg.choose : [leg]);
export const rideTarget = (r: RideLeg): string => r.to ?? r.towards ?? "";
