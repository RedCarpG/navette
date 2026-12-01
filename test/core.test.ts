import { describe, expect, it } from "vitest";
import { csvRows, splitCsvLine } from "../src/csv.js";
import { decodeFeed } from "../src/gtfs/rt.js";
import { planRoute, type PlanOption } from "../src/plan.js";
import { applyRealtime, serviceActive } from "../src/timetable.js";
import { localMidnight, parseClock, weekday } from "../src/time.js";
import { resolveStopIds, searchStops } from "../src/stops.js";
import type { NetworkIndex } from "../src/gtfs/static.js";
import type { Departure } from "../src/types.js";

// --- tiny protobuf writer for test feeds ---
const varint = (n: number | bigint): number[] => {
  let v = BigInt.asUintN(64, BigInt(n));
  const out: number[] = [];
  do { let b = Number(v & 0x7fn); v >>= 7n; if (v) b |= 0x80; out.push(b); } while (v);
  return out;
};
const field = (no: number, val: number | string | number[]): number[] => {
  if (typeof val === "number") return [...varint((no << 3) | 0), ...varint(val)];
  const bytes = typeof val === "string" ? [...new TextEncoder().encode(val)] : val;
  return [...varint((no << 3) | 2), ...varint(bytes.length), ...bytes];
};

const T0 = localMidnight("2026-03-04"); // a Wednesday
const at = (hhmm: string) => T0 + parseClock(hhmm);
const dep = (line: string, d: string, a: string, extra: Partial<Departure> = {}): Departure => ({
  network: "n", line, routeId: line, mode: "bus", headsign: "", tripId: `${line}-${d}`, fromStop: "A", toStop: "B",
  dep: at(d), arr: at(a), live: false, ...extra,
});

describe("csv", () => {
  it("handles quotes and BOM", () => {
    expect(splitCsvLine('a,"b,c","d""e"')).toEqual(["a", "b,c", 'd"e']);
    expect([...csvRows("﻿id,name\r\n1,Gare\r\n")]).toEqual([{ id: "1", name: "Gare" }]);
  });
});

describe("time", () => {
  it("knows weekdays and Paris midnight across DST", () => {
    expect(weekday("2026-03-04")).toBe("wed");
    expect(localMidnight("2026-01-15")).toBe(Date.UTC(2026, 0, 14, 23) / 1000);
    expect(localMidnight("2026-07-15")).toBe(Date.UTC(2026, 6, 14, 22) / 1000);
    expect(parseClock("25:10:00")).toBe(25 * 3600 + 600);
  });
});

describe("modes", () => {
  it("maps basic and extended GTFS route types", async () => {
    const { modeOf } = await import("../src/types.js");
    expect([0, 1, 2, 3, 4, 6, 109, 202, 700, 900, "x"].map(modeOf)).toEqual(["tram", "metro", "rail", "bus", "ferry", "cable", "rail", "coach", "bus", "tram", "other"]);
  });
});

describe("calendar", () => {
  const cal = { days: "1111100", start: "20260101", end: "20261231", add: ["20260307"], remove: ["20260304"] };
  it("applies weekdays and exceptions", () => {
    expect(serviceActive(cal, "2026-03-05")).toBe(true);
    expect(serviceActive(cal, "2026-03-04")).toBe(false); // removed
    expect(serviceActive(cal, "2026-03-07")).toBe(true); // Saturday, added
    expect(serviceActive(cal, "2026-03-08")).toBe(false);
  });
});

describe("stops", () => {
  const stops = [
    { id: "S", name: "Gare Thiers", lat: 0, lon: 0 },
    { id: "S1", name: "Gare Thiers", lat: 0, lon: 0, parent: "S" },
    { id: "M", name: "Masséna", lat: 0, lon: 0 },
  ];
  it("matches without accents and adds child platforms", () => {
    expect(searchStops(stops, "massena").map((s) => s.id)).toEqual(["M"]);
    expect([...resolveStopIds(stops, "gare thiers")].sort()).toEqual(["S", "S1"]);
  });
});

