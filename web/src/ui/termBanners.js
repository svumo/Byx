// The banners over a terminal chat (ui/termView.js), one kind per reason (spec 5.6 item 11, lib/termData.js termBanners has the reasons and today's words):
// why the last turn failed (a usage limit or a lost login offers "Sign in again"), that its account is not signed in, the memory watchdog's warning while it
// runs, a restart notice for a tmux chat an older Byx started, and that it is stopped (or closed by Byx when idle or for memory) with Resume.
// A sign-in terminal (source "login", Settings › Accounts › Sign in) has its own: while it runs, which profile to sign in as; once it ends, which login the folder now holds
// (GET /api/v2/logins), with a clear warning and Sign in again when it is the same login another profile already has or the sign-in did not finish. A clean login turns the
// same chat into a normal chat on that account (the engine does it, src/terminals/index.ts loginDone): it then shows "You're set up" with Hide (kept per chat in this browser).
import { byxText } from "../lib/brand.js";
import { h, clear } from "../lib/dom.js";
import { accountKind, accountLabel } from "../lib/accounts.js";
import { termBanners } from "../lib/termData.js";
import { memWarnText } from "../lib/fleet.js";
import { signInMessage, signInHash, signInAgain, liveSignIn, followsAccounts, signInBanner, signInResult, signInReady, signInReadyIdle, readyHidden, hideReady } from "../lib/loginsData.js";
import { getJson } from "../lib/socket.js";
import { banner } from "../components.js";

