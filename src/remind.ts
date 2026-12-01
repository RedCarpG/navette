// When to remind and what to say, for the commute routes (Chinese wording). Shared by the Cirra
// commute plugin and the cloud duty (cirra-cloud), so both say the same thing once. Pure: no files,
// no clock (now is passed in); planning goes through a callback.

import { DEFAULT_TZ, clock, localDate, localMidnight, parseClock, weekday } from "./time.js";
import type { Departure, Disruption, Route } from "./types.js";
import type { Plan, Step } from "./plan.js";
import type { FeedWarning, RoutePlan } from "./day.js";

/** A route as the commute reminders keep it: Navette's format plus \`office\` (only on office days, default yes). */
export interface CommuteRoute extends Route {
  office?: boolean;
}

export interface Prefs {
  /** 前一晚几点说明天的情况（HH:MM）。 */
  eveningAt: string;
  /** 出发前几分钟提醒。 */
  leadMinutes: number;
  /** 晚点多少分钟才说。 */
  delayMinutes: number;
  /** 一切正常时前一晚不说、出门前只说一句短的。 */
  quietWhenFine: boolean;
  /** 每周第一个工作日的前一晚问这周哪几天去公司。 */
  askWeekly: boolean;
}

export const DEFAULT_PREFS: Prefs = { eveningAt: "19:30", leadMinutes: 20, delayMinutes: 10, quietWhenFine: true, askWeekly: true };

/** 某一周去公司的日子（monday 是那周一，days 是 mon..fri）。 */
export interface OfficeWeek {
  monday: string;
  days: string[];
}


export const WEEKDAYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const DAY_NAMES: Record<string, string> = { mon: "周一", tue: "周二", wed: "周三", thu: "周四", fri: "周五", sat: "周六", sun: "周日" };

/** YYYY-MM-DD 加几天。 */
export function addDays(date: string, n: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
}

/** 那一周的周一。 */
export function mondayOf(date: string): string {
  return addDays(date, -WEEKDAYS.indexOf(weekday(date) as (typeof WEEKDAYS)[number]));
}


/** 这一天去不去公司：true / false；没说过是 undefined（按「可能去」处理）。 */
export function officeOn(office: OfficeWeek[], date: string): boolean | undefined {
  const w = office.find((x) => x.monday === mondayOf(date));
  return w ? w.days.includes(weekday(date)) : undefined;
}

/** 记下某一周去公司的日子（替换那一周原来的）；只留最近 8 周。 */
export function setOfficeWeek(office: OfficeWeek[], monday: string, days: string[]): OfficeWeek[] {
  const clean = WEEKDAYS.filter((d) => days.includes(d));
  return [...office.filter((w) => w.monday !== monday), { monday, days: clean }]
    .sort((a, b) => a.monday.localeCompare(b.monday))
    .slice(-8);
}


/** 中文、英文的星期几说法 -> mon..sun（「周二、周四」「二四」「tue thu」）。认不出的不管。 */
export function parseDays(text: string): string[] {
  const t = text.toLowerCase();
  const out = new Set<string>();
  const zh: Record<string, string> = { 一: "mon", 二: "tue", 三: "wed", 四: "thu", 五: "fri", 六: "sat", 日: "sun", 天: "sun" };
  if (/工作日|每天/.test(t)) ["mon", "tue", "wed", "thu", "fri"].forEach((d) => out.add(d));
  // 「周二、四」：带「周」的一串里后面的数字也算；不带「周」的单独汉字（「二四」）只在整句就是这些字时才认
  for (const m of t.matchAll(/(?:周|星期|礼拜)([一二三四五六日天](?:[、，,和及与\s]*[一二三四五六日])*)(?![天次个])/g)) {
    for (const c of m[1]) if (zh[c]) out.add(zh[c]);
  }
  if (/^[一二三四五六日、，,\s和]+$/.test(t.trim())) for (const c of t) if (zh[c]) out.add(zh[c]);
  for (const [en, d] of Object.entries({ mon: "mon", tue: "tue", wed: "wed", thu: "thu", fri: "fri", sat: "sat", sun: "sun", lun: "mon", mar: "tue", mer: "wed", jeu: "thu", ven: "fri" })) {
    if (new RegExp(`\\b${en}`).test(t)) out.add(d);
  }
  return WEEKDAYS.filter((d) => out.has(d));
}


export interface DayRoute {
  route: CommuteRoute;
  /** 还不知道这天去不去公司（没说过）。 */
  unsure: boolean;
}

