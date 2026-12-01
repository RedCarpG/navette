// GTFS Realtime decoding without dependencies (pure JS, runs in Workers too).
// Only the fields Navette uses are read; everything else is skipped.

class Reader {
  pos = 0;
  constructor(readonly buf: Uint8Array, readonly end = buf.length) {}
  done() { return this.pos >= this.end; }
  varint(): bigint {
    let result = 0n;
    let shift = 0n;
    for (;;) {
      const b = this.buf[this.pos++];
      if (b === undefined) throw new Error("gtfs-rt: truncated varint");
      result |= BigInt(b & 0x7f) << shift;
      if (b < 0x80) return result;
      shift += 7n;
    }
  }
  tag(): [number, number] {
    const t = Number(this.varint());
    return [t >>> 3, t & 7];
  }
  sub(): Reader {
    const len = Number(this.varint());
    const r = new Reader(this.buf, this.pos + len);
    r.pos = this.pos;
    this.pos += len;
    return r;
  }
  string(): string {
    const r = this.sub();
    return new TextDecoder().decode(this.buf.subarray(r.pos, r.end));
  }
  skip(wire: number) {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.sub();
    else if (wire === 5) this.pos += 4;
    else throw new Error(`gtfs-rt: unsupported wire type ${wire}`);
  }
}

const int = (v: bigint) => Number(BigInt.asIntN(64, v));

export interface RtStopTimeUpdate {
  stopSequence?: number;
  stopId?: string;
  arrivalDelay?: number;
  arrivalTime?: number;
  departureDelay?: number;
  departureTime?: number;
  /** 0 SCHEDULED, 1 SKIPPED, 2 NO_DATA */
  relationship: number;
}
export interface RtTripUpdate {
  tripId?: string;
  routeId?: string;
  startDate?: string;
  startTime?: string;
  /** 0 SCHEDULED, 1 ADDED, 2 UNSCHEDULED, 3 CANCELED */
  relationship: number;
  stops: RtStopTimeUpdate[];
}
export interface RtAlert {
  id: string;
  routes: string[];
  stops: string[];
  trips: string[];
  header: Record<string, string>;
  description: Record<string, string>;
  periods: { start?: number; end?: number }[];
  cause?: number;
  effect?: number;
}
export interface RtFeed {
  timestamp: number;
  tripUpdates: RtTripUpdate[];
  alerts: RtAlert[];
}

function event(r: Reader): { delay?: number; time?: number } {
  const e: { delay?: number; time?: number } = {};
  while (!r.done()) {
    const [f, w] = r.tag();
    if (f === 1 && w === 0) e.delay = int(r.varint());
    else if (f === 2 && w === 0) e.time = int(r.varint());
    else r.skip(w);
  }
  return e;
}

function trip(r: Reader, into: { tripId?: string; routeId?: string; startDate?: string; startTime?: string; relationship?: number }) {
  while (!r.done()) {
    const [f, w] = r.tag();
    if (f === 1 && w === 2) into.tripId = r.string();
    else if (f === 2 && w === 2) into.startTime = r.string();
    else if (f === 3 && w === 2) into.startDate = r.string();
    else if (f === 4 && w === 0) into.relationship = Number(r.varint());
    else if (f === 5 && w === 2) into.routeId = r.string();
    else r.skip(w);
  }
}

function stopTimeUpdate(r: Reader): RtStopTimeUpdate {
  const u: RtStopTimeUpdate = { relationship: 0 };
  while (!r.done()) {
    const [f, w] = r.tag();
    if (f === 1 && w === 0) u.stopSequence = Number(r.varint());
    else if (f === 2 && w === 2) { const e = event(r.sub()); u.arrivalDelay = e.delay; u.arrivalTime = e.time; }
    else if (f === 3 && w === 2) { const e = event(r.sub()); u.departureDelay = e.delay; u.departureTime = e.time; }
    else if (f === 4 && w === 2) u.stopId = r.string();
    else if (f === 5 && w === 0) u.relationship = Number(r.varint());
    else r.skip(w);
  }
  return u;
}

function tripUpdate(r: Reader): RtTripUpdate {
  const t: RtTripUpdate = { relationship: 0, stops: [] };
  while (!r.done()) {
    const [f, w] = r.tag();
    if (f === 1 && w === 2) trip(r.sub(), t);
    else if (f === 2 && w === 2) t.stops.push(stopTimeUpdate(r.sub()));
    else r.skip(w);
  }
  return t;
}