/** v: what it uses of the chat view's state and actions (made in termView.js): id, key, who, tab, setTab, getState, session, nav, changed, call, flash. banners: the box under the header. */
export function createTermBanners(v, { banners }) {
  let signing = false, last = null;
  const hiddenNow = new Set();      // Hide pressed on this page (also kept in localStorage, which may be off)
  // the sign-in terminal's result: the account's row in /api/v2/logins, read once each time the terminal ends (key: id, account and when it ended)
  // A list that cannot be read, or has no row for the account, is not known: read again (3 tries, 2 s apart), then Check again. Never a reason to ask for a sign-in.
  const result = { key: "", row: null, failed: false, tries: 0, retrying: false };
  const RETRIES = 3, RETRY_MS = 2000;
  // keep: the accounts changed (v2_accounts_changed, seen as state.accountsAt): read again behind the banner that is shown, which changes only if the answer does
  async function checkLogin(s, again = false, keep = false) {
    const key = s.id + "|" + s.account + "|" + (s.lastActiveAt || "") + "|" + (s.exitCode == null ? "" : s.exitCode) + "|" + (s.createdAt || "") + "|" + (s.signedInAt || "");
    if (result.key === key && !again) return;
    const same = result.key === key; if (!same) result.tries = 0;
    result.key = key; result.retrying = false; if (!keep || !same) { result.row = null; result.failed = false; }
    let r = null; try { r = await getJson("/api/v2/logins"); } catch { r = null; }
    if (result.key !== key) return;
    const row = r && r.ok && Array.isArray(r.accounts) ? r.accounts.find((a) => a && a.id === s.account) : null;
    result.row = row || null; result.failed = !row;
    if (!row && result.tries < RETRIES) { result.tries++; result.retrying = true; setTimeout(() => { if (result.key === key && last) checkLogin(last, true); }, RETRY_MS); }
    if (last) draw(last, true);
  }
  function recheck() { result.tries = 0; if (last) checkLogin(last, true); }
  // Start chat: Resume, which turns a sign-in chat on a good login into a chat on that account and starts it (src/terminals/index.ts convertLogin), or starts a converted one.
  // Only on a press: the engine starts the chat itself when a sign-in ends well, and an old sign-in row that is opened later must not start a CLI nobody asked for.
  function start(id) { v.call({ type: "v2_term_resume", id }, "Starting the chat…"); }
  // "Sign in again": the same as Settings › Accounts › Sign in: a sign-in terminal for this account (the CLI's own sign-in command in its folder), opened at its Terminal tab.
  // again: the chat the button is on, when it is an ended sign-in chat with no usable login: its own sign-in runs again (Resume), so no second sign-in chat is made.
  async function signIn(acct, again = null) {
    const open = liveSignIn(v.session ? v.session.terms() : [], acct);      // one sign-in per account: the one that still runs is opened
    if (open && open !== v.id()) { v.nav(signInHash(open)); return; }
    const re = signInAgain(again);
    if (re) { v.call(re, "Starting the sign-in…"); if (typeof v.setTab === "function") v.setTab("term"); return; }
    if (signing || !acct || !v.session) return;
    signing = true;
    const r = await v.session.call(signInMessage({ id: acct, kind: accountKind(acct), label: accountLabel(acct), rid: "" }), 20000);
    signing = false;
    const id = r && r.type === "v2_term_created" && r.terminal ? r.terminal.id : "";
    if (id) v.nav(signInHash(id)); else v.flash("err", (r && r.error) || "Could not open the sign-in chat.");
  }
  function loginBanners(s) {
    const acct = s.account || "", label = accountLabel(acct), kind = accountKind(acct);
    const onTerm = typeof v.tab === "function" && v.tab() === "term";
    if (s.live) { const b = signInBanner(label, kind); return [{ key: "signin", kind: "need", title: b.title, text: b.text, action: onTerm ? "" : "terminal" }]; }
    checkLogin(s);
    const b = signInResult(result.row, label, { failed: result.failed, retrying: result.retrying });
    return [b];
  }
  // the "You're set up" banner over a chat that began as a sign-in, until Hide; the email comes from GET /api/v2/logins (read once)
  function readyBanner(s) {
    if (!s.signedInAt || s.source === "login" || hiddenNow.has(v.key()) || readyHidden(v.key())) return null;
    checkLogin(s);
    const who = result.row ? result.row.who : "", label = accountLabel(s.account || "");
    return !s.live && s.status !== "starting" ? signInReadyIdle(label, who) : signInReady(label, who);      // not running (converted at engine start, or its start failed): Start chat
  }
  function hide(id) { hiddenNow.add(id); hideReady(id); if (last) draw(last, true); }
  let accountsAt = 0;
  function draw(s, force = false) {
    last = s;
    // an account signed in or the table changed, here or on another page: a banner that says which login this chat's account holds is checked again
    const at = (typeof v.getState === "function" && v.getState().accountsAt) || 0;
    if (at !== accountsAt) { accountsAt = at; if (result.key && followsAccounts(s)) { result.tries = 0; checkLogin(s, true, true); } }
    const acct = s.account || "";
    const mem = memWarnText(s), login = s.source === "login", ready = readyBanner(s);
    if (!v.changed("banners", [s.status, s.failure, acct, !!s.needsLogin, s.live, mem, s.closedIdle ? s.closedIdle.why : "", !!s.browserRestart, (s.credentialNotes || []).join("|"), s.resumeNote || "", JSON.stringify(s.firstNote || ""), s.needs ? s.needs.kind : "", login, ready ? ready.title : "", login ? result.key + (result.row ? JSON.stringify(result.row) : "") + result.failed + result.retrying + (typeof v.tab === "function" ? v.tab() : "") : ""]) && !force) return;
    clear(banners);
    const rest = login ? [] : termBanners(s, { who: v.who(s), mem, kind: accountKind(acct), byxText }).filter((b) => !(ready && ready.action === "start-hide" && b.action === "resume"));      // Start chat says it
    for (const b of login ? loginBanners(s) : [...(ready ? [ready] : []), ...rest]) {
      const act = b.action === "resume" ? h("button", { class: "btn btn--primary", type: "button", onClick: () => v.call({ type: "v2_term_resume", id: v.id() }, "Resuming…") }, "Resume")
        : b.action === "terminal" ? h("button", { class: "btn btn--primary", type: "button", onClick: () => v.setTab("term") }, "Open Terminal")
        : b.action === "signin" && acct ? h("button", { class: "btn" + (b.kind === "e" ? " btn--primary" : ""), type: "button", title: "Opens a terminal that runs this account's own sign-in, in its own folder", onClick: () => signIn(acct, s) }, "Sign in again")
        : b.action === "start" || b.action === "start-hide" ? [h("button", { class: "btn btn--primary", type: "button", onClick: () => start(s.id) }, "Start chat"),
          b.action === "start-hide" ? h("button", { class: "btn", type: "button", onClick: () => hide(v.key()) }, "Hide") : h("button", { class: "linkbtn", type: "button", title: "Opens a terminal that runs this account's own sign-in again, in its own folder", onClick: () => signIn(acct) }, "Wrong account? Sign in again")]
        : b.action === "recheck" ? h("button", { class: "btn", type: "button", onClick: recheck }, "Check again")
        : b.action === "hide" ? [h("button", { class: "linkbtn", type: "button", title: "Opens a terminal that runs this account's own sign-in again, in its own folder", onClick: () => signIn(acct) }, "Wrong account? Sign in again"),
          h("button", { class: "btn", type: "button", onClick: () => hide(v.key()) }, "Hide")]
        : null;
      const el = banner(b.kind, b.title, typeof b.text === "string" ? (b.text ? byxText(b.text) : "") : b.text, act);
      el.classList.add("tbanner", "tbanner--" + b.key);
      banners.append(el);
    }
    banners.hidden = !banners.childElementCount;
  }
  return { draw };
}