/** 这一天要走的路线。 */
export function routesOn(routes: CommuteRoute[], office: OfficeWeek[], date: string): DayRoute[] {
  const wd = weekday(date);
  const atOffice = officeOn(office, date);
  return routes
    .filter((r) => (r.date ? r.date === date : !r.days || r.days.includes(wd)))
    // 临时行程不看去不去公司
    .filter((r) => !!r.date || r.office === false || atOffice !== false)
    .map((route) => ({ route, unsure: !route.date && route.office !== false && atOffice === undefined }));
}


// ---- 时刻 ----

/** 本地的日期和当天第几秒。 */
export function localNow(nowMs: number, tz = DEFAULT_TZ): { date: string; seconds: number } {
  const date = localDate(nowMs, tz);
  return { date, seconds: Math.floor(nowMs / 1000) - localMidnight(date, tz) };
}

export const usable = (p: Plan) => p.steps.length > 0 && !p.warnings.some((w) => w.kind === "anchor-cancelled");

/** 路线这天最早要出门的时间（几种走法里最早那种），算不出是 undefined。 */
export function firstStart(rp: RoutePlan): number | undefined {
  const starts = rp.plans.filter(usable).map((p) => p.start);
  return starts.length ? Math.min(...starts) : undefined;
}

/** 盯实时的时段：最早出门前 45 分钟到最晚到达。 */
export function watchWindow(rp: RoutePlan): [number, number] | undefined {
  const ps = rp.plans.filter(usable);
  if (!ps.length) return undefined;
  return [Math.min(...ps.map((p) => p.start)) - 45 * 60, Math.max(...ps.map((p) => p.end))];
}

/** 现在该不该提醒出门（出发前 lead 分钟到出发）。 */
export function beforeDue(nowS: number, rp: RoutePlan, prefs: Prefs): boolean {
  const s = firstStart(rp);
  return s !== undefined && nowS >= s - prefs.leadMinutes * 60 && nowS < s;
}

/** 前一晚的时间到了没有。 */
export function eveningDue(nowMs: number, prefs: Prefs, tz = DEFAULT_TZ): boolean {
  return localNow(nowMs, tz).seconds >= parseClock(prefs.eveningAt);
}

/** 明天是不是这周（下周）第一个工作日：要问这周哪几天去公司。 */
export function asksWeekTomorrow(today: string): boolean {
  const tomorrow = addDays(today, 1);
  return weekday(tomorrow) === "mon";
}

// ---- 说什么 ----

const late = (d: Departure) => Math.round(((d.depLive ?? d.dep) - d.dep) / 60);
const short = (s: string, n = 90) => (s.length > n ? `${s.slice(0, n - 1)}…` : s).replace(/[。.；;:：\s]+$/, "");

/** 车的种类怎么说。 */
export const MODE_NAMES: Record<string, string> = { tram: "电车", metro: "地铁", rail: "火车", bus: "公交", coach: "大巴", ferry: "船", cable: "缆车", other: "" };

/** 「28 路公交」「L3 电车」「C3 火车」 */
export function vehicle(d: Pick<Departure, "line" | "mode">): string {
  const m = MODE_NAMES[d.mode] ?? "";
  if (!m) return d.line;
  return d.mode === "bus" && /^\d+[A-Za-z]?$/.test(d.line) ? `${d.line} 路公交` : `${d.line} ${m}`;
}

/** 「8:20 的 C3」 */
export function trainName(d: Departure, tz = DEFAULT_TZ): string {
  return `${clock(d.dep, tz)} 的 ${vehicle(d)}`;
}

function stepText(rp: RoutePlan, s: Step, tz: string): string {
  if (s.kind === "walk") return `${clock(s.start, tz)} 走路`;
  const d = s.departure!;
  const l = late(d);
  const live = d.cancelled ? "取消了" : d.live ? (l >= 2 ? `晚 ${l} 分钟` : l <= -2 ? `提前 ${-l} 分钟` : "准点") : rp.timetableOnly.includes(d.network) ? "按时刻表" : "";
  return `${clock(s.start, tz)} ${vehicle(d)}（${rp.stopName(d.network, d.fromStop)} → ${rp.stopName(d.network, d.toStop)}${live ? `，${live}` : ""}）`;
}

