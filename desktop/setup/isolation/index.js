// Only Setup's own commands pass, each with exactly its own arguments (src-tauri/src/main.rs).
(function () {
  var REFUSED = "byx_setup_refused";
  function takes(p, keys) {
    if (p === null || typeof p !== "object" || Array.isArray(p)) return false;
    var k = Object.keys(p);
    return k.length === keys.length && k.every(function (x) { return keys.indexOf(x) !== -1; });
  }
  var CHECKS = {
    pick_folder: function (p) { return takes(p, []); },
    install: function (p) { return takes(p, ["folder"]) && typeof p.folder === "string" && p.folder.length <= 1024; },
    uninstall: function (p) { return takes(p, ["action", "removeData"]) && ["show", "cancel", "remove"].indexOf(p.action) !== -1 && typeof p.removeData === "boolean"; },
    open_byx: function (p) { return takes(p, ["startAtLogin"]) && typeof p.startAtLogin === "boolean"; },
    copy_details: function (p) { return takes(p, []); },
    close: function (p) { return takes(p, ["startAtLogin"]) && (p.startAtLogin === null || typeof p.startAtLogin === "boolean"); },
  };
  window.__TAURI_ISOLATION_HOOK__ = function (msg) {
    var check = msg && typeof msg.cmd === "string" && Object.prototype.hasOwnProperty.call(CHECKS, msg.cmd) ? CHECKS[msg.cmd] : null;
    if (check && check(msg.payload)) return msg;
    return { cmd: REFUSED, callback: msg && msg.callback, error: msg && msg.error, payload: {}, options: msg && msg.options };
  };
})();
