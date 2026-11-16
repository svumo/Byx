// Re-auth: pi-web starts the sign-in in the background (the same login terminal as `claude` > /login), shows the link, and you paste the code back.
// One implementation for Fleet > Accounts and the terminal chat (account chip, banner, Move sheet). The server drives the login terminal
// (terminals.js startLogin / loginCode); the page only polls its state. Credential files are never touched here.
// entries: account -> { tid, code, err, busy, startedAt, doneAt, ended }
import { h } from "../lib/dom.js";
import { button } from "../components.js";
import { refreshUsage } from "../lib/usageRefresh.js";
import { startLogin, sendLoginCode } from "../lib/data.js";

/** getState(): the app state (st.terms.terminals carries the login terminals); refreshTerms(): re-read GET /api/terminals; render(): redraw whatever shows a block. */
export function createReauth({ getState, refreshTerms, render }) {
  const reauth = new Map(); let timer = 0, ver = 0;
  const redraw = () => { ver++; render(); };
  const loginOf = (st, e) => ((st.terms && st.terms.terminals) || []).find((t) => t.id === e.tid) || null;
  // An entry is active while its sign-in is in progress. One that ended (finished, failed or lost its terminal) is only kept on screen for a moment, so the
  // poll below stops as soon as nothing is active and the Map never holds a dead entry for good.
  const active = (e) => !e.doneAt && !e.ended;
  function end(acct, e, err, keepMs) {
    if (err) e.err = err; e.ended = true;
    setTimeout(() => { if (reauth.get(acct) === e) { reauth.delete(acct); redraw(); } }, keepMs || 15000);
  }
  function tick() {
    const st = getState();
    for (const [acct, e] of [...reauth]) {
      if (!e.tid || !active(e)) continue;
      const t = loginOf(st, e), L = t && t.login;
      if (L && L.phase === "done") { e.doneAt = Date.now(); refreshUsage({ force: true, account: acct }); end(acct, e, "", 4000); }     // the account's login just changed: skip the 15 s limit once
      else if (L && L.phase === "failed") end(acct, e, "");
      else if (!t && Date.now() - e.startedAt > 8000) { e.tid = null; end(acct, e, "The sign-in terminal went away. Try again."); }
    }
    if (![...reauth.values()].some(active)) { clearInterval(timer); timer = 0; redraw(); return; }
    refreshTerms();
  }
  const ensurePoll = () => { if (!timer) timer = setInterval(tick, 1500); };
  async function begin(acct) {
    const e = { tid: null, code: "", err: "", busy: true, startedAt: Date.now(), doneAt: 0 }; reauth.set(acct, e); redraw();
    const r = await startLogin(acct);
    e.busy = false;
    if (!r || !r.ok || !r.terminal) { end(acct, e, (r && r.error) || "Could not start the sign-in."); redraw(); return; }
    e.tid = r.terminal.id; e.startedAt = Date.now(); ensurePoll(); refreshTerms(); redraw();
  }
  async function submitCode(acct) {
    const e = reauth.get(acct); if (!e || !e.tid || e.busy) return;
    e.busy = true; e.err = ""; redraw();
    const r = await sendLoginCode(e.tid, e.code.trim());
    e.busy = false; if (!r || !r.ok) e.err = (r && r.error) || "The code was not accepted."; else e.code = "";
    redraw(); refreshTerms();
  }
  /** The Re-auth control for one account: the button, then the link and the code field, then the result. */
  function block(st, acct) {
    const e = reauth.get(acct);
    if (!e) return h("div", { class: "acc-ra" }, button("Re-auth", { variant: "primary", title: "Sign this account in again from here", onClick: () => begin(acct) }));
    const t = loginOf(st, e), L = t && t.login, phase = L ? L.phase : "";
    const err = e.err || (L && L.error) || "";
    if (e.doneAt || phase === "done") return h("div", { class: "acc-ra" }, h("b", { class: "st st--running" }, "Connected" + (L && L.email ? " as " + L.email : "")), h("small", null, "Checking usage again."));
    if (!e.tid && !e.busy || phase === "failed") return h("div", { class: "acc-ra" }, err ? h("div", { class: "fd-note fd-note--err" }, h("span", null, String(err).slice(0, 240))) : null, button("Try again", { variant: "primary", onClick: () => begin(acct) }));
    if (phase === "code" && L.url) {
      const input = h("input", { class: "field acc-code", type: "text", name: "code", autocomplete: "off", autocapitalize: "off", spellcheck: "false", placeholder: "Paste the code from the sign-in page", value: e.code, "aria-label": "Sign-in code for " + acct, onInput: (ev) => { e.code = ev.target.value; }, onKeydown: (ev) => { if (ev.key === "Enter") submitCode(acct); } });
      return h("div", { class: "acc-ra" },
        h("p", { class: "fd-p" }, "1. Open the sign-in page and approve. 2. Copy the code it shows. 3. Paste it here."),
        h("a", { class: "btn btn--primary", href: L.url, target: "_blank", rel: "noopener noreferrer" }, "Open sign-in page"),
        input, button(e.busy ? "Checking…" : "Submit code", { disabled: e.busy, onClick: () => submitCode(acct) }),
        err ? h("div", { class: "fd-note fd-note--err" }, h("span", null, String(err).slice(0, 240))) : null);
    }
    return h("div", { class: "acc-ra" }, h("small", { role: "status" }, phase === "verifying" ? "Checking the code…" : "Starting the sign-in…"), err ? h("div", { class: "fd-note fd-note--err" }, h("span", null, String(err).slice(0, 240))) : null);
  }
  // What the block for `acct` depends on besides this module's own state (the login terminal's phase, link and error): a redraw is needed when it changes.
  const sig = (st, acct) => { const e = reauth.get(acct), t = e && loginOf(st, e), L = t && t.login; return e ? [e.tid, e.busy, e.err, e.doneAt, L && L.phase, L && L.url, L && L.error, L && L.email] : null; };
  return { block, begin, sig, version: () => ver, busy: () => [...reauth.values()].some(active), has: (acct) => reauth.has(acct) };
}

// The one Re-auth instance of the page, shared by Fleet and the terminal chat: a sign-in started in one view shows in the other, and a second one cannot be
// started for the same account (one login terminal per account). Each view subscribes its own redraw; the first caller's getState / refreshTerms are used.
let shared = null; const subs = new Set();
export function sharedReauth({ getState, refreshTerms, render }) {
  if (!shared) shared = createReauth({ getState, refreshTerms, render: () => subs.forEach((fn) => { try { fn(); } catch { /* one view's redraw never stops another's */ } }) });
  if (typeof render === "function") subs.add(render);
  return shared;
}
export const _resetSharedReauth = () => { shared = null; subs.clear(); };       // tests