/** 一种走法写成一行：「8:12 出门：8:12 L3（…）→ 8:20 C3（…）→ 8:30 28（…），8:45 到」。 */
export function planLine(rp: RoutePlan, p: Plan, tz = DEFAULT_TZ): string {
  const parts = p.steps.map((s) => {
    let t = stepText(rp, s, tz);
    const walk = s.alternatives?.find((a) => a.kind === "walk");
    if (walk && p.anchor && s.leg < p.anchor.leg) t += `，或者 ${clock(walk.start, tz)} 走过去`;
    if (s.slackMinutes !== undefined && s.slackMinutes <= 3) t += `，换乘只有 ${s.slackMinutes} 分钟`;
    return t;
  });
  return `${clock(p.start, tz)} 出发：${parts.join(" → ")}，${clock(p.end, tz)} 到`;
}

export function feedText(w: FeedWarning): string {
  return w.covered ? `${w.network} 的时刻表只到 ${w.ends}` : `${w.network} 的时刻表只到 ${w.ends}，这天的车算不出来`;
}

/** 给模型、设置页看的完整说明（几行）。 */
export function planReport(rp: RoutePlan, tz = DEFAULT_TZ): string {
  const lines = [`${rp.route.name} · ${rp.date}（${DAY_NAMES[weekday(rp.date)]}）`];
  for (const p of rp.plans) {
    const a = p.anchor?.departure;
    const head = a ? `坐 ${trainName(a, tz)}${a.headsign ? `（往 ${a.headsign}）` : ""}` : "最早的走法";
    if (!p.steps.length) { lines.push(`- ${head}：算不出来（${p.warnings.map((w) => w.kind).join("、") || "没有能接上的车"}）`); continue; }
    lines.push(`- ${head}：${planLine(rp, p, tz)}${p.warnings.length ? `（有一段接不上：${p.warnings.map((w) => w.kind).join("、")}）` : ""}`);
  }
  for (const d of rp.disruptions) lines.push(`- 异常：${short(d.header, 160)}${d.trains?.length ? `（车次 ${d.trains.join("、")}）` : ""}`);
  for (const d of rp.upcoming) lines.push(`- 之后几天：${short(d.header, 160)}（${(d.dates ?? []).map(([a, b]) => (a === b ? a : `${a} 到 ${b}`)).join("、")}）`);
  for (const d of rp.cancelled) lines.push(`- 取消：${trainName(d, tz)}`);
  for (const w of rp.feedWarnings) lines.push(`- 注意：${feedText(w)}`);
  if (rp.timetableOnly.length && rp.live) lines.push(`- ${rp.timetableOnly.join("、")} 没有实时数据，按时刻表算`);
  return lines.join("\n");
}

/** 路线这天有没有要说的问题：和我的车有关的异常、取消、过期的时刻表、算不出来的走法。 */
export function problems(rp: RoutePlan): string[] {
  const out: string[] = [];
  const cancelled = new Set(rp.cancelled.map((d) => d.trainNumber).filter(Boolean));
  for (const d of rp.disruptions) {
    if (d.match === "mention" && !rp.live) continue; // 明天的「提到了站名」太泛，前一晚不说
    if (d.trains?.length && d.trains.every((n) => cancelled.has(n))) continue; // 下面「取消了」已经说了
    out.push(short(d.header).replace(/[。.！!；;:：\s]+$/, ""));
  }
  for (const d of rp.cancelled) out.push(`${trainName(d)} 取消了`);
  for (const w of rp.feedWarnings) if (!w.covered) out.push(feedText(w));
  if (rp.plans.length && rp.plans.every((p) => !usable(p))) out.push("算不出能接上的车");
  return out;
}

/** 前一晚那一句；都正常又设了「正常不说」时回 null。 */
export function eveningText(rps: RoutePlan[], prefs: Prefs, tz = DEFAULT_TZ): string | null {
  if (!rps.length) return null;
  const bad = rps.map((rp) => ({ rp, ps: problems(rp) })).filter((x) => x.ps.length);
  const upcoming = [...new Map(rps.flatMap((rp) => rp.upcoming).map((d) => [d.key, d])).values()];
  if (!bad.length && !upcoming.length && prefs.quietWhenFine) return null;
  const parts: string[] = [];
  for (const { rp, ps } of bad) parts.push(`明天${rp.route.name}：${ps.join("；")}`);
  if (!bad.length) {
    const first = rps[0];
    const p = first.plans.find(usable);
    parts.push(`明天的车看着都正常${p ? `，${first.route.name}${clock(p.start, tz)} 出发就行` : ""}`);
  }
  for (const d of upcoming.slice(0, 2)) parts.push(`之后：${short(d.header, 70)}`);
  return `${parts.join("。")}。`;
}

