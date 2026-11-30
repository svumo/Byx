// Runs in <head> before first paint (CSP allows only same-origin scripts, so this cannot be inline).
// The console's own choice wins (localStorage byx.v2.theme: "dark" | "light" | "system", web/src/lib/theme.js), then the older key "theme"
// ("light" | "dark" | "auto"); a new visitor follows the OS. Sets html[data-theme] to the resolved theme, as the console does.
(function () {
  var root = document.documentElement;
  function pref() {
    var v = null;
    try { v = localStorage.getItem("byx.v2.theme") || localStorage.getItem("theme"); } catch (e) {}
    return v === "dark" || v === "light" ? v : "auto";
  }
  function apply() {
    var p = pref();
    var dark = p === "auto" ? !!(window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches) : p === "dark";
    root.dataset.theme = dark ? "dark" : "light";
  }
  apply();
  try { matchMedia("(prefers-color-scheme: dark)").addEventListener("change", apply); } catch (e) {}
})();
