// 通勤卡的页面。这里没有网、不算路线：插件的 sidecar 那一半（src/card.ts）发 { type: "card", ... }，照着画；
// 倒计时按本机时钟每 15 秒走一次。发回去的只有三种：{ type: "ready" }、{ type: "refresh" }、{ type: "route", route, date }。
// 站名、公告是外面来的字：一律用 textContent 放，不拼 HTML。
(function () {
  "use strict";
  var $ = function (id) {
    return document.getElementById(id);
  };
  var card = null;
  var gotAt = 0;
  /** 用户点了哪种走法（标签的下标）；null 是跟着时间自动选。 */
  var chosen = null;

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function fill(node, children) {
    node.textContent = "";
    children.forEach(function (c) {
      if (c) node.appendChild(c);
    });
  }
  var pad = function (n) {
    return String(n).padStart(2, "0");
  };
  var clock = function (ms) {
    var d = new Date(ms);
    return pad(d.getHours()) + ":" + pad(d.getMinutes());
  };
  var mins = function (ms) {
    return Math.round(ms / 60000);
  };

  /** 跟着时间该看哪种走法：还没出发的第一种；都出发了就是还在路上的最后一种。取消的跳过。 */
  function autoPlan(now) {
    var ps = card.plans;
    for (var i = 0; i < ps.length; i++) if (!ps[i].cancelled && ps[i].leaveAt >= now - 60000) return i;
    for (var j = ps.length - 1; j >= 0; j--) if (!ps[j].cancelled && ps[j].arriveAt > now) return j;
    return ps.length ? ps.length - 1 : -1;
  }

  function countdown(p, now) {
    var count = $("count");
    count.className = "";
    if (!p) {
      count.textContent = "没有能接上的车";
      $("countnote").textContent = "";
      return;
    }
    var left = p.leaveAt - now;
    if (card.date && !isToday()) {
      count.textContent = clock(p.leaveAt) + " 出发";
      $("countnote").textContent = clock(p.arriveAt) + " 到";
    } else if (left > 60 * 60000) {
      count.textContent = clock(p.leaveAt) + " 出发";
      $("countnote").textContent = "还有 " + Math.floor(left / 3600000) + " 小时 " + (mins(left) % 60) + " 分钟";
    } else if (left > 0) {
      count.textContent = "还有 " + Math.max(1, mins(left)) + " 分钟出发";
      count.className = left <= 5 * 60000 ? "now" : left <= 15 * 60000 ? "soon" : "";
      $("countnote").textContent = clock(p.leaveAt) + " 出门 · " + clock(p.arriveAt) + " 到";
    } else if (p.arriveAt > now) {
      count.textContent = "在路上";
      $("countnote").textContent = clock(p.arriveAt) + " 到";
    } else {
      count.textContent = "这一趟已经过了";
      $("countnote").textContent = "";
    }
  }

  function isToday() {
    var d = new Date();
    return card.date === d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  // 车种的小图标（24×24，线条）：路径是写死的常量，不来自外面
  var ICONS = {
    tram: "M7 3h10M12 3v3M7 6h10a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2zM5 12h14M9 15h.01M15 15h.01M8 21l2-3M16 21l-2-3",
    metro: "M8 3h8a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zM5 11h14M9 14.5h.01M15 14.5h.01M8 22l2-4M16 22l-2-4",
    rail: "M8 3h8a3 3 0 0 1 3 3v9a3 3 0 0 1-3 3H8a3 3 0 0 1-3-3V6a3 3 0 0 1 3-3zM5 10h14M12 3v7M9 14.5h.01M15 14.5h.01M8 22l2-4M16 22l-2-4",
    bus: "M6 4h12a2 2 0 0 1 2 2v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a2 2 0 0 1 2-2zM4 11h16M12 4v7M7.5 14h.01M16.5 14h.01M7 17v2.5M17 17v2.5",
    coach: "M6 4h12a2 2 0 0 1 2 2v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a2 2 0 0 1 2-2zM4 11h16M7.5 14h.01M16.5 14h.01M7 17v2.5M17 17v2.5",
    ferry: "M3 19c2 1.5 4 1.5 6 0 2 1.5 4 1.5 6 0 2 1.5 4 1.5 6 0M5 16l1-5h12l1 5M9 11V7h6v4",
    cable: "M3 5l18-2M12 4v4M7 8h10a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM5 13h14",
    walk: "M13 5.5a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3zM10 21l2-6 2 2v4M8 12l3-4 3 1 2 3M11 8l-1.5 5",
  };
  function icon(mode) {
    var ns = "http://www.w3.org/2000/svg";
    var svg = document.createElementNS(ns, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("class", "icon");
    svg.setAttribute("aria-hidden", "true");
    var path = document.createElementNS(ns, "path");
    path.setAttribute("d", ICONS[mode] || ICONS.bus);
    svg.appendChild(path);
    return svg;
  }

  function badge(s) {
    if (s.kind === "walk") return el("span", "badge mu", "");
    if (s.cancelled) return el("span", "badge bad", "取消");
    if (s.source === "live") {
      if (s.late >= 2) return el("span", "badge late", "晚 " + s.late + " 分钟");
      if (s.late <= -2) return el("span", "badge live", "早 " + -s.late + " 分钟");
      return el("span", "badge live", "准点");
    }
    if (s.source === "waiting") return el("span", "badge mu", "还没有实时");
    return el("span", "badge mu", "时刻表");
  }

  function stepRow(s) {
    var li = el("li", "step mode-" + (s.mode || "other") + (s.cancelled ? " cancelled" : ""));
    var time = el("div", "time");
    var live = s.depLive !== undefined && Math.abs(s.depLive - s.dep) >= 60000;
    time.appendChild(document.createTextNode(clock(live ? s.depLive : s.dep)));
    if (live) time.appendChild(el("s", null, clock(s.dep)));
    var where = el("div", "where");
    // 第一行：车种（图标 + 「电车」）和线路；第二行：从哪到哪
    var head = el("div", "vehicle");
    var chip = el("span", "chip");
    chip.appendChild(icon(s.mode));
    chip.appendChild(document.createTextNode(s.modeName || ""));
    head.appendChild(chip);
    if (s.kind === "walk") {
      head.appendChild(el("span", "mu", mins(s.arr - s.dep) + " 分钟"));
      where.appendChild(head);
    } else {
      head.appendChild(el("span", "line", s.line));
      if (s.headsign) head.appendChild(el("span", "mu sm headsign", "往 " + s.headsign));
      where.appendChild(head);
      var route = el("div", "route");
      route.appendChild(document.createTextNode(s.from + " "));
      route.appendChild(el("span", "to", "→ " + s.to));
      where.appendChild(route);
    }
    fill(li, [time, where, badge(s), s.alt ? el("div", "alt", s.alt) : null]);
    return li;
  }

  function renderPlan(p) {
    var rows = [];
    if (!p) {
      fill($("steps"), [el("li", "mu sm", "这天算不出能接上的车，看看下面的说明。")]);
      return;
    }
    p.steps.forEach(function (s, i) {
      if (i > 0 && s.slack !== undefined) rows.push(el("li", "gap" + (s.slack <= 3 ? " tight" : ""), "换乘 " + s.slack + " 分钟" + (s.slack <= 3 ? "，有点紧" : "")));
      rows.push(stepRow(s));
    });
    var last = p.steps[p.steps.length - 1];
    var arr = el("li", "arrive");
    fill(arr, [el("div", "time", clock(last.arrLive || last.arr)), el("div", null, "到" + (last.to ? " " + last.to : ""))]);
    rows.push(arr);
    if (p.broken) rows.push(el("li", "mu sm", "有一段接不上：后面的车这天没有了，或者时刻表还没出。"));
    fill($("steps"), rows);
  }

  function render() {
    if (!card) return;
    var now = Date.now();
    $("name").textContent = card.route;
    $("name").disabled = card.choices.length < 2;
    $("day").textContent = card.day;
    var idx = chosen !== null && chosen < card.plans.length ? chosen : autoPlan(now);
    var p = idx >= 0 ? card.plans[idx] : null;
    countdown(p, now);

    var tabs = $("tabs");
    tabs.hidden = card.plans.length < 2;
    fill(
      tabs,
      card.plans.map(function (q, i) {
        var b = el("button", q.cancelled ? "off" : "", q.label);
        b.setAttribute("role", "tab");
        b.setAttribute("aria-selected", String(i === idx));
        b.addEventListener("click", function () {
          chosen = i;
          render();
        });
        return b;
      }),
    );
    renderPlan(p);

    $("alertsBox").hidden = card.alerts.length === 0;
    fill(
      $("alerts"),
      card.alerts.map(function (a) {
        return el("li", null, a.text);
      }),
    );
    $("upcomingBox").hidden = card.upcoming.length === 0;
    fill(
      $("upcoming"),
      card.upcoming.map(function (u) {
        var li = el("li");
        if (u.when) li.appendChild(el("span", "when", u.when));
        li.appendChild(document.createTextNode(u.text));
        return li;
      }),
    );
    $("notes").textContent = card.notes.join("；");
    $("source").textContent = card.live ? "实时数据" : "按时刻表（实时只有当天的）";
    $("at").textContent = "更新于 " + clock(card.at);

    var menu = $("routes");
    fill(
      menu,
      card.choices.map(function (c) {
        var b = el("button", null, c.label);
        b.setAttribute("role", "menuitemradio");
        b.setAttribute("aria-checked", String(c.route === card.route && c.date === card.date));
        b.addEventListener("click", function () {
          menu.hidden = true;
          $("name").setAttribute("aria-expanded", "false");
          chosen = null;
          cirra.send({ type: "route", route: c.route, date: c.date });
        });
        return b;
      }),
    );
    fit();
  }

  function fit() {
    cirra.setHeight(Math.ceil($("card").getBoundingClientRect().height) + 12);
  }

  $("name").addEventListener("click", function () {
    var menu = $("routes");
    menu.hidden = !menu.hidden;
    $("name").setAttribute("aria-expanded", String(!menu.hidden));
    fit();
  });
  $("close").addEventListener("click", function () {
    cirra.close();
  });
  $("refresh").addEventListener("click", function () {
    $("at").textContent = "正在刷新……";
    cirra.send({ type: "refresh" });
  });
  cirra.drag($("card"));
  cirra.onMessage(function (data) {
    if (!data || data.type !== "card") return;
    if (card && (card.route !== data.route || card.date !== data.date)) chosen = null;
    card = data;
    gotAt = Date.now();
    render();
  });
  if (cirra.theme)
    cirra.theme.onChange(function () {
      render();
    });
  cirra.send({ type: "ready" });
  setInterval(function () {
    render();
    // 插件那边每分钟发一份；三分钟没收到就再要一次
    if (Date.now() - gotAt > 3 * 60000) cirra.send({ type: "ready" });
  }, 15000);
})();
