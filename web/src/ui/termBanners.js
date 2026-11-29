// The banners over a terminal chat (ui/termView.js), one kind per reason (spec 5.6 item 11, lib/termData.js termBanners has the reasons and today's words):
// why the last turn failed (a usage limit or a lost login offers "Sign in again"), that its account is not signed in, the memory watchdog's warning while it
// runs, a restart notice for a tmux chat an older Byx started, and that it is stopped (or closed by Byx when idle or for memory) with Resume.
// A sign-in terminal (source "login", Settings › Accounts › Sign in) has its own: while it runs, which profile to sign in as; once it ends, which login the folder now holds
// (GET /api/v2/logins), with a clear warning and Sign in again when it is the same login another profile already has.
import { byxText } from "../lib/brand.js";
import { h, clear } from "../lib/dom.js";
import { accountKind, accountLabel } from "../lib/accounts.js";
import { termBanners } from "../lib/termData.js";
import { memWarnText } from "../lib/fleet.js";
import { signInMessage, signInHash, signInBanner, signInResult } from "../lib/loginsData.js";
import { getJson } from "../lib/socket.js";
import { banner } from "../components.js";

/** v: the chat view's shared state and actions (viewContext in termView.js). banners: the box under the header. */
export function createTermBanners(v, { banners }) {
  let signing = false, last = null;
  // the sign-in terminal's result: the account's row in /api/v2/logins, read once each time the terminal ends (key: id, account and when it ended)
  const result = { key: "", row: null, failed: false };
  async function checkLogin(s) {
    const key = s.id + "|" + s.account + "|" + (s.lastActiveAt || "") + "|" + (s.exitCode == null ? "" : s.exitCode) + "|" + (s.createdAt || "");
    if (result.key === key) return;
    result.key = key; result.row = null; result.failed = false;
    const r = await getJson("/api/v2/logins");
    if (result.key !== key) return;
    const row = r && r.ok && Array.isArray(r.accounts) ? r.accounts.find((a) => a && a.id === s.account) : null;
    result.row = row || null; result.failed = !row;
    if (last) draw(last, true);
  }
  // "Sign in again": the same as Settings › Accounts › Sign in: a sign-in terminal for this account (the CLI's own sign-in command in its folder), opened at its Terminal tab.
  async function signIn(acct) {
    if (signing || !acct || !v.ws) return;
    signing = true;
    const r = await v.ws.call(signInMessage({ id: acct, kind: accountKind(acct), label: accountLabel(acct), rid: "" }), 20000);
    signing = false;
    const id = r && r.type === "v2_term_created" && r.terminal ? r.terminal.id : "";
    if (id) v.nav(signInHash(id)); else v.flash("err", (r && r.error) || "Could not open the sign-in chat.");
  }
  function loginBanners(s) {
    const acct = s.account || "", label = accountLabel(acct), kind = accountKind(acct);
    const onTerm = typeof v.tab === "function" && v.tab() === "term";
    if (s.live) { const b = signInBanner(label, kind); return [{ key: "signin", kind: "need", title: b.title, text: b.text, action: onTerm ? "" : "terminal" }]; }
    checkLogin(s);
    return [signInResult(result.row, label, { failed: result.failed })];
  }
  function draw(s, force = false) {
    last = s;
    const acct = s.account || "";
    const mem = memWarnText(s), login = s.source === "login";
    if (!v.changed("banners", [s.status, s.failure, acct, !!s.needsLogin, s.live, mem, s.closedIdle ? s.closedIdle.why : "", !!s.browserRestart, s.needs ? s.needs.kind : "", login, login ? result.key + (result.row ? JSON.stringify(result.row) : "") + result.failed + (typeof v.tab === "function" ? v.tab() : "") : ""]) && !force) return;
    clear(banners);
    for (const b of login ? loginBanners(s) : termBanners(s, { who: v.who(s), mem, kind: accountKind(acct), byxText })) {
      const act = b.action === "resume" ? h("button", { class: "btn btn--primary", type: "button", onClick: () => v.call({ type: "v2_term_resume", id: v.id() }, "Resuming…") }, "Resume")
        : b.action === "terminal" ? h("button", { class: "btn btn--primary", type: "button", onClick: () => v.setTab("term") }, "Open Terminal")
        : b.action === "signin" && acct ? h("button", { class: "btn" + (b.kind === "e" ? " btn--primary" : ""), type: "button", title: "Opens a terminal that runs this account's own sign-in, in its own folder", onClick: () => signIn(acct) }, "Sign in again")
        : null;
      const el = banner(b.kind, b.title, typeof b.text === "string" ? (b.text ? byxText(b.text) : "") : b.text, act);
      el.classList.add("tbanner", "tbanner--" + b.key);
      banners.append(el);
    }
    banners.hidden = !banners.childElementCount;
  }
  return { draw };
}
