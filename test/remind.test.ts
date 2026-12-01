import { describe, expect, it } from "vitest";
import { planDay, trimPack, noLive, type DayPack, type RoutePlan } from "../src/day.js";
import { DEFAULT_PREFS, remindTick, routesOn, setOfficeWeek, officeOn, parseDays, beforeText, type CommuteRoute } from "../src/remind.js";
import { localMidnight } from "../src/time.js";
import type { Departure } from "../src/types.js";
import type { RtFeed } from "../src/gtfs/rt.js";

const DATE = "2026-03-04"; // a Wednesday
const T0 = localMidnight(DATE);
const at = (hm: string, base = T0) => base + Number(hm.slice(0, 2)) * 3600 + Number(hm.slice(3)) * 60;
const dep = (line: string, mode: Departure["mode"], d: string, a: string, x: Partial<Departure> = {}, base = T0): Departure => ({
  network: mode === "bus" ? "bus-net" : "rail-net", line, mode, routeId: line, headsign: "", tripId: `${line}-${d}`, fromStop: "A", toStop: "B",
  dep: at(d, base), arr: at(a, base), live: false, ...x,
});
const route: CommuteRoute = {
  name: "去公司", days: ["mon", "tue", "wed", "thu", "fri"], min_transfer_minutes: 3,
  legs: [
    { network: "rail-net", from: "Nice-Ville", to: "Antibes", prefer_departures: ["08:12"] },
    { network: "bus-net", lines: ["1"], from: "Gare", to: "Sophia" },
  ],
};
const pack = (date = DATE): DayPack => {
  const b = localMidnight(date);
  return {
  v: 1, route, date, tz: "Europe/Paris",
  options: [
    [{ kind: "ride", network: "rail-net", departures: [
      dep("C3", "rail", "06:12", "06:31", { trainNumber: "86000" }, b),
      dep("C3", "rail", "08:12", "08:31", { trainNumber: "86012" }, b),
      dep("C3", "rail", "08:42", "09:01", { trainNumber: "86014" }, b),
    ] }],
    [{ kind: "ride", network: "bus-net", departures: [dep("1", "bus", "08:40", "09:05", {}, b), dep("1", "bus", "09:10", "09:35", {}, b)] }],
  ],
  stopNames: { "rail-net": { A: "Nice-Ville", B: "Antibes" }, "bus-net": { A: "Gare", B: "Sophia" } },
  stopIds: ["A", "B"], stationNames: ["Nice-Ville", "Antibes"],
  feeds: [{ id: "rail-net", trip_updates: "x", service_alerts: "y" }], feedEnds: { "rail-net": "2026-12-31" },
  };
};
const morning = at("07:00") * 1000;

describe("planDay", () => {
  it("plans from a pack like planFor does, with stop names from the pack", () => {
    const rp = planDay(pack(), noLive(), morning);
    expect(rp.plans[0].steps.map((s) => s.departure?.line)).toEqual(["C3", "1"]);
    expect(rp.stopName("rail-net", "A")).toBe("Nice-Ville");
    expect(rp.timetableOnly).toEqual(["rail-net", "bus-net"]);
  });

  it("applies live delays (today only) and alert cancellations", () => {
    const trips: RtFeed = { timestamp: 0, alerts: [], tripUpdates: [{ tripId: "C3-08:12", relationship: 0, stops: [{ stopId: "A", departureDelay: 600, relationship: 0 }] }] };
    const alerts: RtFeed = { timestamp: 0, tripUpdates: [], alerts: [{ id: "x", routes: [], stops: [], trips: ["OCESA86014F"], header: { fr: "Train supprimé" }, description: {}, periods: [] }] };
    const rp = planDay(pack(), { trips: new Map([["rail-net", trips]]), alerts: new Map([["rail-net", alerts]]) }, morning);
    expect(rp.live).toBe(true);
    expect(rp.plans[0].steps[0].departure?.depLive).toBe(at("08:22"));
    expect(rp.cancelled.map((d) => d.trainNumber)).toEqual(["86014"]);
    expect(rp.timetableOnly).toEqual(["bus-net"]);
  });

  it("trimPack keeps only departures around the usual times", () => {
    const small = trimPack(pack(), 1);
    expect(small.options[0][0].kind === "ride" && small.options[0][0].departures.map((d) => d.trainNumber)).toEqual(["86012", "86014"]);
  });
});

describe("office days and routes", () => {
  it("per week; trips by date", () => {
    let office = setOfficeWeek([], "2026-03-02", ["tue"]);
    expect(officeOn(office, DATE)).toBe(false);
    const trip: CommuteRoute = { ...route, name: "看电影", days: undefined, date: DATE };
    expect(routesOn([route, trip], office, DATE).map((x) => x.route.name)).toEqual(["看电影"]);
    office = setOfficeWeek(office, "2026-03-02", parseDays("周三"));
    expect(routesOn([route], office, DATE).map((x) => x.unsure)).toEqual([false]);
  });
});

describe("remindTick", () => {
  const plan = async (_r: CommuteRoute, date: string): Promise<RoutePlan> => planDay(pack(date), noLive(), morning);
  const base = { routes: [route], office: [], prefs: DEFAULT_PREFS, plan };

  it("says the before-leaving line once, in the lead window", async () => {
    const early = await remindTick({ ...base, nowMs: at("07:40") * 1000, told: {} });
    expect(early.messages).toEqual([]);
    const due = await remindTick({ ...base, nowMs: at("07:55") * 1000, told: early.told });
    expect(due.messages.map((m) => m.kind)).toEqual(["before"]);
    expect(due.messages[0].text).toBe(beforeText(await plan(route, DATE), DEFAULT_PREFS));
    const again = await remindTick({ ...base, nowMs: at("07:57") * 1000, told: due.told });
    expect(again.messages).toEqual([]);
  });

  it("evening: quiet when fine, asks about next week on Sunday", async () => {
    const wed = await remindTick({ ...base, nowMs: at("19:31") * 1000, told: {} });
    expect(wed.messages).toEqual([]);
    expect(Object.keys(wed.told)).toContain("evening:2026-03-05");
    const sunday = localMidnight("2026-03-08");
    const sun = await remindTick({ ...base, nowMs: at("19:31", sunday) * 1000, told: {} });
    expect(sun.messages.map((m) => m.kind)).toEqual(["week"]);
  });
});