function translated(r: Reader): Record<string, string> {
  const out: Record<string, string> = {};
  while (!r.done()) {
    const [f, w] = r.tag();
    if (f === 1 && w === 2) {
      const t = r.sub();
      let text = "";
      let lang = "";
      while (!t.done()) {
        const [g, x] = t.tag();
        if (g === 1 && x === 2) text = t.string();
        else if (g === 2 && x === 2) lang = t.string();
        else t.skip(x);
      }
      out[lang] = text;
    } else r.skip(w);
  }
  return out;
}

function alert(r: Reader, id: string): RtAlert {
  const a: RtAlert = { id, routes: [], stops: [], trips: [], header: {}, description: {}, periods: [] };
  while (!r.done()) {
    const [f, w] = r.tag();
    if (f === 1 && w === 2) {
      const p = r.sub();
      const period: { start?: number; end?: number } = {};
      while (!p.done()) {
        const [g, x] = p.tag();
        if (g === 1 && x === 0) period.start = int(p.varint());
        else if (g === 2 && x === 0) period.end = int(p.varint());
        else p.skip(x);
      }
      a.periods.push(period);
    } else if (f === 5 && w === 2) {
      const e = r.sub();
      while (!e.done()) {
        const [g, x] = e.tag();
        if (g === 2 && x === 2) a.routes.push(e.string());
        else if (g === 5 && x === 2) a.stops.push(e.string());
        else if (g === 4 && x === 2) { const t: { tripId?: string } = {}; trip(e.sub(), t); if (t.tripId) a.trips.push(t.tripId); }
        else e.skip(x);
      }
    } else if (f === 6 && w === 0) a.cause = Number(r.varint());
    else if (f === 7 && w === 0) a.effect = Number(r.varint());
    else if (f === 10 && w === 2) a.header = translated(r.sub());
    else if (f === 11 && w === 2) a.description = translated(r.sub());
    else r.skip(w);
  }
  return a;
}

/** Decode a GTFS-RT FeedMessage. */
export function decodeFeed(buf: Uint8Array): RtFeed {
  const r = new Reader(buf);
  const feed: RtFeed = { timestamp: 0, tripUpdates: [], alerts: [] };
  while (!r.done()) {
    const [f, w] = r.tag();
    if (f === 1 && w === 2) {
      const h = r.sub();
      while (!h.done()) {
        const [g, x] = h.tag();
        if (g === 3 && x === 0) feed.timestamp = int(h.varint());
        else h.skip(x);
      }
    } else if (f === 2 && w === 2) {
      const e = r.sub();
      let id = "";
      while (!e.done()) {
        const [g, x] = e.tag();
        if (g === 1 && x === 2) id = e.string();
        else if (g === 3 && x === 2) feed.tripUpdates.push(tripUpdate(e.sub()));
        else if (g === 5 && x === 2) feed.alerts.push(alert(e.sub(), id));
        else e.skip(x);
      }
    } else r.skip(w);
  }
  return feed;
}

export const EFFECTS = ["", "NO_SERVICE", "REDUCED_SERVICE", "SIGNIFICANT_DELAYS", "DETOUR", "ADDITIONAL_SERVICE",
  "MODIFIED_SERVICE", "OTHER_EFFECT", "UNKNOWN_EFFECT", "STOP_MOVED", "NO_EFFECT", "ACCESSIBILITY_ISSUE"];
export const CAUSES = ["", "UNKNOWN_CAUSE", "OTHER_CAUSE", "TECHNICAL_PROBLEM", "STRIKE", "DEMONSTRATION", "ACCIDENT",
  "HOLIDAY", "WEATHER", "MAINTENANCE", "CONSTRUCTION", "POLICE_ACTIVITY", "MEDICAL_EMERGENCY"];

/** Fetch and decode a feed (plain fetch; works in Node 20+ and Workers). */
export async function fetchFeed(url: string, init?: RequestInit): Promise<RtFeed> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`gtfs-rt ${url}: HTTP ${res.status}`);
  return decodeFeed(new Uint8Array(await res.arrayBuffer()));
}