/** 出门前那一句：「回家：17:20 坐 28 → 17:45 C13 → 17:59 L2，18:01 到。」 */
export function beforeText(rp: RoutePlan, prefs: Prefs, tz = DEFAULT_TZ): string {
  const ps = rp.plans.filter(usable);
  if (!ps.length) return `${rp.route.name}：今天算不出能接上的车，${problems(rp).join("；") || "看一下时刻表"}。`;
  const [main, ...rest] = ps;
  const chain = main.steps.map((s, i) => {
    if (s.kind === "walk") return `${clock(s.start, tz)} 走过去`;
    const d = s.departure!;
    const l = late(d);
    let t = `${clock(s.start, tz)}${i === 0 ? " 坐" : ""} ${vehicle(d)}`;
    if (d.live && l >= 2) t += `（晚 ${l} 分钟）`;
    const walk = s.alternatives?.find((a) => a.kind === "walk");
    if (i === 0 && walk) t += `（或者 ${clock(walk.start, tz)} 前走过去）`;
    if (s.slackMinutes !== undefined && s.slackMinutes <= 3) t += `（换乘只有 ${s.slackMinutes} 分钟）`;
    return t;
  });
  const bits = [`${chain.join(" → ")}，${clock(main.end, tz)} 到`];
  const a = main.anchor?.departure;
  const next = rest[0]?.anchor?.departure;
  // 常坐的第一班晚得厉害、和下一班差不多到：建议坐下一班
  if (a && next && late(a) >= prefs.delayMinutes && rest[0].end - main.end <= 5 * 60) {
    bits.push(`${trainName(a, tz)}晚得和 ${trainName(next, tz)}差不多，可以晚点出门坐那班`);
  }
  const ps2 = problems(rp);
  if (ps2.length) bits.push(`注意：${ps2.slice(0, 2).join("；")}`);
  return `${rp.route.name}：${bits.join("。")}。`;
}

export interface Change {
  key: string;
  text: string;
  worried: boolean;
}

/** 盯实时时，这次和路线有关、值得说的事（调用方按 key 去掉说过的）。 */
export function changes(rp: RoutePlan, prefs: Prefs, tz = DEFAULT_TZ): Change[] {
  const out: Change[] = [];
  const planned = rp.plans.filter(usable).flatMap((p) => p.steps).filter((s) => s.departure).map((s) => s.departure!);
  for (const d of rp.cancelled) {
    out.push({ key: `cancel:${d.tripId}`, text: `${rp.route.name}：${trainName(d, tz)}取消了。${planReplacement(rp, d, tz)}`, worried: true });
  }
  for (const d of planned) {
    const l = late(d);
    if (l >= prefs.delayMinutes) {
      // 每多晚 5 分钟才再说一次
      out.push({ key: `delay:${d.tripId}:${Math.floor(l / 5)}`, text: `${rp.route.name}：${trainName(d, tz)}晚 ${l} 分钟。${afterDelay(rp, tz)}`, worried: true });
    }
  }
  for (const d of rp.disruptions) {
    if (!d.key) continue;
    out.push({ key: `alert:${d.key}`, text: `${rp.route.name}：${short(d.header)}${disruptionTrains(rp, d, tz)}`, worried: true });
  }
  return out;
}

function disruptionTrains(rp: RoutePlan, d: Disruption, tz: string): string {
  const ts = (d.trains ?? []).map((n) => rp.trains[n]).filter(Boolean).slice(0, 3);
  return ts.length ? `（${ts.map((x) => trainName(x, tz)).join("、")}）` : "";
}

function planReplacement(rp: RoutePlan, d: Departure, tz: string): string {
  const p = rp.plans.find((x) => usable(x) && x.steps.every((s) => s.departure?.tripId !== d.tripId));
  return p ? `换成：${planLine(rp, p, tz)}。` : "";
}

function afterDelay(rp: RoutePlan, tz: string): string {
  const p = rp.plans.find(usable);
  return p ? `现在这样：${clock(p.end, tz)} 到。` : "";
}

/** 早上播报那一句。 */
export function briefingLine(rps: { rp: RoutePlan; unsure: boolean }[], tz = DEFAULT_TZ): string | null {
  const work = rps.filter((x) => x.rp.plans.some(usable));
  if (!work.length) return null;
  const { rp } = work[0];
  const p = rp.plans.find(usable)!;
  const ps = problems(rp);
  return ps.length
    ? `通勤：${rp.route.name}有情况：${ps.slice(0, 2).join("；")}。`
    : `通勤：${rp.route.name}的车看着正常，${clock(p.start, tz)} 出发。`;
}

