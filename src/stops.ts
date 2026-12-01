import type { Stop } from "./types.js";

/** Lowercase, strip accents, treat - ' / . as spaces. */
export function normalize(s: string): string {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[-'’/.()]/g, " ").replace(/\s+/g, " ").trim();
}

/** Stops whose name contains every word of the query. */
export function searchStops(stops: Stop[], query: string): Stop[] {
  const words = normalize(query).split(" ").filter(Boolean);
  return stops.filter((s) => {
    const n = ` ${normalize(s.name)} `;
    return words.every((w) => n.includes(w));
  });
}

/**
 * Stop ids for a name in a route leg: exact (normalized) name matches if any,
 * otherwise all-words matches; plus children of matched stations.
 */
export function resolveStopIds(stops: Stop[], query: string): Set<string> {
  const q = normalize(query);
  let hits = stops.filter((s) => normalize(s.name) === q);
  if (!hits.length) hits = searchStops(stops, query);
  const ids = new Set(hits.map((s) => s.id));
  for (const s of stops) if (s.parent && ids.has(s.parent)) ids.add(s.id);
  return ids;
}

/** Distance in metres. */
export function distance(a: Stop, b: Stop): number {
  const R = 6371000;
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
