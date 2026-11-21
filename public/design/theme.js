// Runs in <head> before first paint (CSP allows only same-origin scripts, so this cannot be inline).
// Stored choice wins ("light" | "dark" | "auto"); a new visitor is "auto" and follows the OS.
(function () {
  var root = document.documentElement;
  function apply() {
    var pref = "auto";
    try { pref = localStorage.getItem("theme") || "auto"; } catch (e) {}
    var dark = pref === "auto" ? !!(window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches) : pref === "dark";
    root.dataset.theme = dark ? "dark" : "light";
  }
  apply();
  try { matchMedia("(prefers-color-scheme: dark)").addEventListener("change", apply); } catch (e) {}
})();
