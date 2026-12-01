// Turning what the user says ("家", "Gare du Sud", "43.70,7.26", an address) into stops to start or end at.

import { stopsNear, type DayGraph, type Endpoint } from "./router.js";
import { distance, normalize } from "./stops.js";

/** A saved place in the config: a stop name (optionally in one network), coordinates, or an address. */
export type PlaceSpec = string | { stop?: string; network?: string; lat?: number; lon?: number; address?: string };

export interface ResolvedPlace {
  label: string;
  how: "place" | "stop" | "coords" | "address";
  endpoints: Endpoint[];
  lat?: number;
  lon?: number;
}

export class PlaceError extends Error {
  constructor(message: string, readonly candidates: string[] = []) {
    super(message);
  }
}

/** Looks an address up; returns coordinates or undefined. */
export type Geocoder = (query: string) => Promise<{ lat: number; lon: number; label: string } | undefined>;

/** OpenStreetMap Nominatim, limited to France and Monaco. One request per call; their usage policy asks for at most one per second. */
export const nominatim: Geocoder = async (query) => {
  const url = `https://nominatim.openstreetmap.org/search?format=jsonv2&limit=1&countrycodes=fr,mc&q=${encodeURIComponent(query)}`;
  const res = await fetch(url, { headers: { "User-Agent": "navette (https://github.com/RedCarpG/navette-commute-planner)", "Accept-Language": "fr" } });
  if (!res.ok) throw new Error(`address lookup failed: HTTP ${res.status}`);
  const [hit] = (await res.json()) as { lat: string; lon: string; display_name: string }[];
  return hit ? { lat: Number(hit.lat), lon: Number(hit.lon), label: hit.display_name.split(",").slice(0, 3).join(",") } : undefined;
};

/** Stops whose name matches: exact (normalized) first, otherwise containing every word. Optionally in one network. */
function stopMatches(g: DayGraph, name: string, network?: string): number[] {
  const q = normalize(name);
  const inNet = (i: number) => !network || g.stops[i].network === network;
  const idx = g.stops.map((_, i) => i).filter(inNet);
  const exact = idx.filter((i) => normalize(g.stops[i].name) === q);
  if (exact.length) return exact;
  const words = q.split(" ").filter(Boolean);
  return idx.filter((i) => {
    const n = ` ${normalize(g.stops[i].name)} `;
    return words.every((w) => n.includes(` ${w}`));
  });
}

function fromStops(g: DayGraph, hits: number[], label: string, how: ResolvedPlace["how"]): ResolvedPlace {
  // Stops that lie far apart are different places, even when they share a name ("Gare"): ask which one.
  const names = [...new Set(hits.map((i) => g.stops[i].name))];
  const first = g.stops[hits[0]];
  const spread = Math.max(...hits.map((i) => distance(first, g.stops[i])));
  if (names.length > 1 && spread > 800) throw new PlaceError(`"${label}" matches several places`, names.slice(0, 8));
  if (spread > 1500) throw new PlaceError(`"${label}" is the name of stops in several places; say which (add the town or the line)`);
  const s = g.stops[hits[0]];
  return { label: names.length === 1 ? names[0] : label, how, endpoints: hits.map((stop) => ({ stop, walk: 0 })), lat: s.lat, lon: s.lon };
}

/** Resolve a place name, stop name, "lat,lon" or address to endpoints in the graph. */
export async function resolvePlace(g: DayGraph, query: string, places: Record<string, PlaceSpec> = {}, geocode: Geocoder = nominatim): Promise<ResolvedPlace> {
  const q = query.trim();
  const saved = places[q];
  if (saved !== undefined) {
    const spec = typeof saved === "string" ? { stop: saved } : saved;
    if (spec.lat !== undefined && spec.lon !== undefined) return near(g, spec.lat, spec.lon, q, "place");
    if (spec.stop) {
      const hits = stopMatches(g, spec.stop, spec.network);
      if (!hits.length) throw new PlaceError(`saved place "${q}": no stop named "${spec.stop}"`);
      return { ...fromStops(g, hits, spec.stop, "place"), label: q };
    }
    if (spec.address) return address(g, spec.address, q, geocode);
  }
  const coords = /^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/.exec(q);
  if (coords) return near(g, Number(coords[1]), Number(coords[2]), q, "coords");
  const hits = stopMatches(g, q);
  if (hits.length) return fromStops(g, hits, q, "stop");
  return address(g, q, q, geocode);
}

function near(g: DayGraph, lat: number, lon: number, label: string, how: ResolvedPlace["how"]): ResolvedPlace {
  const endpoints = stopsNear(g, lat, lon, 700);
  if (!endpoints.length) throw new PlaceError(`no stop within 700 m of ${label}`);
  return { label, how, endpoints, lat, lon };
}

async function address(g: DayGraph, query: string, label: string, geocode: Geocoder): Promise<ResolvedPlace> {
  let hit: Awaited<ReturnType<Geocoder>>;
  try {
    hit = await geocode(query);
  } catch (e) {
    throw new PlaceError(`"${query}" is not a stop name, and the address lookup (OpenStreetMap) failed: ${(e as Error).message}`);
  }
  if (!hit) throw new PlaceError(`no stop or address found for "${query}"`);
  return { ...near(g, hit.lat, hit.lon, label, "address"), label: label === query ? hit.label : label };
}

