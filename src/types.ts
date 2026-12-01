/** A stop as Navette keeps it (from GTFS stops.txt). */
export interface Stop {
  id: string;
  name: string;
  lat: number;
  lon: number;
  parent?: string;
}

/** One planned or live vehicle passage between two stops of a leg. Times are epoch seconds. */
export interface Departure {
  network: string;
  line: string;
  routeId: string;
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
