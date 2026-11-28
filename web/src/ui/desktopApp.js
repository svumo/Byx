// Settings > This app (Byx Desktop only, lib/shell.js): start at login, in the tray (off by default; the same setting as the tray menu's), which side of the
// title bar the window buttons sit on (lib/windowButtons.js), and Quit.
// Closing the window keeps Byx and its chats running in the tray; Quit stops them, and the shell asks first when chats are running.
import { h } from "../lib/dom.js";
import { switchEl, segmented } from "../components.js";
import { buttonSide, setButtonSide } from "../lib/windowButtons.js";
import { byxText } from "../lib/brand.js";
import { startAtLogin, setStartAtLogin, quitApp } from "../lib/shell.js";

export function createDesktopApp() {
  const el = h("section", { class: "ntf-wrap" });
  /** @type {boolean | null} */
  let on = null;
  let msg = "", busy = false;

  async function set(/** @type {boolean} */ v) {
    if (busy) { draw(); return; }      // a second flip while the first is on its way: the switch goes back to what is known
    busy = true; msg = "";
    try { on = await setStartAtLogin(v); if (on !== v) msg = "This computer did not take the change."; }
    catch (e) { msg = String((e && /** @type {any} */ (e).message) || e || "The app did not answer.").slice(0, 200); }
    busy = false; draw();
  }
  async function quit() {
    try { await quitApp(); }
    catch (e) { msg = "Could not quit: " + String((e && /** @type {any} */ (e).message) || e || "the app did not answer.").slice(0, 200); draw(); }
  }
  function draw() {
    const box = h("div", { class: "ntf" },
      h("div", { class: "ntf-row" }, h("span", null, "Start at login, in the tray", h("small", null, byxText("Byx starts when you sign in to this computer, without opening the window."))),
        on === null ? h("small", null, "Checking…") : switchEl({ checked: on, label: "Start at login, in the tray", onChange: (x) => set(x) })),
      h("div", { class: "ntf-row" }, h("span", null, "Window buttons", h("small", null, "Which side of the title bar the close, minimise and maximise buttons sit on.")),
        segmented({ options: [{ value: "left", label: "Left" }, { value: "right", label: "Right" }], value: buttonSide(), onChange: (v) => setButtonSide(v) })),
      h("div", { class: "ntf-row" }, h("span", null, byxText("Quit Byx"), h("small", null, byxText("Stops Byx and every chat it runs. Closing the window keeps them running in the tray."))),
        h("button", { class: "btn", type: "button", onClick: () => quit() }, "Quit")));
    if (msg) box.append(h("div", { class: "ntf-msg err", role: "status" }, byxText(msg)));
    el.replaceChildren(h("h2", { class: "set-h" }, "This app"), box);
  }
  // Settings asks again now and then (the tray item may have changed it); the section is drawn again only when something changed, so focus stays put.
  async function refresh() {
    if (busy) return;
    let v = on, m = msg;
    try { v = await startAtLogin(); m = ""; } catch { if (on === null) { v = false; m = "Could not read the start at login setting."; } }
    if (busy || (v === on && m === msg)) return;
    on = v; msg = m; draw();
  }
  draw();
  return { el, refresh };
}
