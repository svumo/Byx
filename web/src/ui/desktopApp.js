// Settings > This app (Byx Desktop only, lib/shell.js): start at login, in the tray (off by default; the same setting as the tray menu's), and Quit.
// Closing the window keeps Byx and its chats running in the tray; Quit stops them, and the shell asks first when chats are running.
import { h } from "../lib/dom.js";
import { switchEl } from "../components.js";
import { byxText } from "../lib/brand.js";
import { startAtLogin, setStartAtLogin, quitApp } from "../lib/shell.js";

export function createDesktopApp() {
  const el = h("section", { class: "ntf-wrap" });
  /** @type {boolean | null} */
  let on = null;
  let msg = "", busy = false;

  async function set(/** @type {boolean} */ v) {
    if (busy) return; busy = true; msg = "";
    try { on = await setStartAtLogin(v); if (on !== v) msg = "This computer did not take the change."; }
    catch (e) { msg = String((e && /** @type {any} */ (e).message) || e || "The app did not answer.").slice(0, 200); }
    busy = false; draw();
  }
  function draw() {
    const box = h("div", { class: "ntf" },
      h("div", { class: "ntf-row" }, h("span", null, "Start at login, in the tray", h("small", null, byxText("Byx starts when you sign in to this computer, without opening the window."))),
        on === null ? h("small", null, "Checking…") : switchEl({ checked: on, label: "Start at login, in the tray", onChange: (x) => set(x) })),
      h("div", { class: "ntf-row" }, h("span", null, byxText("Quit Byx"), h("small", null, byxText("Stops Byx and every chat it runs. Closing the window keeps them running in the tray."))),
        h("button", { class: "btn", type: "button", onClick: () => { quitApp().catch(() => {}); } }, "Quit")));
    if (msg) box.append(h("div", { class: "ntf-msg err", role: "status" }, msg));
    el.replaceChildren(h("h2", { class: "set-h" }, "This app"), box);
  }
  async function refresh() {
    try { on = await startAtLogin(); } catch { on = false; msg = "Could not read the start at login setting."; }
    draw();
  }
  draw();
  return { el, refresh };
}
