// Service-day time helpers. GTFS times are "HH:MM:SS" counted from the
// service day's local midnight and may exceed 24:00:00.

export const DEFAULT_TZ = "Europe/Paris";

/** Offset of `tz` from UTC, in seconds, at the given instant. */
export function tzOffset(epochMs: number, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  }).formatToParts(new Date(epochMs));
  const get = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get("year"), get("month") - 1, get("day"), get("hour"), get("minute"), get("second"));
  return Math.round((asUtc - Math.floor(epochMs / 1000) * 1000) / 1000);
}

/** Epoch seconds of local midnight of `date` (YYYY-MM-DD) in `tz` (offset taken at noon). */
export function localMidnight(date: string, tz = DEFAULT_TZ): number {
  const [y, m, d] = date.split("-").map(Number);
  const noonUtc = Date.UTC(y, m - 1, d, 12);
  return Date.UTC(y, m - 1, d) / 1000 - tzOffset(noonUtc, tz);
}

/** "08:20" / "8:20:30" / "25:10:00" -> seconds after midnight. */
export function parseClock(s: string): number {
  const [h, m, sec] = s.trim().split(":").map(Number);
  return h * 3600 + (m || 0) * 60 + (sec || 0);
}

/** Epoch seconds -> "08:20" in `tz`. */
export function clock(epoch: number, tz = DEFAULT_TZ): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .format(new Date(epoch * 1000));
}

/** Today (or now + days) as YYYY-MM-DD in `tz`. */
export function localDate(epochMs = Date.now(), tz = DEFAULT_TZ, addDays = 0): string {
  const d = new Date(epochMs + addDays * 86400000);
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

/** YYYY-MM-DD -> "mon".."sun". */
export function weekday(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return ["sun", "mon", "tue", "wed", "thu", "fri", "sat"][new Date(Date.UTC(y, m - 1, d)).getUTCDay()];
}
