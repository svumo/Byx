// The CLIs under New chat (spec 6.2): which of claude, codex and copilot the engine's machine has (GET /api/v2/clis, src/desktop/clis.ts). On Byx Desktop that is this
// computer (cards on the first run, lib/firstRun.js isFirstRun); on a Server's console it is the Server, always as the short list (where: "this Server").
//   - First run (no chats yet, lib/firstRun.js isFirstRun): the three cards side by side, each found with its command and version, or not found with its official
//     install command, Copy and Install page; whose sign-in it is; the accounts the engine knows (each with the email its folder is signed in to) with Manage, and the login
//     folders already on the computer that are not accounts yet (~/.claude-<name> and the like, GET /api/v2/logins found) with Add for each; Check again with "Checked just now."
//   - After that (compact): the short "CLIs on this computer" list, one row per CLI: version and accounts, then Ready (signed in), Sign in (to Settings › Accounts), or
//     for a missing one How to install, which opens the same command in place. Shown again after New chat was left (reopen), it asks the engine and the account table again.
//   - Set up (lib/firstRun.js setupDone: a CLI found and signed in, and a chat exists): no list, one line instead, "CLIs: Claude Code ready, 2 need sign-in." and a Settings
//     link to Settings › Accounts (cliSummary). Check again shows only with a note. The line is remembered per browser (rememberSetup), so a reload shows it at once while the
//     engine and the chat list answer, not "Looking for…"; it is forgotten when no CLI is ready.
// Nothing here installs a CLI or touches a login: a CLI signs in in its own terminal (Settings › Accounts › Sign in). Add only names a folder that is already there as an account.
// Everything the engine sends goes in as text.
import { h, clear } from "../lib/dom.js";
import { button, pill, kv, sec, item } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { accountList, loadAccounts } from "../lib/accounts.js";
import { toolName, adoptBody, identityText } from "../lib/loginsData.js";
import { byxText } from "../lib/brand.js";
import { cliCards, anyFound, osOf, openExternal, cliLine, setupDone, cliSummary, rememberSetup, setupLine } from "../lib/firstRun.js";
import { createDiscoverList } from "./discoverList.js";
import { createSetupStep } from "./setupStep.js";
import { createCrosstalkPanel } from "./crosstalk.js";

const URL_ = "/api/v2/clis";

/** nav(hash): go to a screen. compact(): true once this computer has chats (the short list instead of the cards). where: whose CLIs ("this computer", "this Server").
 *  chats(): the chat rows, for the one line once set up (setupDone). loaded(): false while the chat list has not arrived. */
