// Which service alerts concern a route, and how to recognise the same alert later. Pure.

import type { RtAlert } from "./gtfs/rt.js";
import { CAUSES, EFFECTS } from "./gtfs/rt.js";
import { normalize } from "./stops.js";
import type { Disruption } from "./types.js";

/** What a route touches on a given day. */
export interface AlertContext {
  routeIds: Set<string>;
  stopIds: Set<string>;
  tripIds: Set<string>;
  trainNumbers: Set<string>;
  /** Station names of the route (any form; normalized here). */
  stationNames: string[];
  /** The day being looked at, as [start, end) epoch seconds. */
  window: [number, number];
}

export type MatchKind = "train" | "line" | "stop" | "mention";

/** Plain text from feed HTML. */
export function plain(s: string): string {
  return s.replace(/<[^>]*>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&[a-z]+;/g, " ").replace(/\s+/g, " ").trim();
}

/** Train numbers in an SNCF-style trip id ("OCESN878981F", "…SN17410FERRE…"). */
export function trainNumberOfTrip(id: string): string | undefined {
  return /S[NA](\d{3,6})F/.exec(id)?.[1];
}

/** Train numbers written in alert text ("TER 17410", "train n°886179"). */
export function trainNumbersInText(text: string): string[] {
  return [...text.matchAll(/\b(?:TER|TGV|IC|Intercit[eé]s|train|trains|n°|no\.?)\s*(?:n°\s*)?(\d{4,6})\b/gi)].map((m) => m[1]);
}

const pickLang = (t: Record<string, string>) => t.fr ?? t.en ?? t[""] ?? Object.values(t)[0] ?? "";

export interface AlertMatch {
  kind: MatchKind;
  /** Our train numbers the alert names. */
  trains: string[];
}

/**
 * How an alert concerns the route, or undefined if it doesn't. `window` filters on the
 * alert's publication periods; dates written in the text are checked by the caller.
 */
export function matchAlert(a: RtAlert, ctx: AlertContext): AlertMatch | undefined {
  const [from, to] = ctx.window;
  if (a.periods.length && !a.periods.some((p) => (p.start ?? 0) < to && (p.end ?? Infinity) > from)) return undefined;
  const text = plain(`${pickLang(a.header)} ${pickLang(a.description)}`);
  const trains = [...new Set([
    ...a.trips.map((t) => trainNumberOfTrip(t) ?? "").filter((n) => ctx.trainNumbers.has(n)),
    ...trainNumbersInText(text).filter((n) => ctx.trainNumbers.has(n)),
  ])];
  if (trains.length || a.trips.some((t) => ctx.tripIds.has(t))) return { kind: "train", trains };
  if (a.routes.some((r) => ctx.routeIds.has(r))) return { kind: "line", trains };
  if (a.stops.some((s) => ctx.stopIds.has(s))) return { kind: "stop", trains };
  // Trip-specific alerts about other trains are not ours even if they name our station.
  if (a.trips.length) return undefined;
  const t = ` ${normalize(text)} `;
  if (ctx.stationNames.some((n) => n.length >= 6 && t.includes(` ${n} `))) return { kind: "mention", trains };
  return undefined;
}

/** Turn a matched alert into a Disruption with a stable key for "already told". */
export function toDisruption(network: string, a: RtAlert, match: AlertMatch, today: string): Disruption {
  let header = plain(pickLang(a.header));
  let description = plain(pickLang(a.description));
  if (description === header) description = "";
  // Some feeds put a generic title ("Plus d'information :") and the news in the description.
  if (description && (header.length < 25 && /[:：]$|^(plus d|information|info)/i.test(header) || !header)) { header = description; description = ""; }
  return {
    network, id: a.id, match: match.kind, trains: match.trains, header, description,
    dates: datesInText(`${header} ${description}`, today),
    routes: a.routes, stops: a.stops, trips: a.trips,
    start: a.periods[0]?.start, end: a.periods[0]?.end,
    effect: a.effect ? EFFECTS[a.effect] : undefined, cause: a.cause ? CAUSES[a.cause] : undefined,
    key: `${network}:${a.id}:${hash(header + description + JSON.stringify(a.periods))}`,
  };
}

