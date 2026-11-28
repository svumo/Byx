// Byx Desktop's isolation hook (spec 6). Every IPC message from the window passes here first, in a frame of its own the console's scripts cannot reach.
// Only the allow-listed commands (src-tauri/src/policy.rs COMMANDS) go on, each with exactly its own arguments: open_external { url } with an https link,
// set_start_at_login { on } with a boolean, start_at_login {}, quit_app {} and window_control { action } with one of the title bar's four actions.
// Anything else is sent on renamed, so the shell refuses it as an unknown command (the caller's promise rejects instead of hanging). The shell checks
// everything again: this is the second lock, not the only one.
"use strict";
(function () {
  var REFUSED = "refused_by_isolation";
  var MAX = 2048;
  function plainObject(v) { return v !== null && typeof v === "object" && !Array.isArray(v) && Object.prototype.toString.call(v) === "[object Object]"; }
  function onlyKeys(o, keys) { var k = Object.keys(o); return k.length === keys.length && keys.every(function (x) { return k.indexOf(x) !== -1; }); }
  function httpsLink(s) {
    if (typeof s !== "string" || !s || s.length > MAX || /[\s\x00-\x1f\x7f]/.test(s)) return false;
    var u; try { u = new URL(s); } catch (e) { return false; }
    var host = u.hostname.toLowerCase();
    return u.protocol === "https:" && !u.username && !u.password && host.indexOf(".") > 0 && !/^[\d.]+$/.test(host) && host.charAt(0) !== "[" && !/(^|\.)localhost$/.test(host);
  }
  var CHECKS = {
    open_external: function (p) { return plainObject(p) && onlyKeys(p, ["url"]) && httpsLink(p.url); },
    start_at_login: function (p) { return plainObject(p) && onlyKeys(p, []); },
    set_start_at_login: function (p) { return plainObject(p) && onlyKeys(p, ["on"]) && typeof p.on === "boolean"; },
    quit_app: function (p) { return plainObject(p) && onlyKeys(p, []); },
    window_control: function (p) { return plainObject(p) && onlyKeys(p, ["action"]) && ["minimize", "toggle_maximize", "close", "drag"].indexOf(p.action) !== -1; },
  };
  window.__TAURI_ISOLATION_HOOK__ = function (msg) {
    var check = msg && typeof msg.cmd === "string" && Object.prototype.hasOwnProperty.call(CHECKS, msg.cmd) ? CHECKS[msg.cmd] : null;
    if (check && check(msg.payload)) return msg;
    return { cmd: REFUSED, callback: msg && msg.callback, error: msg && msg.error, payload: {}, options: msg && msg.options };
  };
})();
