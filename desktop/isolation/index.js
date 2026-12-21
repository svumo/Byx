// Byx Desktop's isolation hook (spec 6). Every IPC message from the window passes here first, in a frame of its own the console's scripts cannot reach.
// Only the allow-listed commands (src-tauri/src/policy.rs COMMANDS) go on, each with exactly its own arguments: open_external { url } with an https link,
// set_start_at_login { on } with a boolean, start_at_login {}, quit_app {}, window_control { action } with one of the title bar's four actions, open_notify_settings {}, pick_folder {},
// and the Linked Servers' six (src-tauri/src/linked.rs): server_links {}, server_link_start { address, name }, server_link_status / server_unlink { origin },
// server_access_token { origin, fresh } (fresh a boolean) and server_reconfirm { origin, code }, every one of those a short string,
// and the updates' three: update_status {}, install_update {} (it names no version or address: the shell reads its own update channel) and set_update_check { on } with a boolean.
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
  function text(s) { return typeof s === "string" && s.length <= MAX; }
  var CHECKS = {
    open_external: function (p) { return plainObject(p) && onlyKeys(p, ["url"]) && httpsLink(p.url); },
    start_at_login: function (p) { return plainObject(p) && onlyKeys(p, []); },
    set_start_at_login: function (p) { return plainObject(p) && onlyKeys(p, ["on"]) && typeof p.on === "boolean"; },
    quit_app: function (p) { return plainObject(p) && onlyKeys(p, []); },
    open_notify_settings: function (p) { return plainObject(p) && onlyKeys(p, []); },
    pick_folder: function (p) { return plainObject(p) && onlyKeys(p, []); },
    window_control: function (p) { return plainObject(p) && onlyKeys(p, ["action"]) && ["minimize", "toggle_maximize", "close", "drag"].indexOf(p.action) !== -1; },
    server_links: function (p) { return plainObject(p) && onlyKeys(p, []); },
    server_link_start: function (p) { return plainObject(p) && onlyKeys(p, ["address", "name"]) && text(p.address) && text(p.name); },
    server_link_status: function (p) { return plainObject(p) && onlyKeys(p, ["origin"]) && text(p.origin); },
    server_access_token: function (p) { return plainObject(p) && onlyKeys(p, ["origin", "fresh"]) && text(p.origin) && typeof p.fresh === "boolean"; },
    server_reconfirm: function (p) { return plainObject(p) && onlyKeys(p, ["origin", "code"]) && text(p.origin) && text(p.code); },
    server_unlink: function (p) { return plainObject(p) && onlyKeys(p, ["origin"]) && text(p.origin); },
    update_status: function (p) { return plainObject(p) && onlyKeys(p, []); },
    install_update: function (p) { return plainObject(p) && onlyKeys(p, []); },
    set_update_check: function (p) { return plainObject(p) && onlyKeys(p, ["on"]) && typeof p.on === "boolean"; },
  };
  window.__TAURI_ISOLATION_HOOK__ = function (msg) {
    var check = msg && typeof msg.cmd === "string" && Object.prototype.hasOwnProperty.call(CHECKS, msg.cmd) ? CHECKS[msg.cmd] : null;
    if (check && check(msg.payload)) return msg;
    return { cmd: REFUSED, callback: msg && msg.callback, error: msg && msg.error, payload: {}, options: msg && msg.options };
  };
})();
