import { describe, expect, it } from "vitest";
import type { NetworkTable } from "../src/gtfs/table.js";
import { PlaceError, resolvePlace } from "../src/places.js";
import { buildDayGraph, findJourneys, earliestJourney } from "../src/router.js";
import { journeyToRoute } from "../src/engine.js";

const T = (hm: string) => Number(hm.slice(0, 2)) * 3600 + Number(hm.slice(3)) * 60;
const everyDay = { days: "1111111", start: "20260101", end: "20261231", add: [], remove: [] };
// A made-up town: tram A–B–C, bus from a stop next to C (60 m away) to D, and a fast train A–D.
const stops = [
  { id: "A", name: "Alpha", lat: 43.7, lon: 7.2 },
  { id: "B", name: "Beta", lat: 43.71, lon: 7.21 },
  { id: "C", name: "Gamma", lat: 43.72, lon: 7.22 },
  { id: "C2", name: "Gamma Bus", lat: 43.7205, lon: 7.2203 },
  { id: "D", name: "Delta", lat: 43.75, lon: 7.25 },
];
const trip = (route: string, s: number[], times: string[]) => ({ route, service: "all", headsign: "", short: "", stops: s, arr: times.map(T), dep: times.map(T) });
const city: NetworkTable = {
  network: "city", version: 1, stops,
  routes: { T1: { short: "T1", long: "", mode: "tram" }, B9: { short: "9", long: "", mode: "bus" } },
  services: { all: everyDay },
  trips: [
    trip("T1", [0, 1, 2], ["08:00", "08:05", "08:10"]),
    trip("T1", [0, 1, 2], ["08:20", "08:25", "08:30"]),
    trip("B9", [3, 4], ["08:15", "08:35"]),
    trip("B9", [3, 4], ["08:45", "09:05"]),
  ],
};
const rail: NetworkTable = {
  network: "rail", version: 1, stops: [{ id: "RA", name: "Alpha Gare", lat: 43.7003, lon: 7.2004 }, { id: "RD", name: "Delta Gare", lat: 43.7502, lon: 7.2503 }],
  routes: { R: { short: "C3", long: "", mode: "rail" } }, services: { all: everyDay },
  trips: [trip("R", [0, 1], ["08:40", "08:50"])],
};
const g = buildDayGraph([city, rail], "2026-03-04");
const at = (id: string) => g.stops.findIndex((s) => s.id === id);

describe("journey search", () => {
  it("rides, walks to a nearby stop to change, and rides on", () => {
    const j = earliestJourney(g, [{ stop: at("A"), walk: 0 }], [{ stop: at("D"), walk: 0 }], T("07:50"))!;
    expect(j.legs.map((l) => (l.kind === "walk" ? "walk" : l.line))).toEqual(["T1", "walk", "9"]);
    expect([j.leave, j.arrive, j.rides]).toEqual([T("08:00"), T("08:35"), 2]);
  });

  it("gives the next options, dropping ones that leave earlier and arrive no sooner", () => {
    const js = findJourneys(g, [{ stop: at("A"), walk: 0 }], [{ stop: at("D"), walk: 0 }], { after: T("07:50"), count: 3 });
    expect(js.map((j) => [j.arrive / 60, j.rides])).toEqual([[T("08:35") / 60, 2], [T("08:51") / 60, 1]]);
    expect(js[1].legs.map((l) => l.kind)).toEqual(["walk", "ride", "walk"]); // walk to the station, train, walk to Delta
  });

  it("arrive-by keeps the latest options that make it", () => {
    const js = findJourneys(g, [{ stop: at("A"), walk: 0 }], [{ stop: at("D"), walk: 0 }], { arriveBy: T("08:40"), count: 2 });
    expect(js.map((j) => j.arrive)).toEqual([T("08:35")]);
  });

  it("turns a journey into a one-day route anchored on its first ride", () => {
    const j = earliestJourney(g, [{ stop: at("A"), walk: 0 }], [{ stop: at("D"), walk: 0 }], T("07:50"))!;
    const r = journeyToRoute(j, g, "outing", "2026-03-04");
    expect(r).toMatchObject({ name: "outing", date: "2026-03-04" });
    expect(r.legs).toEqual([
      { network: "city", lines: ["T1"], from: "Alpha", to: "Gamma", prefer_departures: ["08:00"] },
      { walk_minutes: 1 },
      { network: "city", lines: ["9"], from: "Gamma Bus", to: "Delta" },
    ]);
  });
});

describe("places", () => {
  const noGeo = async () => undefined;
  it("saved places, stop names, coordinates", async () => {
    expect((await resolvePlace(g, "home", { home: "Alpha" }, noGeo)).endpoints.map((e) => g.stops[e.stop].id)).toEqual(["A"]);
    expect((await resolvePlace(g, "delta gare", {}, noGeo)).label).toBe("Delta Gare");
    const near = await resolvePlace(g, "43.7001,7.2001", {}, noGeo);
    expect(near.endpoints.map((e) => g.stops[e.stop].id).sort()).toEqual(["A", "RA"]);
  });

  it("asks when a name matches places far apart, and uses the geocoder otherwise", async () => {
    await expect(resolvePlace(g, "gare", {}, noGeo)).rejects.toBeInstanceOf(PlaceError);
    // same name, far apart
    const twin = buildDayGraph([{ ...city, stops: [...stops.slice(0, 4), { id: "D", name: "Alpha", lat: 43.75, lon: 7.25 }] }], "2026-03-04");
    await expect(resolvePlace(twin, "alpha", {}, noGeo)).rejects.toThrow(/several places/);
    const geo = async () => ({ lat: 43.7501, lon: 7.2501, label: "Cinéma" });
    const p = await resolvePlace(g, "Cinéma du coin", {}, geo);
    expect(p.how).toBe("address");
    expect(p.endpoints.map((e) => g.stops[e.stop].id).sort()).toEqual(["D", "RD"]);
  });
});
