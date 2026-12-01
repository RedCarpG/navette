// 演示版的 window.js：Cirra 里由主线提供（cirra.send / onMessage / drag / close / setHeight / theme）。
// 这里按网址参数挑一份编的数据（?s=ontime|late|cancelled|tomorrow|trip），?theme=dark 用深色。
// 页面放在介绍页的 iframe 里时，高度经 postMessage 告诉外面。
(function () {
  "use strict";
  var q = new URLSearchParams(location.search);
  var scenario = q.get("s") || "ontime";
  var listener = null;
  var DARK = {
    "--cirra-bubble-bg": "#23262d", "--cirra-bubble-text": "#e6e6e6", "--cirra-bubble-border": "#3a3f4a",
    "--cirra-muted": "#9aa3ad", "--cirra-line": "rgba(255,255,255,.14)", "--cirra-accent": "#5aa2f0",
  };
  var LIGHT = {
    "--cirra-bubble-bg": "#ffffff", "--cirra-bubble-text": "#222222", "--cirra-bubble-border": "#d0d4da",
    "--cirra-muted": "#7d8590", "--cirra-line": "rgba(128,128,128,.28)", "--cirra-accent": "#2f7fd8",
  };
  function applyTheme(dark) {
    var vars = dark ? DARK : LIGHT;
    for (var k in vars) document.documentElement.style.setProperty(k, vars[k]);
    document.documentElement.style.colorScheme = dark ? "dark" : "light";
  }
  applyTheme(q.get("theme") === "dark");
  // In Cirra the shell gives the page its font (theme "follow"); here we set the system one.
  document.documentElement.style.fontFamily = 'system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", "Noto Sans CJK SC", sans-serif';
  document.documentElement.style.fontSize = "14px";
  function deliver() {
    if (listener && window.DEMO[scenario]) setTimeout(function () { listener(JSON.parse(JSON.stringify(window.DEMO[scenario]))); }, 30);
  }
  window.addEventListener("message", function (e) {
    var d = e.data || {};
    if (d.type === "demo-scenario") { scenario = d.s; deliver(); }
    if (d.type === "demo-theme") applyTheme(!!d.dark);
  });
  window.cirra = {
    send: function (m) {
      if (!m) return;
      if (m.type === "ready" || m.type === "refresh") deliver();
      if (m.type === "route") { scenario = window.DEMO_BY_CHOICE(m.route, m.date); deliver(); parent.postMessage({ type: "demo-scenario-changed", s: scenario }, "*"); }
    },
    onMessage: function (fn) { listener = fn; },
    drag: function () {},
    close: function () { parent.postMessage({ type: "demo-close" }, "*"); },
    setHeight: function (h) { parent.postMessage({ type: "demo-height", h: h }, "*"); },
  };
})();
