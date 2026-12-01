// Download a GTFS zip (with caching) and keep only what a set of routes needs.
// Node-only: uses the file system. Everything downstream works on the index.

import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { csvRows } from "../csv.js";
import { currentGtfsUrl, historyGtfsUrl, type NetworkInfo } from "../networks.js";
import type { Stop } from "../types.js";

export interface ServiceCal {
  days: string; // 7 chars, mon..sun, "1"/"0"
  start: string;
  end: string;
  add: string[];
  remove: string[];
}
/** What Navette keeps from one network's GTFS. */
export interface NetworkIndex {
  network: string;
  fetchedAt: string;
  source: string;
  feedEnd?: string;
  stops: Stop[];
  routes: Record<string, { short: string; long: string; type?: string }>;
  /** trip_id -> [route_id, service_id, headsign, short_name] */
  trips: Record<string, [string, string, string, string]>;
  services: Record<string, ServiceCal>;
  /** For the watched stops only: stop_id -> [trip_id, stop_sequence, arrival s, departure s][] */
  stopTimes: Record<string, [string, number, number, number][]>;
  /** Which stop ids the stopTimes were filtered for. */
  watched: string[];
}

const WEEK = ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"];
const secs = (t: string) => {
  const [h, m, s] = t.split(":").map(Number);
  return h * 3600 + m * 60 + (s || 0);
};

export interface CacheOptions {
  dir: string;
  maxAgeDays?: number;
  refresh?: boolean;
  log?: (msg: string) => void;
}

async function download(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

/** Get the network's GTFS zip, from cache when fresh, trying the registry URL, the API, then the backup. */
export async function getGtfsZip(n: NetworkInfo, opt: CacheOptions): Promise<{ zip: Uint8Array; source: string }> {
  await mkdir(opt.dir, { recursive: true });
  const file = join(opt.dir, `${n.id}.zip`);
  const metaFile = join(opt.dir, `${n.id}.zip.json`);
  const maxAge = (opt.maxAgeDays ?? 7) * 86400000;
  if (!opt.refresh) {
    try {
      const st = await stat(file);
      if (Date.now() - st.mtimeMs < maxAge) {
        const meta = JSON.parse(await readFile(metaFile, "utf8")) as { source: string };
        return { zip: new Uint8Array(await readFile(file)), source: meta.source };
      }
    } catch { /* not cached */ }
  }
  const tries: [string, () => Promise<string | undefined>][] = [
    ["registry", async () => n.gtfs],
    ["transport.data.gouv.fr", () => currentGtfsUrl(n)],
    ["transport.data.gouv.fr backup", () => historyGtfsUrl(n)],
  ];
  const errors: string[] = [];
  for (const [label, get] of tries) {
    let url: string | undefined;
    try { url = await get(); } catch (e) { errors.push(`${label}: ${(e as Error).message}`); continue; }
    if (!url) continue;
    try {
      const zip = await download(url);
      unzipSync(zip, { filter: (f) => f.name === "stops.txt" }); // sanity check: it's a zip
      await writeFile(file, zip);
      await writeFile(metaFile, JSON.stringify({ source: url, label, at: new Date().toISOString() }));
      opt.log?.(`${n.id}: downloaded from ${label}`);
      return { zip, source: url };
    } catch (e) {
      errors.push(`${label}: ${(e as Error).message}`);
    }
  }
  // Last resort: a stale cache is better than nothing.
  try {
    const meta = JSON.parse(await readFile(metaFile, "utf8")) as { source: string };
    opt.log?.(`${n.id}: using an old copy (${errors.join("; ")})`);
    return { zip: new Uint8Array(await readFile(file)), source: meta.source };
  } catch {
    throw new Error(`${n.id}: could not download GTFS (${errors.join("; ")})`);
  }
}

/** Read just stops.txt (for searching stops). */
export function readStops(zip: Uint8Array): Stop[] {
  const files = unzipSync(zip, { filter: (f) => f.name === "stops.txt" });
  const out: Stop[] = [];
  for (const r of csvRows(strFromU8(files["stops.txt"]))) {
    out.push({
      id: r.stop_id, name: r.stop_name, lat: Number(r.stop_lat), lon: Number(r.stop_lon),
      ...(r.parent_station ? { parent: r.parent_station } : {}),
    });
  }
  return out;
}

/** Build the index, keeping stop_times only for `watched` stop ids. */
export function buildIndex(network: string, zip: Uint8Array, watched: Set<string>, source: string): NetworkIndex {
  const files = unzipSync(zip, {
    filter: (f) => ["stops.txt", "routes.txt", "trips.txt", "calendar.txt", "calendar_dates.txt", "stop_times.txt", "feed_info.txt"].includes(f.name),
  });
  const text = (name: string) => (files[name] ? strFromU8(files[name]) : "");
  const stops = readStops(zip);
  const routes: NetworkIndex["routes"] = {};
  for (const r of csvRows(text("routes.txt"))) routes[r.route_id] = { short: r.route_short_name, long: r.route_long_name, type: r.route_type };

  // stop_times: filter by raw line before splitting (the file can be huge).
  const stTxt = text("stop_times.txt");
  const stopTimes: NetworkIndex["stopTimes"] = {};
  const keepTrips = new Set<string>();
  const ids = [...watched];
  for (const r of csvRows(stTxt, (raw) => ids.some((id) => raw.includes(id)))) {
    if (!watched.has(r.stop_id)) continue;
    (stopTimes[r.stop_id] ??= []).push([r.trip_id, Number(r.stop_sequence), secs(r.arrival_time || r.departure_time), secs(r.departure_time || r.arrival_time)]);
    keepTrips.add(r.trip_id);
  }

  const trips: NetworkIndex["trips"] = {};
  const keepServices = new Set<string>();
  for (const r of csvRows(text("trips.txt"))) {
    if (!keepTrips.has(r.trip_id)) continue;
    trips[r.trip_id] = [r.route_id, r.service_id, r.trip_headsign ?? "", r.trip_short_name ?? ""];
    keepServices.add(r.service_id);
  }
  const services: NetworkIndex["services"] = {};
  let feedEnd = "";
  for (const r of csvRows(text("calendar.txt"))) {
    if (r.end_date > feedEnd) feedEnd = r.end_date;
    if (!keepServices.has(r.service_id)) continue;
    services[r.service_id] = { days: WEEK.map((d) => r[d] || "0").join(""), start: r.start_date, end: r.end_date, add: [], remove: [] };
  }
  for (const r of csvRows(text("calendar_dates.txt"))) {
    if (r.date > feedEnd) feedEnd = r.date;
    if (!keepServices.has(r.service_id)) continue;
    const s = (services[r.service_id] ??= { days: "0000000", start: "", end: "", add: [], remove: [] });
    (r.exception_type === "1" ? s.add : s.remove).push(r.date);
  }
  for (const r of csvRows(text("feed_info.txt"))) if (r.feed_end_date) feedEnd = r.feed_end_date;
  return {
    network, fetchedAt: new Date().toISOString(), source,
    feedEnd: feedEnd ? `${feedEnd.slice(0, 4)}-${feedEnd.slice(4, 6)}-${feedEnd.slice(6, 8)}` : undefined,
    stops, routes, trips, services, stopTimes, watched: ids.sort(),
  };
}
