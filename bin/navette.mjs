#!/usr/bin/env node
// navette — commute timetables from open transit data.
import { readFile } from "node:fs/promises";
import { getGtfsZip, readStops } from "../dist/gtfs/static.js";
import { findNetwork } from "../dist/networks.js";
import { searchStops } from "../dist/stops.js";
import { clock, localDate, weekday } from "../dist/time.js";
import { HOME, findTrips, journeyToRoute, loadConfig, loadRegistry, planFor } from "../dist/engine.js";
import { routeRunsOn } from "../dist/types.js";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, v && !v.startsWith("--") ? 2 : 1); return v && !v.startsWith("--") ? v : true; };
const json = !!flag("--json");
const refresh = !!flag("--refresh");
const tomorrow = !!flag("--tomorrow");
const dateArg = flag("--date");
const verbose = !!flag("--verbose");
const afterArg = flag("--after");
const arriveArg = flag("--arrive");
const saveArg = flag("--save");
const pickArg = flag("--pick");
const log = (m) => { if (verbose || !json) console.error(`· ${m}`); };
const [cmd = "help", ...rest] = args;

const WD = { mon: "周一", tue: "周二", wed: "周三", thu: "周四", fri: "周五", sat: "周六", sun: "周日" };
const mins = (s) => Math.round(s / 60);
const MODE = { tram: "电车", metro: "地铁", rail: "火车", bus: "公交", coach: "大巴", ferry: "船", cable: "缆车", other: "" };

function fmtRide(rp, s, tz) {
  const d = s.departure;
  const from = rp.stopName(d.network, d.fromStop), to = rp.stopName(d.network, d.toStop);
  let live = "";
  if (d.cancelled) live = "  ✗ 取消";
  else if (d.live) {
    const late = mins((d.depLive ?? d.dep) - d.dep);
    live = late >= 1 ? `  实时：晚 ${late} 分钟` : late <= -1 ? `  实时：比时刻表早 ${-late} 分钟` : "  实时：准点";
  } else if (rp.timetableOnly.includes(d.network)) live = "  （按时刻表）";
  else live = "  （还没有实时数据）";
  const sched = (d.depLive && Math.abs(d.depLive - d.dep) >= 60) ? `（原定 ${clock(d.dep, tz)}）` : "";
  return `${MODE[d.mode] ? `[${MODE[d.mode]}] ` : ""}${d.line}${d.headsign ? ` 往 ${d.headsign}` : ""}  ${clock(s.start, tz)}${sched} ${from} → ${clock(s.end, tz)} ${to}${live}`;
}

const legName = (rp, i) => {
  const leg = rp.route.legs[i];
  const o = leg && ("choose" in leg ? leg.choose : [leg]).find((x) => !("walk_minutes" in x));
  return o ? `第 ${i + 1} 段（${o.lines?.join("/") ?? o.network}）` : `第 ${i + 1} 段`;
};
function warnText(w, rp, tz) {
  const at = w.at ? clock(w.at, tz) : "";
  switch (w.kind) {
    case "nothing-before": return `${legName(rp, w.leg)}在 ${at} 前没有能赶上的车`;
    case "nothing-after": return `${legName(rp, w.leg)}在 ${at} 以后这天没有车了`;
    case "anchor-missing": return `${at} 前后没有这班车`;
    case "anchor-cancelled": return `这班车取消了`;
    default: return "找不到能接上的车";
  }
}
const NET = { "lignes-azur": "Lignes d'Azur", envibus: "Envibus", "zou-trains": "ZOU! 火车", sncf: "SNCF", palmbus: "Palm Bus", "cam-monaco": "摩纳哥公交" };
const feedText = (w) => w.covered
  ? `${NET[w.network] ?? w.network} 的时刻表只到 ${w.ends}，之后的要等新时刻表发布`
  : `${NET[w.network] ?? w.network} 的时刻表只到 ${w.ends}，这天还没有数据（新时刻表还没发布），这一段算不出来`;

