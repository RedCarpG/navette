import { describe, expect, it } from "vitest";
import { cancelledTrains, datesInText, matchAlert, onDate, plain, stationKeys, toDisruption, trainNumbersInText, type AlertContext } from "../src/alerts.js";
import type { RtAlert } from "../src/gtfs/rt.js";

const alert = (p: Partial<RtAlert>): RtAlert => ({ id: "a", routes: [], stops: [], trips: [], header: {}, description: {}, periods: [], ...p });
const ctx: AlertContext = {
  routeIds: new Set(["R1"]), stopIds: new Set(["S1"]), tripIds: new Set(["T1"]), trainNumbers: new Set(["17410", "86012"]),
  stationNames: stationKeys(["Gare de Villefranche-sur-Mer", "GARE SNCF ANTIBES", "Nice"]),
  window: [1000, 2000],
};

describe("alert text", () => {
  it("cleans HTML and finds train numbers", () => {
    expect(plain("<p>Trafic&nbsp;perturbé</p>")).toBe("Trafic perturbé");
    expect(trainNumbersInText("Votre TER 17410 et le train n° 886179")).toEqual(["17410", "886179"]);
  });

  it("reads French dates and ranges", () => {
    expect(datesInText("TRAVAUX SAMEDI-DIMANCHE 5-6 DECEMBRE 2026 … le samedi 5 décembre", "2026-12-01")).toEqual([["2026-12-05", "2026-12-06"]]);
    expect(datesInText("les nuits du jeudi 26 novembre au vendredi 4 décembre 2026", "2026-12-01")).toEqual([["2026-11-26", "2026-12-04"]]);
    expect(datesInText("jusqu'au 15/03/2026 inclus, puis le 2 janvier", "2026-12-01")).toEqual([["2026-03-15", "2026-03-15"], ["2027-01-02", "2027-01-02"]]);
    expect(onDate([["2026-12-05", "2026-12-06"]], "2026-12-02")).toBe(false);
    expect(onDate([], "2026-12-02")).toBe(true);
  });
});

describe("matchAlert", () => {
  it("matches by train number in trips or text, then line, stop, station name", () => {
    expect(matchAlert(alert({ trips: ["OCESA86012F"] }), ctx)).toEqual({ kind: "train", trains: ["86012"] });
    expect(matchAlert(alert({ header: { fr: "Rame fermée à l'arrière de votre TER 17410" } }), ctx)?.kind).toBe("train");
    expect(matchAlert(alert({ routes: ["R1"] }), ctx)?.kind).toBe("line");
    expect(matchAlert(alert({ stops: ["S1"] }), ctx)?.kind).toBe("stop");
    expect(matchAlert(alert({ header: { fr: "Obstacle sur la voie à Villefranche sur Mer" } }), ctx)?.kind).toBe("mention");
  });

  it("ignores short or generic station names, other trains and inactive periods", () => {
    expect(matchAlert(alert({ header: { fr: "Grève à Nice" } }), ctx)).toBeUndefined(); // "nice" is too short to trust
    expect(matchAlert(alert({ trips: ["OCESN999F"], header: { fr: "Antibes : retard" } }), ctx)).toBeUndefined();
    expect(matchAlert(alert({ routes: ["R1"], periods: [{ start: 3000, end: 4000 }] }), ctx)).toBeUndefined();
  });
});

describe("toDisruption and cancellations", () => {
  it("uses the description when the title is generic, and keys change with the text", () => {
    const a = alert({ header: { fr: "Plus d'information :" }, description: { fr: "Une panne sur le train entraîne sa suppression." } });
    const d = toDisruption("sncf", a, { kind: "train", trains: [] }, "2026-12-01");
    expect(d.header).toBe("Une panne sur le train entraîne sa suppression.");
    const d2 = toDisruption("sncf", { ...a, description: { fr: "Train rétabli." } }, { kind: "train", trains: [] }, "2026-12-01");
    expect(d2.key).not.toBe(d.key);
  });

  it("finds trains an alert cancels, but not line-wide notices", () => {
    const known = new Set(["86063", "86065", "86067", "86069"]);
    expect(cancelledTrains(alert({ trips: ["OCESA86063F"], description: { fr: "Une panne entraîne sa suppression." } }), known)).toEqual(["86063"]);
    expect(cancelledTrains(alert({ trips: ["OCESA86063F"], description: { fr: "Retard de 10 minutes." } }), known)).toEqual([]);
    expect(cancelledTrains(alert({ trips: ["OCESA86063F", "OCESA86065F", "OCESA86067F", "OCESA86069F"], effect: 1 }), known)).toEqual([]);
  });
});
