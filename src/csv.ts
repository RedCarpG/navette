// Minimal RFC 4180 CSV reading for GTFS files.

/** Split one CSV line (no embedded newlines) into fields. */
export function splitCsvLine(line: string): string[] {
  if (!line.includes('"')) return line.split(",");
  const out: string[] = [];
  let cur = "";
  let q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++; } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") { out.push(cur); cur = ""; }
    else cur += c;
  }
  out.push(cur);
  return out;
}

/**
 * Iterate the rows of a CSV text as objects keyed by header. `keep` lets callers
 * skip rows cheaply before the line is split (it receives the raw line).
 */
export function* csvRows(text: string, keep?: (rawLine: string) => boolean): Generator<Record<string, string>> {
  let start = text.charCodeAt(0) === 0xfeff ? 1 : 0;
  let end = text.indexOf("\n", start);
  if (end < 0) end = text.length;
  const header = splitCsvLine(text.slice(start, end).replace(/\r$/, "")).map((h) => h.trim());
  start = end + 1;
  while (start < text.length) {
    end = text.indexOf("\n", start);
    if (end < 0) end = text.length;
    const raw = text.slice(start, end).replace(/\r$/, "");
    start = end + 1;
    if (!raw || (keep && !keep(raw))) continue;
    const f = splitCsvLine(raw);
    const row: Record<string, string> = {};
    for (let i = 0; i < header.length; i++) row[header[i]] = f[i] ?? "";
    yield row;
  }
}