export function createFirstRun({ nav = (hash) => { location.hash = hash; }, compact = () => false, where = "this computer", onProjects = () => {}, chats = () => [], loaded = () => true } = {}) {
  let cards = null, failed = false, busy = false, note = "", focusKind = "", found = [], adding = "", foundAsked = false;
  const open = new Set();      // the CLIs whose How to install is open in the short list
  const browserOs = osOf();      // the engine says its own OS (the CLI is installed there); the browser's is the fallback for an older engine
  const heading = "CLIs on " + where;
  const el = h("section", { class: "frw", "aria-label": heading });
  const projects = createDiscoverList({ first: true, onProjects });      // the first run only: looks when first shown
  const setup = createSetupStep({ nav, onChange: () => draw() });      // "Scan my setup" (ui/setupStep.js): a card on the first run, the last row of the short list

  const crosstalk = createCrosstalkPanel({ short: true, nav, onChange: () => draw() });      // offered until setup is done, then only in Settings
  async function load(fresh) {
    if (busy) return;
    busy = true; if (fresh) { note = "Checking…"; draw(); }
    const r = await getJson(URL_ + (fresh ? "?fresh=1" : ""));
    busy = false; failed = !(r && r.ok); if (!failed) cards = cliCards(r, r.os === "win" || r.os === "unix" ? r.os : browserOs);
    note = failed ? "Could not ask the engine which CLIs are installed. Try again in a moment." : fresh ? "Checked just now." : "";
    draw();
  }

  // the login folders already on this computer that no account uses yet (first run only)
  async function loadFound() {
    if (compact() || foundAsked) return;
    foundAsked = true;
    const r = await getJson("/api/v2/logins");
    found = r && r.ok && Array.isArray(r.found) ? r.found : [];
    draw();
  }
  async function adopt(f) {
    if (adding) return;
    adding = f.folder; draw();
    const r = await postJson("/api/v2/logins", adoptBody(f));
    adding = "";
    if (r && r.ok) { found = Array.isArray(r.found) ? r.found : found.filter((x) => x.folder !== f.folder); await loadAccounts().catch(() => {}); note = "Added " + ((r.account && r.account.label) || f.label) + "."; }
    else note = (r && r.error) || "Could not add that folder.";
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
    if (l.state === "ready") return [item(l.title, l.sub, pill("run", "Ready"))];
    if (l.state === "signin") return [item(l.title, l.sub, button("Sign in", { title: "Opens Settings › Accounts", onClick: () => nav("#/settings/accounts") }))];
    const on = open.has(c.kind);
    const b = button("How to install", { onClick: () => { if (on) open.delete(c.kind); else open.add(c.kind); focusKind = c.kind; draw(); } });
    b.setAttribute("aria-expanded", String(on)); b.dataset.cli = c.kind;
    return [item(l.title, l.sub, b), on ? h("div", { class: "fr-hows" }, ...how(c)) : null];
  }

  // set up: the whole list as one line, with Settings › Accounts one tap away
  function summary(line) {
    return h("p", { class: "fr-sum" }, h("span", null, "CLIs: " + line + "."),
      h("a", { class: "linkbtn fr-sum-a", href: "#/settings/accounts", onClick: (e) => { e.preventDefault(); nav("#/settings/accounts"); } }, "Settings"));
  }

  function accounts() {
    const rows = accountList();
    if (!rows.length && !found.length) return null;
    const add = found.map((f) => {
      const b = button((adding === f.folder ? "Adding " : "Add ") + f.label + (f.kind === "codex" ? " (Codex)" : f.kind === "copilot" ? " (Copilot)" : ""), { icon: "plus", size: "sm", disabled: !!adding, title: toolName(f.kind) + " · " + f.folder + (identityText(f) ? " · " + identityText(f) : ""), onClick: () => adopt(f) });
      b.dataset.found = f.folder; return b;
    });
    return h("div", { class: "fracc" },
      h("span", { class: "fracc-h" }, "Accounts"),
      ...rows.map((a) => h("span", { class: "tag", title: (a.kind === "api" ? "A provider added in Settings" : toolName(a.kind)) + (a.who ? " · signed in as " + a.who : "") }, h("i", { class: "fracc-dot", "aria-hidden": "true", style: { background: a.color } }), a.label || a.id, a.who ? h("span", { class: "fracc-who" }, a.who) : null)),
      h("a", { class: "linkbtn", href: "#/settings/accounts", onClick: (e) => { e.preventDefault(); nav("#/settings/accounts"); } }, "Manage"),
      add.length ? h("div", { class: "fracc-found" }, h("span", { class: "fracc-h" }, "Found on this computer"), ...add) : null);
  }

  function draw() {
    clear(el);
    const list = cards || [], short = compact();
    if (!short && !foundAsked) setTimeout(loadFound, 0);      // the first run can begin once the chat list has arrived: ask then
    if (!short) projects.start();
    el.className = short ? "recent fr-short" : "frw";
    // Set up: one line. Known now (the engine and the chat list answered), or remembered from the last visit while they have not (no "Looking for…" flash on every load)
    const done = short && cards && setupDone({ cards: list, accounts: accountList(), sessions: chats() });
    if (done) rememberSetup(cliSummary(list, accountList()));
    else if (cards && !failed && !list.some((c) => { const l = cliLine(c, accountList()); return l && l.state === "ready"; })) rememberSetup("");      // no CLI ready any more
    const known = setupLine(), waiting = !cards || !loaded();
    const line = done ? cliSummary(list, accountList()) : short && known && waiting ? known : "";
    if (line) { el.className = "recent fr-short fr-done"; el.append(...[summary(line), note ? h("p", { class: "fr-p", role: "status" }, note) : null].filter(Boolean)); return; }
    // Element.append writes a null as the text "null": the parts that are not shown are dropped first
    el.append(...[sec(heading),
      !cards && !failed ? h("p", { class: "fr-p" }, "Looking for claude, codex and copilot…") : null,
      cards && !anyFound(list) ? h("p", { class: "fr-p" }, "None of the three CLIs is installed yet. A chat runs one of them, so install at least one, then press Check again.") : null,
      list.length ? (short ? h("div", { class: "card list" }, ...list.flatMap(row).filter(Boolean), ...setup.view(true)) : h("div", { class: "frcards" }, ...list.map(card))) : null,
      short ? null : h("div", { class: "fr-projects" }, sec("Projects on this computer"), projects.el),
      ...(short ? [] : setup.view(false)),
      ...(!short ? crosstalk.view(false) : loaded() ? crosstalk.view(true) : []),
      // whose sign-in it is, said once: the CLI's own, in its own terminal (spec 9: nothing about signing in inside the chat)
      short ? null : h("p", { class: "frnote" }, h("span", { class: "ic", "aria-hidden": "true" }, "i"), h("span", null, ...byxText("Each CLI signs in its own way, in its own terminal: Sign in under Settings › Accounts starts it for you, in the right account's folder. That sign-in belongs to the CLI: Byx never sees, stores or sends it. It only shows the email each account is signed in to."))),
      short ? null : accounts(),
      short && !note && anyFound(list) ? null : h("div", { class: "chipsrow fr-again" }, button("Check again", { onClick: () => load(true), disabled: busy }), note ? h("span", { class: "fr-p", role: "status" }, note) : null)].filter(Boolean));
    if (focusKind) { const b = el.querySelector('[data-cli="' + focusKind + '"]'); focusKind = ""; if (b) b.focus(); }
  }

  // New chat was left and is shown again: a CLI installed or signed in to meanwhile shows without Check again (the engine decides how fresh its answer is)
  function reopen() { load(false); setup.reload(); crosstalk.reload(); loadAccounts().then(() => draw()).catch(() => {}); }

  draw(); load(false); loadFound();
  return { el, cards: () => cards || [], refresh: () => load(true), redraw: draw, reopen };
}