/** Short non-cryptographic hash (FNV-1a), so a changed alert gets a new key. */
export function hash(s: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

/** Station names worth looking for in text: drop generic words. */
export function stationKeys(names: string[]): string[] {
  const out = new Set<string>();
  for (const n of names) {
    const k = normalize(n).replace(/^gare (sncf )?(de |d )?/, "").trim();
    if (k.length >= 6) out.add(k);
  }
  return [...out];
}

const MONTHS = ["janvier", "fevrier", "mars", "avril", "mai", "juin", "juillet", "aout", "septembre", "octobre", "novembre", "decembre"];
const MONTH_RE = MONTHS.join("|");

/**
 * Day ranges written in an alert's (French) text: "5-6 décembre", "du 8 au 11 décembre",
 * "le dimanche 13 décembre", "13/12", "15/03/2026". Years default to the one closest to `today`.
 * Returns [from, to] as YYYY-MM-DD.
 */
export function datesInText(text: string, today: string): [string, string][] {
  const t = text.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const [ty, tm] = today.split("-").map(Number);
  const ymd = (d: number, m: number, y?: number) => {
    let year = y ?? ty;
    if (!y) { if (m - tm > 6) year--; else if (tm - m > 6) year++; }
    return `${year}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  };
  const out: [string, string][] = [];
  const used: [number, number][] = [];
  const take = (re: RegExp, f: (m: RegExpMatchArray) => [string, string] | undefined) => {
    for (const m of t.matchAll(re)) {
      const s = m.index!, e = s + m[0].length;
      if (used.some(([a, b]) => s < b && e > a)) continue;
      const r = f(m);
      if (r) { out.push(r); used.push([s, e]); }
    }
  };
  const day = "(\\d{1,2})(?:er)?";
  const wd = "(?:(?:lundi|mardi|mercredi|jeudi|vendredi|samedi|dimanche)\\s+)?";
  // du [jeudi] 26 [novembre] au [vendredi] 4 décembre [2026]
  take(new RegExp(`du\\s+${wd}${day}(?:\\s+(${MONTH_RE}))?\\s+(?:au|jusqu'au)\\s+${wd}${day}\\s+(${MONTH_RE})(?:\\s+(\\d{4}))?`, "g"), (m) => {
    const m2 = MONTHS.indexOf(m[4]) + 1, m1 = m[2] ? MONTHS.indexOf(m[2]) + 1 : m2, y = m[5] ? Number(m[5]) : undefined;
    return [ymd(Number(m[1]), m1, y && m1 > m2 ? y - 1 : y), ymd(Number(m[3]), m2, y)];
  });
  // 5-6 décembre, 5 et 6 décembre
  take(new RegExp(`${day}\\s*(?:-|–|et|au)\\s*${wd}${day}\\s+(${MONTH_RE})(?:\\s+(\\d{4}))?`, "g"), (m) => {
    const mo = MONTHS.indexOf(m[3]) + 1, y = m[4] ? Number(m[4]) : undefined;
    return [ymd(Number(m[1]), mo, y), ymd(Number(m[2]), mo, y)];
  });
  // 13 décembre [2026]
  take(new RegExp(`${day}\\s+(${MONTH_RE})(?:\\s+(\\d{4}))?`, "g"), (m) => {
    const d = ymd(Number(m[1]), MONTHS.indexOf(m[2]) + 1, m[3] ? Number(m[3]) : undefined);
    return [d, d];
  });
  // 13/12 or 15/03/2026
  take(/\b(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/g, (m) => {
    const d = Number(m[1]), mo = Number(m[2]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return undefined;
    const x = ymd(d, mo, m[3] ? Number(m[3]) : undefined);
    return [x, x];
  });
  // Drop ranges contained in another one ("5-6 décembre … samedi 5 décembre").
  const uniq = out.filter(([a, b], i) => !out.some(([c, d], j) => j !== i && c <= a && b <= d && (c < a || b < d || j < i)));
  return uniq.sort((x, y) => x[0].localeCompare(y[0]));
}

/** Days (YYYY-MM-DD) in the ranges, capped at `max` days. */
export function daysIn(ranges: [string, string][], max = 31): string[] {
  const out: string[] = [];
  for (const [a, b] of ranges) {
    for (let t = Date.parse(a + "T12:00:00Z"); t <= Date.parse(b + "T12:00:00Z") && out.length < max; t += 86400000) {
      out.push(new Date(t).toISOString().slice(0, 10));
    }
  }
  return out;
}

/** Whether `date` falls in any of the ranges (true when there are none). */
export function onDate(ranges: [string, string][], date: string): boolean {
  return !ranges.length || ranges.some(([a, b]) => a <= date && date <= b);
}

/**
 * Train numbers an alert says will not run (effect NO_SERVICE, or "supprimé", "annulé",
 * "ne circule pas" in the text), among `known`. Alerts about part of the trains of a
 * line ("certains trains") are left to the planner's live data.
 */
export function cancelledTrains(a: RtAlert, known: Set<string>): string[] {
  const text = plain(`${pickLang(a.header)} ${pickLang(a.description)}`);
  const cancels = a.effect === 1 || /supprim|suppression|annul|ne circule(ra)? pas|cancel/i.test(text);
  if (!cancels) return [];
  const named = [...a.trips.map((t) => trainNumberOfTrip(t) ?? ""), ...trainNumbersInText(text)].filter((n) => known.has(n));
  // A notice that lists many trains is usually about works on part of the line, not these exact trips.
  return named.length && named.length <= 3 ? [...new Set(named)] : [];
}