describe("planRoute", () => {
  const tram: PlanOption = { kind: "ride", leg: { network: "n", from: "A", to: "B" },
    departures: [dep("T", "07:50", "07:53"), dep("T", "07:58", "08:01"), dep("T", "08:06", "08:09")] };
  const walk: PlanOption = { kind: "walk", minutes: 10 };
  const train: PlanOption = { kind: "ride", leg: { network: "n", from: "B", to: "C" },
    departures: [dep("R", "08:12", "08:20"), dep("R", "08:42", "08:50")] };
  const bus: PlanOption = { kind: "ride", leg: { network: "n", from: "C", to: "D" },
    departures: [dep("B", "08:22", "08:37"), dep("B", "08:25", "08:40"), dep("B", "08:55", "09:10")] };
  const legs = [[tram, walk], [train], [bus]];

  it("builds around the usual train, picking ride or walk for the first leg", () => {
    const [p1, p2] = planRoute(legs, { transferMinutes: 3, anchor: { leg: 1, times: [at("08:12"), at("08:42")] } });
    expect(p1.steps.map((s) => s.departure?.line ?? "walk")).toEqual(["T", "R", "B"]);
    expect(p1.steps[0].start).toBe(at("08:06")); // latest tram arriving by 08:09
    expect(p1.steps[0].alternatives?.[0]).toMatchObject({ kind: "walk", start: at("07:59") });
    expect(p1.steps[2].start).toBe(at("08:25")); // 08:22 is too tight with 3 min
    expect(p1.steps[2].slackMinutes).toBe(5);
    expect(p2.end).toBe(at("09:10"));
  });

  it("uses live times and skips cancelled departures", () => {
    const late: PlanOption = { kind: "ride", leg: { network: "n", from: "B", to: "C" },
      departures: [dep("R", "08:12", "08:20", { depLive: at("08:20"), arrLive: at("08:28"), live: true }), dep("R", "08:42", "08:50")] };
    const lateBus: PlanOption = { ...bus, departures: [dep("B", "08:30", "08:45", { cancelled: true }), dep("B", "08:35", "08:50")] };
    const [p] = planRoute([[tram], [late], [lateBus]], { transferMinutes: 3, anchor: { leg: 1, times: [at("08:12")] } });
    expect(p.steps[2].departure?.dep).toBe(at("08:35"));
    expect(p.steps[0].end).toBeLessThanOrEqual(at("08:17"));
  });

  it("plans forward from a departure time", () => {
    const [p] = planRoute(legs, { transferMinutes: 3, departAt: at("07:55") });
    expect(p.steps[0].departure?.dep).toBe(at("07:58"));
  });
});

describe("gtfs-rt", () => {
  const stu = (stopId: string, delay: number) => field(2, [...field(4, stopId), ...field(3, field(1, delay))]);
  const tripUpdate = (tripId: string, stus: number[][]) => field(3, [...field(1, field(1, tripId)), ...stus.flat()]);
  const buf = new Uint8Array([
    ...field(1, field(3, 1700000000)),
    ...field(2, [...field(1, "e1"), ...tripUpdate("R-08:12", [stu("A", 120)])]),
    ...field(2, [...field(1, "e2"), ...field(5, [...field(10, field(1, field(1, "Grève")))])]),
  ]);

  it("decodes trip updates, negative delays and alerts", () => {
    const f = decodeFeed(buf);
    expect(f.timestamp).toBe(1700000000);
    expect(f.tripUpdates[0]).toMatchObject({ tripId: "R-08:12", stops: [{ stopId: "A", departureDelay: 120 }] });
    expect(f.alerts[0].header).toEqual({ "": "Grève" });
    const neg = decodeFeed(new Uint8Array(field(2, tripUpdate("x", [stu("A", -60)]))));
    expect(neg.tripUpdates[0].stops[0].departureDelay).toBe(-60);
  });

  it("overlays delays and drops trips already past the stop", () => {
    const index = { trips: {} } as unknown as NetworkIndex;
    const feed = decodeFeed(new Uint8Array([
      ...field(2, tripUpdate("R-08:12", [stu("A", 120)])),
      ...field(2, field(3, [...field(1, field(1, "R-08:42")), ...field(2, [...field(1, 9), ...field(4, "Z"), ...field(3, field(1, 0))])])),
    ]));
    const out = applyRealtime([dep("R", "08:12", "08:20"), dep("R", "08:42", "08:50", { fromSeq: 3 })], feed, index, "2026-03-04");
    expect(out).toHaveLength(1);
    expect(out[0].depLive).toBe(at("08:14"));
  });
});
