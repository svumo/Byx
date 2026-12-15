// Settings › About › Updates (spec 6.9, concept #prefs setSec = updates): "Byx Server <version>" or "Byx Desktop <version>" (the engine's own hello, GET /api/hello),
// how it is updated, and the What's new link. Byx Desktop also has the switch for its automatic look for a newer version.
// Build choice: no "Check now" button. The Web console's Server has no update check (it is updated on its host). Byx Desktop looks by itself (desktop/src-tauri/src/update.rs:
// when it starts, then at most every 6 hours while it is open; a newer version rings What's new and shows a banner there) and the tray's "Check for updates" asks right away.
// The window's only part is this switch (the shell's set_update_check, through lib/updateNotice.js), and the banner's install.
// Channel and "How versions are made" wait for automated releases (L3).
import { h } from "../lib/dom.js";
import { byxText } from "../lib/brand.js";
import { card, item, switchEl } from "../components.js";

/** The line under the switch, with the name in its font. */
export const autoLine = () => byxText("Asks GitHub when Byx starts, then at most every 6 hours while it is open.");
export const AUTO_NAME = "Check for new versions automatically";

/** The words of the version row (the title is the name, the product and the version). mode: "server" | "desktop"; version: the engine's ("" while unknown). -> { product, version, sub } */
export function updateRow(mode, version) {
  const desk = mode === "desktop", v = String(version || "").slice(0, 40);
  return {
    product: desk ? "Desktop" : "Server", version: v,
    sub: desk ? "To look for a newer version right now, choose Check for updates in the tray menu." : "Updated on the Server's host. What changed is in What's new.",
  };
}

/** getVersion(): the engine's version, or "" while it is not known. notice: lib/updateNotice.js (Byx Desktop only; null in a browser). */
export function createUpdates({ mode = "server", getVersion = () => "", notice = null } = {}) {
  const el = h("div", { class: "set-sec" });
  let sig = "", saving = false, failed = "";
  const desk = mode === "desktop" && !!notice;
  function autoRow() {
    const st = notice.get(), on = st ? st.auto : true;
    const sw = switchEl({ checked: on, label: AUTO_NAME, onChange: (v) => {
      if (saving) { sw.setAttribute("aria-checked", String(!v)); return; }
      saving = true; failed = "";
      notice.setAuto(v).catch(() => { failed = "Could not save this setting. It was put back."; }).finally(() => { saving = false; sig = ""; update(); });
    } });
    return item(AUTO_NAME, h("span", null, ...autoLine(), failed ? h("span", { class: "set-err", role: "alert" }, " " + failed) : null), sw);
  }
  function update() {
    const r = updateRow(mode, getVersion()), st = desk ? notice.get() : null, s = JSON.stringify([r, st ? st.auto : null, failed]);
    if (s === sig) return;
    sig = s;
    el.replaceChildren(h("div", { class: "grp" }, h("h3", null, "Updates"), card([
      item(h("span", null, ...byxText("Byx " + r.product + (r.version ? " " + r.version : ""))), h("span", null, ...byxText(r.sub)), null),
      ...(desk ? [autoRow()] : []),
      item("What's new", "Every merged change, newest first.", h("a", { class: "btn", href: "#/changelog" }, "Open")),
    ], { list: true })));
  }
  if (desk) notice.subscribe(() => update());
  update();
  return { el, update };
}
