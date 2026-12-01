// Chain the legs of a route into concrete departures. Pure; times are epoch seconds.

import { arrTime, depTime } from "./timetable.js";
import type { Departure, RideLeg } from "./types.js";

export type PlanOption =
  | { kind: "ride"; leg: RideLeg; departures: Departure[] }
  | { kind: "walk"; minutes: number };

export interface Step {
  leg: number;
  kind: "ride" | "walk";
  departure?: Departure;
  start: number;
  end: number;
  /** For legs with several options (ride or walk): the ones not picked, when feasible. */
  alternatives?: Step[];
  /** Minutes between the previous step's end and this step's start (rides only). */
  slackMinutes?: number;
}
/** Why a plan is incomplete. `leg` is 0-based; `at` is the time it was looking from/to. */
export interface PlanWarning {
  kind: "nothing-before" | "nothing-after" | "anchor-missing" | "anchor-cancelled" | "no-connection";
  leg?: number;
  at?: number;
}
export interface Plan {
  steps: Step[];
  start: number;
  end: number;
  warnings: PlanWarning[];
  /** The departure the plan was built around (e.g. the usual 08:20 train). */
  anchor?: Step;
}
export interface PlanOptions {
  transferMinutes?: number;
  /** Leg index and target times (epoch) of the departures the user usually takes. */
  anchor?: { leg: number; times: number[] };
  departAt?: number;
  arriveBy?: number;
}

const usable = (d: Departure) => !d.cancelled;

function latestRide(o: Extract<PlanOption, { kind: "ride" }>, legIdx: number, by: number): Step | undefined {
  const ok = o.departures.filter((d) => usable(d) && arrTime(d) <= by);
  const d = ok.sort((a, b) => depTime(b) - depTime(a))[0];
  return d && { leg: legIdx, kind: "ride", departure: d, start: depTime(d), end: arrTime(d) };
}
function earliestRide(o: Extract<PlanOption, { kind: "ride" }>, legIdx: number, from: number): Step | undefined {
  const ok = o.departures.filter((d) => usable(d) && depTime(d) >= from);
  const d = ok.sort((a, b) => arrTime(a) - arrTime(b) || depTime(a) - depTime(b))[0];
  return d && { leg: legIdx, kind: "ride", departure: d, start: depTime(d), end: arrTime(d) };
}

/** Pick, among a leg's options, the one that lets you leave latest (backward) or arrive earliest (forward). */
function pick(options: PlanOption[], legIdx: number, dir: "back" | "fwd", t: number): Step | undefined {
  const cands: Step[] = [];
  for (const o of options) {
    const s = o.kind === "walk"
      ? dir === "back"
        ? { leg: legIdx, kind: "walk" as const, start: t - o.minutes * 60, end: t }
        : { leg: legIdx, kind: "walk" as const, start: t, end: t + o.minutes * 60 }
      : dir === "back" ? latestRide(o, legIdx, t) : earliestRide(o, legIdx, t);
    if (s) cands.push(s);
  }
  if (!cands.length) return undefined;
  cands.sort((a, b) => (dir === "back" ? b.start - a.start : a.end - b.end));
  const [best, ...rest] = cands;
  return rest.length ? { ...best, alternatives: rest } : best;
}

function build(options: PlanOption[][], seed: Step, transfer: number, warnings: PlanWarning[]): Plan | undefined {
  const steps: Step[] = [];
  steps[seed.leg] = seed;
  for (let i = seed.leg - 1; i >= 0; i--) {
    const next = steps[i + 1];
    const s = pick(options[i], i, "back", next.start - (next.kind === "ride" ? transfer : 0));
    if (!s) { warnings.push({ kind: "nothing-before", leg: i, at: next.start }); return undefined; }
    steps[i] = s;
  }
  for (let i = seed.leg + 1; i < options.length; i++) {
    const prev = steps[i - 1];
    const s = pick(options[i], i, "fwd", prev.end + (prev.kind === "ride" ? transfer : 0));
    if (!s) { warnings.push({ kind: "nothing-after", leg: i, at: prev.end }); return undefined; }
    steps[i] = s;
  }
  for (let i = 1; i < steps.length; i++) {
    if (steps[i].kind === "ride") steps[i].slackMinutes = Math.round((steps[i].start - steps[i - 1].end) / 60);
  }
  return { steps, start: steps[0].start, end: steps.at(-1)!.end, warnings: [] };
}

/** Plans for a route: one per anchor time, or one from departAt / arriveBy. */
export function planRoute(options: PlanOption[][], opt: PlanOptions): Plan[] {
  const transfer = (opt.transferMinutes ?? 4) * 60;
  const plans: Plan[] = [];
  if (opt.anchor) {
    const rides = options[opt.anchor.leg].filter((o): o is Extract<PlanOption, { kind: "ride" }> => o.kind === "ride");
    const all = rides.flatMap((o) => o.departures);
    for (const t of opt.anchor.times) {
      // Identify "the 08:20" by timetable time, then plan with live times.
      const d = all.filter((x) => Math.abs(x.dep - t) <= 20 * 60).sort((a, b) => Math.abs(a.dep - t) - Math.abs(b.dep - t))[0];
      const warnings: PlanWarning[] = [];
      if (!d) { plans.push({ steps: [], start: t, end: t, warnings: [{ kind: "anchor-missing", leg: opt.anchor.leg, at: t }] }); continue; }
      const seed: Step = { leg: opt.anchor.leg, kind: "ride", departure: d, start: depTime(d), end: arrTime(d) };
      if (d.cancelled) { plans.push({ steps: [seed], start: seed.start, end: seed.end, warnings: [{ kind: "anchor-cancelled", leg: opt.anchor.leg, at: seed.start }], anchor: seed }); continue; }
      const p = build(options, seed, transfer, warnings);
      plans.push(p ? { ...p, anchor: seed } : { steps: [seed], start: seed.start, end: seed.end, warnings, anchor: seed });
    }
    return plans;
  }
  const warnings: PlanWarning[] = [];
  if (opt.arriveBy !== undefined) {
    const last = options.length - 1;
    const s = pick(options[last], last, "back", opt.arriveBy);
    if (s) { const p = build(options, s, transfer, warnings); if (p) plans.push(p); }
  } else {
    const s = pick(options[0], 0, "fwd", opt.departAt ?? Math.floor(Date.now() / 1000));
    if (s) { const p = build(options, s, transfer, warnings); if (p) plans.push(p); }
  }
  if (!plans.length) plans.push({ steps: [], start: 0, end: 0, warnings: warnings.length ? warnings : [{ kind: "no-connection" }] });
  return plans;
}
