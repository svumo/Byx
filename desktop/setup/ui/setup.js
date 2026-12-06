// Byx Setup's screens: one of them drawn from the state the shell sends (src-tauri/src/model.rs View); every button is one of the shell's commands.
"use strict";
(function () {
  const $ = (id) => /** @type {any} */ (document.getElementById(id));
  const shell = /** @type {any} */ (window).__TAURI_INTERNALS__;
  const call = (cmd, args) => (shell ? shell.invoke(cmd, args || {}) : Promise.resolve(null));
  const SCREENS = { welcome: "welcome", installing: "working", removing: "working", done: "done", removed: "done", uninstall: "uninstall", error: "error" };
  const TAGS = { done: "[ ok ]", run: "[ .. ]", wait: "[    ]" };
  let view = null;

  function show(v) {
    if (!v) return;
    const entered = !view || view.screen !== v.screen;
    view = v;
    const section = SCREENS[v.screen];
    document.querySelectorAll("[data-screen]").forEach((s) => { /** @type {any} */ (s).hidden = /** @type {any} */ (s).dataset.screen !== section; });
    const working = section === "working", removing = v.screen === "removing", removed = v.screen === "removed";
    $("close").hidden = working;
    $("version").textContent = "v" + v.version;

    if (entered || document.activeElement !== $("folder")) $("folder").value = v.folder;
    $("folder").readOnly = v.installed;
    $("browse").hidden = v.installed;
    $("note").textContent = v.note;
    $("note").hidden = !v.note;
    $("chips").hidden = !!v.note; // a message takes the chips' room: the window never scrolls
    $("install").textContent = v.installed ? "Reinstall" : "Install";
    $("install").disabled = !v.canInstall;
    $("remove-link").hidden = !v.installed;

    $("working-title").textContent = removing ? "Removing Byx" : "Installing Byx";
    $("install-steps").hidden = removing;
    $("remove-steps").hidden = !removing;
    $("remove-data-step").hidden = !v.removeData;
    $("prow").hidden = removing;
    $("detail").hidden = removing;
    $("install-steps").querySelectorAll(".step").forEach((row, i) => {
      row.className = "step " + v.steps[i];
      row.querySelector(".tag").textContent = TAGS[v.steps[i]];
    });
    $("fill").style.width = v.percent + "%";
    $("pct").textContent = v.percent + "%";
    $("prog").setAttribute("aria-valuenow", String(v.percent));
    $("detail").textContent = v.detail;

    $("done-title").textContent = removed ? "Byx was removed" : "Byx is ready";
    $("done-lede").textContent = removed ? v.note : "Find it in the Start menu any time.";
    $("login-row").hidden = removed;
    $("open").hidden = removed;
    if (entered && v.screen === "done") { $("login").checked = v.startAtLogin; $("done-note").hidden = true; }

    $("error-title").textContent = v.errorTitle;
    $("cause").textContent = v.cause;
    $("raw").textContent = v.raw;
    $("retry").hidden = !v.retry;
    if (entered) $("copy").textContent = "Copy details";
  }

  /** A command that could not run says why under the buttons of the screen it came from. */
  const failed = (where) => (e) => { $(where).textContent = String(e); $(where).hidden = false; };
  const run = (cmd, args) => call(cmd, args).then(show);
  const install = (folder) => run("install", { folder }).catch(failed("note"));
  const uninstall = (action, removeData) => run("uninstall", { action, removeData }).catch(failed("cause"));
  const close = () => call("close", { startAtLogin: view && view.screen === "done" ? $("login").checked : null }).catch(() => {});

  $("browse").addEventListener("click", () => run("pick_folder").catch(failed("note")));
  $("install").addEventListener("click", () => install($("folder").value));
  $("remove-link").addEventListener("click", () => uninstall("show", false));
  $("cancel").addEventListener("click", () => uninstall("cancel", false));
  $("remove").addEventListener("click", () => uninstall("remove", $("remove-data").checked));
  $("open").addEventListener("click", () => call("open_byx", { startAtLogin: $("login").checked }).catch(failed("done-note")));
  $("done-close").addEventListener("click", close);
  $("close").addEventListener("click", close);
  $("retry").addEventListener("click", () => (view.retry === "uninstall" ? uninstall("remove", view.removeData) : install(view.folder)));
  $("copy").addEventListener("click", () => call("copy_details").then((text) => navigator.clipboard.writeText(text || $("raw").textContent))
    .then(() => { $("copy").textContent = "Copied"; }, () => { $("copy").textContent = "Couldn't copy"; }));

  /** In a plain browser (no shell): a sample of the screen the address asks for, to look at the screens without installing anything. */
  function sample() {
    const q = new URLSearchParams(location.search), theme = q.get("theme"), screen = q.get("screen") || "welcome";
    if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
    return {
      screen: screen in SCREENS ? screen : "welcome", version: "2.0.0", folder: "C:\\Users\\you\\AppData\\Local\\Programs\\Byx",
      installed: q.has("installed"), canInstall: true, note: screen === "removed" ? "Your chats, memory and settings are still on this PC." : "", startAtLogin: true,
      percent: 40, steps: ["done", "run", "wait", "wait"], detail: "engine\\node_modules\\node-pty\\build\\Release\\pty.node", removeData: false,
      errorTitle: "Byx wasn't installed", cause: "Byx is still running. Close it from the tray, then try again.", raw: "nsis did not run · running: byx-desktop.exe", retry: "install",
    };
  }

  /** @type {any} */ (window).byxSetup = { show };
  show(/** @type {any} */ (window).__BYX_SETUP__ || sample());
})();
