// The CLIs under New chat (spec 6.2): which of claude, codex and copilot the engine's machine has (GET /api/v2/clis, src/desktop/clis.ts). On Byx Desktop that is this
// computer (cards on the first run, lib/firstRun.js isFirstRun); on a Server's console it is the Server, always as the short list (where: "this Server").
//   - First run (no chats yet, lib/firstRun.js isFirstRun): the three cards side by side, each found with its command and version, or not found with its official
//     install command, Copy and Install page; whose sign-in it is; the accounts the engine knows with Manage; Check again with "Checked just now."
//   - After that (compact): the short "CLIs on this computer" list, one row per CLI (version and accounts, or How to install, which opens the same command in place).
// Nothing here installs a CLI or touches a login: a CLI signs in in its own terminal, the first time a chat runs it. Everything the engine sends goes in as text.
import { h, clear } from "../lib/dom.js";
import { button, pill, kv, sec, item } from "../components.js";
import { getJson } from "../lib/socket.js";
import { accountList } from "../lib/accounts.js";
import { toolName } from "../lib/loginsData.js";
import { byxText } from "../lib/brand.js";
import { cliCards, anyFound, osOf, openExternal, cliLine } from "../lib/firstRun.js";

const URL_ = "/api/v2/clis";

/** nav(hash): go to a screen. compact(): true once this computer has chats (the short list instead of the cards). where: whose CLIs ("this computer", "this Server"). */
export function createFirstRun({ nav = (hash) => { location.hash = hash; }, compact = () => false, where = "this computer" } = {}) {
  let cards = null, failed = false, busy = false, note = "", focusKind = "";
  const open = new Set();      // the CLIs whose How to install is open in the short list
  const browserOs = osOf();      // the engine says its own OS (the CLI is installed there); the browser's is the fallback for an older engine
  const heading = "CLIs on " + where;
  const el = h("section", { class: "frw", "aria-label": heading });

  async function load(fresh) {
    if (busy) return;
    busy = true; if (fresh) { note = "Checking…"; draw(); }
    const r = await getJson(URL_ + (fresh ? "?fresh=1" : ""));
    busy = false; failed = !(r && r.ok); if (!failed) cards = cliCards(r, r.os === "win" || r.os === "unix" ? r.os : browserOs);
    note = failed ? "Could not ask the engine which CLIs are installed. Try again in a moment." : fresh ? "Checked just now." : "";
    draw();
  }

  async function copy(text, btn) {
    try { await navigator.clipboard.writeText(text); btn.textContent = "Copied"; } catch { btn.textContent = "Select and copy it"; }
  }
  // the official command with Copy and Install page (a card's lower half, and the short list's How to install)
  function how(c) {
    const cp = button("Copy");
    cp.addEventListener("click", () => copy(c.command, cp));
    return [h("p", { class: "fr-how" }, "To use it, install it yourself from " + c.where + ":"),
      h("code", { class: "field mono frcmd", title: c.command }, c.command),
      h("div", { class: "chipsrow" }, cp, button("Install page", { variant: "ghost", title: c.link, onClick: () => { if (!openExternal(c.link)) note = "Open " + c.link + " in your browser."; draw(); } }))];
  }

  function card(c) {
    return h("div", { class: "card frc" + (c.found ? "" : " miss") },
      h("div", { class: "frh" }, h("b", null, c.name), h("span", { class: "grow" }), pill(c.found ? "run" : "idle", c.found ? "Found" : "Not found")),
      kv([["Command", h("span", { class: "mono" }, c.bin)], [c.found ? "Version" : "Status", c.found ? c.version || "not known" : "Not on this computer"]]),
      ...(c.found ? [] : how(c)));
  }

  function row(c) {
    const l = cliLine(c, accountList());
    if (c.found) return [item(l.title, l.sub, pill("run", "Ready"))];
    const on = open.has(c.kind);
    const b = button("How to install", { onClick: () => { if (on) open.delete(c.kind); else open.add(c.kind); focusKind = c.kind; draw(); } });
    b.setAttribute("aria-expanded", String(on)); b.dataset.cli = c.kind;
    return [item(l.title, l.sub, b), on ? h("div", { class: "fr-hows" }, ...how(c)) : null];
  }

  function accounts() {
    const rows = accountList();
    if (!rows.length) return null;
    return h("div", { class: "fracc" },
      h("span", { class: "fracc-h" }, "Accounts"),
      ...rows.map((a) => h("span", { class: "tag", title: a.kind === "api" ? "A provider added in Settings" : toolName(a.kind) }, h("i", { class: "fracc-dot", "aria-hidden": "true", style: { background: a.color } }), a.label || a.id)),
      h("a", { class: "linkbtn", href: "#/settings/accounts", onClick: (e) => { e.preventDefault(); nav("#/settings/accounts"); } }, "Manage"));
  }

  function draw() {
    clear(el);
    const list = cards || [], short = compact();
    el.className = short ? "recent fr-short" : "frw";
    // Element.append writes a null as the text "null": the parts that are not shown are dropped first
    el.append(...[sec(heading),
      !cards && !failed ? h("p", { class: "fr-p" }, "Looking for claude, codex and copilot…") : null,
      cards && !anyFound(list) ? h("p", { class: "fr-p" }, "None of the three CLIs is installed yet. A chat runs one of them, so install at least one, then press Check again.") : null,
      list.length ? (short ? h("div", { class: "card list" }, ...list.flatMap(row).filter(Boolean)) : h("div", { class: "frcards" }, ...list.map(card))) : null,
      // whose sign-in it is, said once: the CLI's own, in its own terminal (spec 9: nothing about signing in inside the chat)
      short ? null : h("p", { class: "frnote" }, h("span", { class: "ic", "aria-hidden": "true" }, "i"), h("span", null, ...byxText("Each CLI signs in its own way, in its own terminal, the first time you use it. That sign-in belongs to the CLI: Byx never sees, stores or sends it."))),
      short ? null : accounts(),
      short && !note && anyFound(list) ? null : h("div", { class: "chipsrow fr-again" }, button("Check again", { onClick: () => load(true), disabled: busy }), note ? h("span", { class: "fr-p", role: "status" }, note) : null)].filter(Boolean));
    if (focusKind) { const b = el.querySelector('[data-cli="' + focusKind + '"]'); focusKind = ""; if (b) b.focus(); }
  }

  draw(); load(false);
  return { el, cards: () => cards || [], refresh: () => load(true), redraw: draw };
}