function printPlan(rp, tz) {
  const r = rp.route;
  console.log(`\n${r.name} · ${rp.date}（${WD[weekday(rp.date)]}）`);
  for (const p of rp.plans) {
    const a = p.anchor?.departure;
    console.log(`\n── ${a ? `坐 ${clock(a.dep, tz)} 那班（${a.line}${a.headsign ? ` 往 ${a.headsign}` : ""}）` : "最早的走法"}`);
    if (!p.steps.length || p.warnings.length) { console.log(`   ${p.warnings.map((w) => warnText(w, rp, tz)).join("；") || "找不到能接上的车"}`); if (!p.steps.length) continue; }
    console.log(`   ${clock(p.start, tz)} 出发`);
    p.steps.forEach((s, i) => {
      const n = "①②③④⑤⑥⑦⑧"[i] ?? `${i + 1}.`;
      const slack = s.slackMinutes !== undefined ? `   换乘 ${s.slackMinutes} 分钟${s.slackMinutes <= 3 ? "（紧）" : ""}` : "";
      if (s.kind === "walk") console.log(`   ${n} 走路 ${clock(s.start, tz)} → ${clock(s.end, tz)}`);
      else console.log(`   ${n} ${fmtRide(rp, s, tz)}${slack}`);
      const before = p.anchor && s.leg < p.anchor.leg;
      for (const alt of s.alternatives ?? []) {
        if (alt.kind === "walk") console.log(before ? `      或者走过去：${clock(alt.start, tz)} 前出门` : `      或者走路：${clock(alt.end, tz)} 到`);
        else console.log(`      或者：${fmtRide(rp, alt, tz)}`);
      }
    });
    console.log(`   ${clock(p.end, tz)} 到`);
  }
  printStatus(rp, tz, false);
}

const MATCH = { train: "你会坐的车次", line: "这条线", stop: "这一站", mention: "提到了路线上的站" };
const EFFECT = { NO_SERVICE: "停运", REDUCED_SERVICE: "减少班次", SIGNIFICANT_DELAYS: "严重晚点", DETOUR: "改道", MODIFIED_SERVICE: "调整", STOP_MOVED: "站点移动" };
const CAUSE = { STRIKE: "罢工", ACCIDENT: "事故", WEATHER: "天气", MAINTENANCE: "维修", CONSTRUCTION: "施工", TECHNICAL_PROBLEM: "技术故障", DEMONSTRATION: "示威", POLICE_ACTIVITY: "警方行动", MEDICAL_EMERGENCY: "医疗急救" };

