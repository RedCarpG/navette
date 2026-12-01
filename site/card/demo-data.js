// 演示用的数据：路线、车次都是编的（不是谁的真实通勤），时间按现在算，倒计时会走。
// 格式和 Cirra 插件发给通勤卡的一样（cirra-plugins 的 plugins/commute/src/card.ts 的 CardData）。
(function () {
  "use strict";
  var MIN = 60000;
  var now = Date.now();
  var t0 = Math.ceil(now / MIN) * MIN; // 下一整分钟
  var at = function (m) {
    return t0 + m * MIN;
  };
  var pad = function (n) {
    return String(n).padStart(2, "0");
  };
  var clock = function (ms) {
    var d = new Date(ms);
    return pad(d.getHours()) + ":" + pad(d.getMinutes());
  };
  var dayStr = function (add) {
    var d = new Date(now + add * 86400000);
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  };
  var WD = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  var wd = function (add) {
    return WD[new Date(now + add * 86400000).getDay()];
  };

  function ride(mode, modeName, line, headsign, from, to, dep, arr, x) {
    var s = { kind: "ride", mode: mode, modeName: modeName, line: line, headsign: headsign, from: from, to: to, dep: at(dep), arr: at(arr), source: "timetable", late: 0, cancelled: false };
    for (var k in x || {}) s[k] = x[k];
    return s;
  }
  function walk(dep, arr) {
    return { kind: "walk", mode: "walk", modeName: "走路", line: "", headsign: "", from: "", to: "", dep: at(dep), arr: at(arr), source: "timetable", late: 0, cancelled: false };
  }
  function live(min) {
    return { source: "live", late: min };
  }

  // 「去公司」：电车 → 火车 → 公交，常坐两班火车
  function commute(trainLate, cancelFirst, liveOn, offset) {
    var o = offset || 0;
    var L = liveOn ? live(0) : {};
    var first = {
      label: clock(at(o + 26)) + " 的 C3 火车",
      leaveAt: at(o + 14),
      arriveAt: at(o + 70 + (trainLate > 6 ? 15 : 0)),
      broken: false,
      cancelled: !!cancelFirst,
      steps: [
        ride("tram", "电车", "L1", "Hôpital Pasteur", "Masséna", "Gare Thiers", o + 14, o + 19, Object.assign({}, L, { alt: "或者 " + clock(at(o + 9)) + " 前走过去" })),
        walk(o + 19, o + 22),
        ride("rail", "火车", "C3", "Grasse", "Nice-Ville", "Antibes", o + 26, o + 47, Object.assign(liveOn ? live(trainLate) : {}, {
          slack: 4,
          depLive: trainLate ? at(o + 26 + trainLate) : undefined,
          arrLive: trainLate ? at(o + 47 + trainLate) : undefined,
          cancelled: !!cancelFirst,
        })),
        ride("bus", "公交", "1", "Sophia Antipolis", "Gare SNCF Antibes", "Sophia Antipolis", o + 52 + (trainLate > 6 ? 15 : 0), o + 70 + (trainLate > 6 ? 15 : 0), { slack: trainLate > 6 ? 20 - trainLate : 5 }),
      ],
    };
    var second = {
      label: clock(at(o + 56)) + " 的 C3 火车",
      leaveAt: at(o + 44),
      arriveAt: at(o + 100),
      broken: false,
      cancelled: false,
      steps: [
        ride("tram", "电车", "L1", "Hôpital Pasteur", "Masséna", "Gare Thiers", o + 44, o + 49, Object.assign({}, liveOn ? { source: "waiting" } : {}, { alt: "或者 " + clock(at(o + 39)) + " 前走过去" })),
        walk(o + 49, o + 52),
        ride("rail", "火车", "C3", "Grasse", "Nice-Ville", "Antibes", o + 56, o + 77, Object.assign({}, liveOn ? { source: "waiting" } : {}, { slack: 4 })),
        ride("bus", "公交", "1", "Sophia Antipolis", "Gare SNCF Antibes", "Sophia Antipolis", o + 82, o + 100, { slack: 5 }),
      ],
    };
    return [first, second];
  }

  var choices = [
    { route: "去公司", date: dayStr(0), label: "今天 · 去公司" },
    { route: "去公司", date: dayStr(1), label: "明天 · 去公司" },
    { route: "看电影", date: dayStr(2), label: wd(2) + " · 看电影（临时行程）" },
  ];
  var base = { type: "card", route: "去公司", day: "今天 · " + wd(0), date: dayStr(0), choices: choices, alerts: [], upcoming: [], notes: ["Envibus 没有实时数据，按时刻表"], live: true, at: now };
  function card(x) {
    var c = {};
    for (var k in base) c[k] = base[k];
    for (var j in x) c[j] = x[j];
    return c;
  }

  window.DEMO = {
    ontime: card({ plans: commute(0, false, true) }),
    late: card({ plans: commute(12, false, true) }),
    cancelled: card({
      plans: commute(0, true, true),
      alerts: [{ text: clock(at(26)) + " 的 C3 火车 取消了" }, { text: "Une panne sur le train entraîne sa suppression" }],
      upcoming: [{ when: "12-05–12-06", text: "TRAVAUX CANNES-GRASSE SAMEDI-DIMANCHE（这几天你不走这条路线，只是提一下）" }],
    }),
    tomorrow: card({ day: "明天 · " + wd(1), date: dayStr(1), live: false, notes: [], plans: commute(0, false, false, 24 * 60 - 14) }),
    trip: card({
      route: "看电影",
      day: wd(2) + " · 临时行程",
      date: dayStr(2),
      live: false,
      notes: [],
      plans: [
        {
          label: "最早的走法",
          leaveAt: at(2 * 24 * 60 + 120),
          arriveAt: at(2 * 24 * 60 + 151),
          broken: false,
          cancelled: false,
          steps: [
            walk(2 * 24 * 60 + 120, 2 * 24 * 60 + 125),
            ride("rail", "火车", "C3", "Ventimiglia", "Antibes", "Nice-Ville", 2 * 24 * 60 + 127, 2 * 24 * 60 + 142, { slack: 2 }),
            walk(2 * 24 * 60 + 142, 2 * 24 * 60 + 151),
          ],
        },
      ],
    }),
  };
  // 换路线时用哪份
  window.DEMO_BY_CHOICE = function (route, date) {
    if (route === "看电影") return "trip";
    return date === dayStr(1) ? "tomorrow" : "ontime";
  };
})();
