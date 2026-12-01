#!/usr/bin/env node
// navette — commute timetables from open transit data.
import { readFile } from "node:fs/promises";
import { getGtfsZip, readStops } from "../dist/gtfs/static.js";
import { findNetwork } from "../dist/networks.js";
import { searchStops } from "../dist/stops.js";
import { clock, localDate, weekday } from "../dist/time.js";
import { HOME, loadConfig, loadRegistry, planFor } from "../dist/engine.js";
import { join } from "node:path";

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); if (i < 0) return undefined; const v = args[i + 1]; args.splice(i, v && !v.startsWith("--") ? 2 : 1); return v && !v.startsWith("--") ? v : true; };
const json = !!flag("--json");
const refresh = !!flag("--refresh");
const tomorrow = !!flag("--tomorrow");
const dateArg = flag("--date");
const verbose = !!flag("--verbose");
const log = (m) => { if (verbose || !json) console.error(`· ${m}`); };
const [cmd = "help", ...rest] = args;

const WD = { mon: "周一", tue: "周二", wed: "周三", thu: "周四", fri: "周五", sat: "周六", sun: "周日" };
const mins = (s) => Math.round(s / 60);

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
  return `${d.line}${d.headsign ? ` 往 ${d.headsign}` : ""}  ${clock(s.start, tz)}${sched} ${from} → ${clock(s.end, tz)} ${to}${live}`;
}

function printPlan(rp, tz) {
  const r = rp.route;
  console.log(`\n${r.name} · ${rp.date}（${WD[weekday(rp.date)]}）`);
  for (const p of rp.plans) {
    const a = p.anchor?.departure;
    console.log(`\n── ${a ? `坐 ${clock(a.dep, tz)} 那班（${a.line}${a.headsign ? ` 往 ${a.headsign}` : ""}）` : "最早的走法"}`);
    if (!p.steps.length || p.warnings.length) { console.log(`   ${p.warnings.join("；") || "找不到能接上的车"}`); if (!p.steps.length) continue; }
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
  if (rp.disruptions.length) {
    console.log("\n异常：");
    for (const d of rp.disruptions) console.log(`  · [${d.network}] ${d.header}${d.effect ? `（${d.effect}）` : ""}`);
  }
  for (const w of rp.feedWarnings) console.log(`注意：${w}`);
}

async function main() {
  if (cmd === "help" || cmd === "--help") {
    console.log(`navette plan [路线] [--tomorrow | --date YYYY-MM-DD]   这天怎么走（今天会用实时数据）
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
  if (cmd === "plan" || cmd === "next") {
    const cfg = await loadConfig();
    const tz = cfg.timezone ?? "Europe/Paris";
    const date = typeof dateArg === "string" ? dateArg : localDate(Date.now(), tz, tomorrow ? 1 : 0);
    const routes = rest[0] ? cfg.routes.filter((r) => r.name === rest[0]) : cfg.routes.filter((r) => !r.days || r.days.includes(weekday(date)));
    if (!routes.length) throw new Error(rest[0] ? `no route named "${rest[0]}"` : `no route for ${date}`);
    const out = [];
    for (const route of routes) {
      const rp = await planFor(route, date, cfg, { refresh, log });
      if (json) out.push({ route: rp.route.name, date: rp.date, plans: rp.plans, disruptions: rp.disruptions, timetableOnly: rp.timetableOnly, feedWarnings: rp.feedWarnings });
      else printPlan(rp, tz);
    }
    if (json) console.log(JSON.stringify(out, null, 2));
    return;
  }
  throw new Error(`unknown command "${cmd}" (navette help)`);
}

main().catch((e) => { console.error(`navette: ${e.message}`); process.exit(1); });