/** 说过的事：过期的清掉。 */
export function pruneTold(told: Record<string, number>, nowMs: number): Record<string, number> {
  return Object.fromEntries(Object.entries(told).filter(([, exp]) => exp > nowMs));
}


// ---- 一分钟看一次：现在该说什么（电脑上的插件和云上的值班共用） ----

/** 盯实时的时段里多久重算一次路线；平时多久（只为知道今天几点出门）。 */
export const LIVE_EVERY_S = 120;
export const IDLE_EVERY_S = 20 * 60;

export interface RemindMessage {
  kind: "evening" | "week" | "before" | "change";
  /** 记「说过了」用的 key。 */
  key: string;
  text: string;
  worried?: boolean;
  /** 过了这个时间（毫秒）还没说出来就不用说了。 */
  expiresAt?: number;
  /** 气泡下面带「看通勤卡」这类链接合适（出门前、路上）。 */
  card?: boolean;
}

export interface RemindInput {
  nowMs: number;
  tz?: string;
  routes: CommuteRoute[];
  office: OfficeWeek[];
  prefs: Prefs;
  /** 说过的事：key -> 过期时间（毫秒）。 */
  told: Record<string, number>;
  /** 算一条路线某天的情况；maxAgeS 是能接受多旧的缓存（秒）。 */
  plan(route: CommuteRoute, date: string, maxAgeS: number): Promise<RoutePlan>;
}

/** 记「说过了」多久（小时）。 */
const TOLD_HOURS = 36;

/**
 * 这一分钟该说的话：前一晚（明天的路线有问题、之后几天有预告）、周日晚上问下周哪天去公司、
 * 出门前、路上（晚点、取消、公告）。回要说的话和更新后的「说过了」；说过的 key 不再出现。
 */
export async function remindTick(input: RemindInput): Promise<{ messages: RemindMessage[]; told: Record<string, number> }> {
  const { nowMs, prefs, routes, office } = input;
  const tz = input.tz ?? DEFAULT_TZ;
  const told = pruneTold(input.told, nowMs);
  const messages: RemindMessage[] = [];
  const say = (m: RemindMessage) => {
    if (m.key in told) return false;
    told[m.key] = nowMs + TOLD_HOURS * 3600_000;
    messages.push(m);
    return true;
  };
  const mark = (key: string) => { told[key] = nowMs + TOLD_HOURS * 3600_000; };
  if (!routes.length) return { messages, told };
  const today = localDate(nowMs, tz);
  const tomorrow = addDays(today, 1);

  // 前一晚
  if (eveningDue(nowMs, prefs, tz) && !(`evening:${tomorrow}` in told)) {
    mark(`evening:${tomorrow}`);
    if (prefs.askWeekly && asksWeekTomorrow(today) && officeOn(office, tomorrow) === undefined) {
      say({ kind: "week", key: `week:${tomorrow}`, text: "下周哪几天去公司？跟我说一声（比如「周二、周四」），没去的日子我就不提醒上班的车了。" });
    }
    const rps: RoutePlan[] = [];
    for (const { route } of routesOn(routes, office, tomorrow)) rps.push(await input.plan(route, tomorrow, IDLE_EVERY_S));
    const text = eveningText(rps, prefs, tz);
    if (text) say({ kind: "evening", key: `evening-text:${tomorrow}`, text, expiresAt: nowMs + 6 * 3600_000 });
  }

  // 今天：出门前、路上
  const nowS = Math.floor(nowMs / 1000);
  for (const { route } of routesOn(routes, office, today)) {
    let rp = await input.plan(route, today, IDLE_EVERY_S);
    const win = watchWindow(rp);
    const watching = !!win && nowS >= win[0] && nowS <= win[1];
    if (watching) rp = await input.plan(route, today, LIVE_EVERY_S);
    const beforeKey = `before:${route.name}:${today}`;
    if (beforeDue(nowS, rp, prefs) && !(beforeKey in told)) {
      say({ kind: "before", key: beforeKey, text: beforeText(rp, prefs, tz), card: true, expiresAt: (win?.[1] ?? nowS + 3600) * 1000 });
      // 出门前那句已经带上了的事，之后不再单说
      for (const c of changes(rp, prefs, tz)) mark(c.key);
    } else if (watching) {
      for (const c of changes(rp, prefs, tz)) say({ kind: "change", key: c.key, text: c.text, worried: c.worried, card: true, expiresAt: win![1] * 1000 });
    }
  }
  return { messages, told };
}
