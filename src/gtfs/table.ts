// A network's whole timetable in a compact form, for searching journeys (router.ts).
// Built once per GTFS zip and cached on disk; one service day is cut from it per search.

import { unzipSync, strFromU8 } from "fflate";
import { csvRows } from "../csv.js";
import { modeOf, type Mode, type Stop } from "../types.js";
import type { ServiceCal } from "./static.js";

export interface TableTrip {
  route: string;
  service: string;
  headsign: string;
  short: string;
  /** Indices into `stops`, in travel order. */
  stops: number[];
  /** Arrival and departure seconds after midnight, same order as `stops`. */
  arr: number[];
  dep: number[];
}

export interface NetworkTable {
  network: string;
  version: 1;
  feedEnd?: string;
  stops: Stop[];
  routes: Record<string, { short: string; long: string; mode: Mode }>;
  services: Record<string, ServiceCal>;
  trips: TableTrip[];
}

const WEEK = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const secs = (t: string) => {
  const [h, m, s] = t.split(":").map(Number);
  return h * 3600 + m * 60 + (s || 0);
};

export function buildTable(network: string, zip: Uint8Array): NetworkTable {
  const files = unzipSync(zip, {
    filter: (f) => ["stops.txt", "routes.txt", "trips.txt", "calendar.txt", "calendar_dates.txt", "stop_times.txt", "feed_info.txt"].includes(f.name),
  });
  const text = (name: string) => (files[name] ? strFromU8(files[name]) : "");
  const stops: Stop[] = [];
  const stopIdx = new Map<string, number>();
  for (const r of csvRows(text("stops.txt"))) {
    stopIdx.set(r.stop_id, stops.length);
    stops.push({ id: r.stop_id, name: r.stop_name, lat: Number(r.stop_lat), lon: Number(r.stop_lon), ...(r.parent_station ? { parent: r.parent_station } : {}) });
  }
  const routes: NetworkTable["routes"] = {};
  for (const r of csvRows(text("routes.txt"))) routes[r.route_id] = { short: r.route_short_name, long: r.route_long_name, mode: modeOf(r.route_type) };

  const tripMeta = new Map<string, { route: string; service: string; headsign: string; short: string }>();
  for (const r of csvRows(text("trips.txt"))) {
    tripMeta.set(r.trip_id, { route: r.route_id, service: r.service_id, headsign: r.trip_headsign ?? "", short: r.trip_short_name ?? "" });
  }
  // stop_times: gather per trip, then sort by stop_sequence.
  const rows = new Map<string, [number, number, number, number][]>(); // trip -> [seq, stopIdx, arr, dep]
  for (const r of csvRows(text("stop_times.txt"))) {
    const si = stopIdx.get(r.stop_id);
    if (si === undefined || !tripMeta.has(r.trip_id)) continue;
    const a = r.arrival_time || r.departure_time;
    const d = r.departure_time || r.arrival_time;
    if (!a || !d) continue; // untimed stops are skipped (rare in these feeds)
    let list = rows.get(r.trip_id);
    if (!list) rows.set(r.trip_id, (list = []));
    list.push([Number(r.stop_sequence), si, secs(a), secs(d)]);
  }
  const trips: TableTrip[] = [];
  for (const [id, list] of rows) {
    if (list.length < 2) continue;
    list.sort((x, y) => x[0] - y[0]);
    const m = tripMeta.get(id)!;
    trips.push({ ...m, stops: list.map((x) => x[1]), arr: list.map((x) => x[2]), dep: list.map((x) => x[3]) });
  }

  const services: NetworkTable["services"] = {};
  let feedEnd = "";
  for (const r of csvRows(text("calendar.txt"))) {
    if (r.end_date > feedEnd) feedEnd = r.end_date;
    services[r.service_id] = { days: WEEK.map((d) => r[d] || "0").join(""), start: r.start_date, end: r.end_date, add: [], remove: [] };
  }
  for (const r of csvRows(text("calendar_dates.txt"))) {
    if (r.date > feedEnd) feedEnd = r.date;
    const s = (services[r.service_id] ??= { days: "0000000", start: "", end: "", add: [], remove: [] });
    (r.exception_type === "1" ? s.add : s.remove).push(r.date);
  }
  for (const r of csvRows(text("feed_info.txt"))) if (r.feed_end_date) feedEnd = r.feed_end_date;
  return {
    network, version: 1, stops, routes, services, trips,
    feedEnd: feedEnd ? `${feedEnd.slice(0, 4)}-${feedEnd.slice(4, 6)}-${feedEnd.slice(6, 8)}` : undefined,
  };
}
