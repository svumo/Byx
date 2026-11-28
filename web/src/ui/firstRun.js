// Byx Desktop's first run, on the New chat screen (spec 9): which of claude, codex and copilot this computer has (GET /api/v2/clis, src/desktop/clis.ts), each one found with its
// version or not found with its official install command and link, "Check again", and the accounts the engine already knows (the table New chat uses). Desktop only:
// newChat.js builds it when lib/firstRun.js firstRunOn() says so, which a Server's console never does. Nothing here installs a CLI or touches a login: a CLI signs in in its
// own terminal, the first time a chat runs it. Everything the engine sends goes in as text.
import { h, clear } from "../lib/dom.js";
import { button } from "../components.js";
import { getJson } from "../lib/socket.js";
import { accountList } from "../lib/accounts.js";
import { toolName } from "../lib/loginsData.js";
import { byxText } from "../lib/brand.js";
import { cliCards, anyFound, osOf, openExternal } from "../lib/firstRun.js";

const URL_ = "/api/v2/clis";

/** nav(hash): go to a screen. */
export function createFirstRun({ nav = (hash) => { location.hash = hash; } } = {}) {
  let cards = null, failed = false, busy = false, note = "";
  const os = osOf();
  const el = h("section", { class: "fr", "aria-label": "Set up" });

  async function load(fresh) {
    if (busy) return;
    busy = true; if (fresh) { note = "Checking…"; draw(); }
    const r = await getJson(URL_ + (fresh ? "?fresh=1" : ""));
    busy = false; failed = !(r && r.ok); if (!failed) cards = cliCards(r, os);
    note = failed ? "Could not ask the engine which CLIs are installed. Try again in a moment." : fresh ? "Checked just now." : "";
    draw();
  }

  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); btn.textContent = "Copied"; } catch { btn.textContent = "Select and copy it"; }
  }

  function card(c) {
    const kids = [h("div", { class: "acc-h" }, h("b", null, c.name), h("span", { class: "grow" }), h("span", { class: "st " + (c.found ? "fr-ok" : "st--idle") }, c.found ? "Found" : "Not found")),
      h("div", { class: "kv" }, h("span", null, "Command"), h("b", { class: "mono" }, c.bin)),
      h("div", { class: "kv" }, h("span", null, c.found ? "Version" : "Status"), h("b", null, c.found ? c.version || "not known" : "Not on this computer"))];
    if (!c.found) {
      const cp = button("Copy");
      cp.addEventListener("click", () => copy(c.command, cp));
      kids.push(h("p", { class: "set-p fr-how" }, "To use it, install it yourself from " + c.where + ":"),
        h("code", { class: "mono fr-cmd" }, c.command),
        h("div", { class: "prov-btns" }, cp, button("Install page", { variant: "ghost", title: c.link, onClick: () => { if (!openExternal(c.link)) note = "Open " + c.link + " in your browser."; draw(); } })));
    }
    return h("div", { class: "acc-card fr-card" + (c.found ? "" : " fr-card--missing") }, ...kids);
  }

  function accounts() {
    const rows = accountList();
    if (!rows.length) return null;
    return h("div", { class: "fr-acc" },
      h("span", { class: "fr-acc-h" }, "Accounts"),
      ...rows.map((a) => h("span", { class: "chip fr-acc-chip", title: a.kind === "api" ? "A provider added in Settings" : toolName(a.kind) }, h("span", { class: "dot", style: { background: a.color } }), a.label || a.id)),
      h("a", { class: "linkbtn", href: "#/settings", onClick: (e) => { e.preventDefault(); nav("#/settings"); } }, "Manage"));
  }

  function draw() {
    clear(el);
    const list = cards || [];
    // Element.append writes a null as the text "null": the parts that are not shown are dropped first
    el.append(...[h("h2", { class: "set-h fr-h" }, "CLIs on this computer"),
      !cards && !failed ? h("p", { class: "set-p" }, "Looking for claude, codex and copilot…") : null,
      cards && !anyFound(list) ? h("p", { class: "set-p" }, "None of the three CLIs is installed yet. A chat runs one of them, so install at least one, then press Check again.") : null,
      list.length ? h("div", { class: "fr-cards" }, ...list.map(card)) : null,
      // whose sign-in it is, said once: the CLI's own, in its own terminal (spec 9: nothing about signing in inside the chat)
      h("p", { class: "set-p fr-note" }, ...byxText("Each CLI signs in its own way, in its own terminal, the first time you use it. That sign-in belongs to the CLI: Byx never sees, stores or sends it.")),
      accounts(),
      h("div", { class: "prov-btns" }, button("Check again", { onClick: () => load(true), disabled: busy }), note ? h("span", { class: "prov-note", role: "status" }, note) : null)].filter(Boolean));
  }

  draw(); load(false);
  return { el, cards: () => cards || [], refresh: () => load(true), redraw: draw };
}
