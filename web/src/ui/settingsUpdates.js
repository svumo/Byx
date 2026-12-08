// Settings › About › Updates (spec 6.9, concept #prefs setSec = updates): "Byx Server <version>" or "Byx Desktop <version>" (the engine's own hello, GET /api/hello),
// how it is updated, and the What's new link.
// Build choice: no "Check now" button. The Web console's Server has no update check (it is updated on its host). Byx Desktop's check runs from Rust only
// (desktop/src-tauri/src/update.rs, the tray's "Check for updates"); the window has no command for it, so this row points there (adding one is for the owner).
// Channel and "How versions are made" wait for automated releases (L3).
import { h } from "../lib/dom.js";
import { byxText } from "../lib/brand.js";
import { card, item } from "../components.js";

/** The words of the version row (the title is the name, the product and the version). mode: "server" | "desktop"; version: the engine's ("" while unknown). -> { product, version, sub } */
export function updateRow(mode, version) {
  const desk = mode === "desktop", v = String(version || "").slice(0, 40);
  return {
    product: desk ? "Desktop" : "Server", version: v,
    sub: desk ? "To look for a newer version, choose Check for updates in the tray menu." : "Updated on the Server's host. What changed is in What's new.",
  };
}

/** getVersion(): the engine's version, or "" while it is not known. */
export function createUpdates({ mode = "server", getVersion = () => "" } = {}) {
  const el = h("div", { class: "set-sec" });
  let sig = "";
  function update() {
    const r = updateRow(mode, getVersion()), s = JSON.stringify(r);
    if (s === sig) return;
    sig = s;
    el.replaceChildren(h("div", { class: "grp" }, h("h3", null, "Updates"), card([
      item(h("span", null, ...byxText("Byx " + r.product + (r.version ? " " + r.version : ""))), h("span", null, ...byxText(r.sub)), null),
      item("What's new", "Every merged change, newest first.", h("a", { class: "btn", href: "#/changelog" }, "Open")),
    ], { list: true })));
  }
  update();
  return { el, update };
}