function printStatus(rp, tz, header = true) {
  if (header) console.log(`\n${rp.route.name} · ${rp.date}（${WD[weekday(rp.date)]}）`);
  const range = (d) => d.start ? `${clock(d.start, tz)}${d.end ? `–${clock(d.end, tz)}` : ""}` : "";
  const show = (d) => {
    const tags = [EFFECT[d.effect], CAUSE[d.cause]].filter(Boolean).join("，");
    // Name the trains of the plans first; just count the others.
    const planned = new Set(rp.plans.flatMap((p) => p.steps.flatMap((s) => [s.departure, ...(s.alternatives ?? []).map((a) => a.departure)])).filter(Boolean).map((x) => x.trainNumber));
    const hit = (d.trains ?? []).map((n) => rp.trains[n]).filter(Boolean).sort((a, b) => a.dep - b.dep);
    const mine = hit.length <= 3 ? hit : hit.filter((x) => planned.has(x.trainNumber));
    const others = hit.length - mine.length;
    const trains = [...mine.map((x) => `${x.line} ${clock(x.dep, tz)}（${x.trainNumber}）`), ...(others ? [`${mine.length ? "另外 " : ""}${others} 班车`] : [])];
    const when = d.dates?.length ? d.dates.map(([a, b]) => a === b ? a : `${a} 到 ${b}`).join("、") : range(d);
    console.log(`  · ${d.header.slice(0, 160)}${tags ? `（${tags}）` : ""}`);
    console.log(`    ${trains.length ? `你的车：${trains.join("、")}` : MATCH[d.match]} · ${d.network}${when ? ` · ${when}` : ""}`);
    if (d.description) console.log(`    ${d.description.slice(0, 200)}${d.description.length > 200 ? "…" : ""}`);
  };
  if (rp.disruptions.length) {
    console.log("\n异常：");
    rp.disruptions.forEach(show);
  }
  if (header && rp.upcoming?.length) {
    console.log("\n之后几天：");
    rp.upcoming.forEach(show);
  }
  if (!rp.disruptions.length && header) console.log(rp.date <= localDate(Date.now(), tz, 1) ? "  没有找到相关的异常。" : "  （只查得到今天和明天的异常）");
  if (rp.cancelled.length) {
    console.log("\n取消的车：");
    for (const d of rp.cancelled) console.log(`  · ${d.line}${d.trainNumber ? ` ${d.trainNumber}` : ""} ${clock(d.dep, tz)} ${rp.stopName(d.network, d.fromStop)} → ${rp.stopName(d.network, d.toStop)}`);
  }
  for (const w of rp.feedWarnings) console.log(`注意：${feedText(w)}`);
}

