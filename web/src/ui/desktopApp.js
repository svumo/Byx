// Settings › General, Byx Desktop only (lib/shell.js): Window buttons (which side of the title bar they sit on, lib/windowButtons.js), Start at login, in the tray
// (off by default; the same setting as the tray menu's), and Quit Byx. Returned as item rows [.li] that General puts in its list.
// Closing the window keeps Byx and its chats running in the tray; Quit stops them, and the shell asks first when chats are running.
import { h } from "../lib/dom.js";
import { switchEl, segmented } from "../components.js";
import { buttonSide, setButtonSide } from "../lib/windowButtons.js";
import { byxText } from "../lib/brand.js";
import { startAtLogin, setStartAtLogin, quitApp } from "../lib/shell.js";

const row = () => h("div", { class: "li" });
const title = (b, sub) => h("div", { class: "li-t" }, h("b", null, b), sub ? h("small", null, sub) : null);      // b, sub: text or byxText() parts

export function createDesktopApp() {
  /** @type {boolean | null} */
  let on = null;
  let msg = "", busy = false;
  const sideRow = row(), startRow = row(), quitRow = row();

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
    sideRow.replaceChildren(title("Window buttons", "Which side of the title bar they sit on."),
      segmented({ label: "Window buttons", options: [{ value: "right", label: "Right (Windows)" }, { value: "left", label: "Left (macOS style)" }], value: buttonSide(), onChange: (v) => setButtonSide(v) }));
    startRow.replaceChildren(title("Start at login, in the tray", byxText("Byx starts when you sign in, without opening the window.")),
      on === null ? h("small", { class: "set-wait" }, "Checking…") : switchEl({ checked: on, label: "Start at login, in the tray", onChange: (x) => set(x) }));
    quitRow.replaceChildren(h("div", { class: "li-t" }, h("b", null, ...byxText("Quit Byx")), h("small", null, ...byxText("Stops Byx and every chat it runs. Closing the window keeps them running in the tray.")),
      msg ? h("small", { class: "set-err", role: "status" }, ...byxText(msg)) : null),
      h("button", { class: "btn", type: "button", onClick: () => quit() }, "Quit"));
  }
  // Settings asks again now and then (the tray item may have changed it); the rows are drawn again only when something changed, so focus stays put.
  async function refresh() {
    if (busy) return;
    let v = on, m = msg;
    try { v = await startAtLogin(); m = ""; } catch { if (on === null) { v = false; m = "Could not read the start at login setting."; } }
    if (busy || (v === on && m === msg)) return;
    on = v; msg = m; draw();
  }
  draw();
  return { rows: [sideRow, startRow, quitRow], refresh };
}
