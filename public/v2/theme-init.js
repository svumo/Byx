// Runs before the page's CSS paints, so a light-theme person never sees a dark flash. A classic script (not a module) because the CSP only allows
// script-src 'self' (no inline script). The same decision as lib/theme.js (test/v2-theme.test.js runs both and compares them). Keep them in step.
(function () {
  try {
    var p = localStorage.getItem("byx.v2.theme");
    if (p !== "light" && p !== "system") p = "dark";
    var t = p === "system" ? (window.matchMedia && !window.matchMedia("(prefers-color-scheme: dark)").matches ? "light" : "dark") : p;
    document.documentElement.setAttribute("data-theme", t);
    var m = document.querySelector('meta[name="theme-color"]');
    if (m) m.setAttribute("content", t === "light" ? "#f4f3ef" : "#0c0d10");
  } catch (e) { /* storage blocked: the stylesheet's default (dark) stands */ }
})();