async function main() {
  if (cmd === "help" || cmd === "--help") {
    console.log(`navette plan [路线] [--tomorrow | --date YYYY-MM-DD]   这天怎么走（今天会用实时数据）
navette status [路线] [--tomorrow]                  这天路线上的异常、取消的车（只查得到今天和明天）
navette trip <从哪> <到哪> [--tomorrow | --date …] [--after HH:MM | --arrive HH:MM]
                                                    临时找路线：给几种走法（地点可以是存的地方、站名、「纬度,经度」、地址）
                                                    加 --save 名字 [--pick 2] 把第几种存成那天的临时行程
navette stops <网络> <站名>                         在某个网络里搜站
navette feeds                                       各个网络的数据状态
选项：--json  --refresh（重新下载时刻表）  --verbose
配置：${join(HOME, "config.json")}（或 NAVETTE_CONFIG）`);
    return;
  }
  if (cmd === "stops") {
    const [net, ...q] = rest;
    const reg = await loadRegistry();
    const { zip } = await getGtfsZip(findNetwork(reg, net), { dir: join(HOME, "cache"), refresh, log });
    const hits = searchStops(readStops(zip), q.join(" "));
    if (json) return console.log(JSON.stringify(hits, null, 2));
    const seen = new Set();
    for (const s of hits) { const k = s.name; if (seen.has(k)) continue; seen.add(k); console.log(`${s.name}  (${s.id})`); }
    return;
  }
  if (cmd === "feeds") {
    const reg = await loadRegistry();
    for (const n of reg.networks) {
      const rt = Object.keys(n.realtime ?? {}).join(", ") || "无";
      console.log(`${n.id.padEnd(14)} ${n.name}\n${"".padEnd(15)}实时：${rt}`);
    }
    return;
  }
  if (cmd === "plan" || cmd === "next" || cmd === "status") {
    const cfg = await loadConfig();
    const tz = cfg.timezone ?? "Europe/Paris";
    const date = typeof dateArg === "string" ? dateArg : localDate(Date.now(), tz, tomorrow ? 1 : 0);
    const routes = rest[0] ? cfg.routes.filter((r) => r.name === rest[0]) : cfg.routes.filter((r) => routeRunsOn(r, date, weekday));
    if (!routes.length) throw new Error(rest[0] ? `no route named "${rest[0]}"` : `no route for ${date}`);
    const out = [];
    for (const route of routes) {
      const rp = await planFor(route, date, cfg, { refresh, log });
      if (json) { const { route, stopName, ...rest } = rp; out.push({ route: route.name, ...rest }); }
      else if (cmd === "status") printStatus(rp, tz);
      else printPlan(rp, tz);
    }
    if (json) console.log(JSON.stringify(out, null, 2));
    return;
  }
  if (cmd === "trip") {
    const [from, to] = rest;
    if (!from || !to) throw new Error("用法：navette trip <从哪> <到哪> [--tomorrow | --date YYYY-MM-DD] [--after HH:MM | --arrive HH:MM] [--save 名字]");
    let cfg;
    try { cfg = await loadConfig(); } catch { cfg = { region: "fr-paca", routes: [] }; }
    const tz = cfg.timezone ?? "Europe/Paris";
    const date = typeof dateArg === "string" ? dateArg : localDate(Date.now(), tz, tomorrow ? 1 : 0);
    const r = await findTrips({ from, to, date, after: typeof afterArg === "string" ? afterArg : undefined, arriveBy: typeof arriveArg === "string" ? arriveArg : undefined }, cfg, { refresh, log });
    if (json) return console.log(JSON.stringify({ from: r.from, to: r.to, date: r.date, journeys: r.journeys, stops: Object.fromEntries(r.journeys.flatMap((j) => j.legs.flatMap((l) => [l.from, l.to])).map((i) => [i, r.graph.stops[i].name])) }, null, 2));
    const at = (sec) => clock(r.base + sec, tz);
    const name = (i) => r.graph.stops[i].name;
    console.log(`\n${r.from.label} → ${r.to.label} · ${date}（${WD[weekday(date)]}）`);
    if (!r.journeys.length) console.log("  找不到能到的走法（换乘最多三四次、换乘时走路最远 400 米）。");
    r.journeys.forEach((j, n) => {
      const mins = Math.round((j.arrive - j.leave) / 60);
      console.log(`\n${"①②③④⑤"[n]} ${at(j.leave)} 出发 → ${at(j.arrive)} 到（${mins} 分钟，${j.rides === 1 ? "不用换乘" : `换乘 ${j.rides - 1} 次`}）`);
      if (j.walkStart >= 60) console.log(`   走 ${Math.round(j.walkStart / 60)} 分钟到 ${name(j.legs[0].from)}`);
      for (const l of j.legs) {
        if (l.kind === "walk") console.log(name(l.from) === name(l.to) ? `   换站台，走 ${Math.round(l.seconds / 60)} 分钟` : `   走 ${Math.round(l.seconds / 60)} 分钟到 ${name(l.to)}`);
        else console.log(`   ${at(l.dep)} [${MODE[l.mode] || "车"}] ${l.line}${l.headsign ? ` 往 ${l.headsign}` : ""}  ${name(l.from)} → ${at(l.arr)} ${name(l.to)}`);
      }
      if (j.walkEnd >= 60) console.log(`   走 ${Math.round(j.walkEnd / 60)} 分钟到目的地`);
    });
    for (const w of r.feedWarnings) console.log(`注意：${feedText(w)}`);
    if (typeof saveArg === "string" && r.journeys.length) {
      const k = Math.min(r.journeys.length, Math.max(1, Number(pickArg) || 1)) - 1;
      const route = journeyToRoute(r.journeys[k], r.graph, saveArg, date);
      cfg.routes = [...cfg.routes.filter((x) => x.name !== saveArg), route];
      const path = process.env.NAVETTE_CONFIG ?? join(HOME, "config.json");
      await writeFile(path, JSON.stringify(cfg, null, 2));
      console.log(`\n存好了：第 ${k + 1} 种存成「${saveArg}」（只在 ${date}）。用 navette plan ${saveArg} --date ${date} 看那天的实时情况。`);
    }
    return;
  }
  throw new Error(`unknown command "${cmd}" (navette help)`);
}

main().catch((e) => { console.error(`navette: ${e.message}`); process.exit(1); });
