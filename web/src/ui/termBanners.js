// The banners over a terminal chat (ui/termView.js), one kind per reason (spec 5.6 item 11, lib/termData.js termBanners has the reasons and today's words):
// why the last turn failed (a usage limit or a lost login offers "Sign in again"), that its account is not signed in, the memory watchdog's warning while it
// runs, a restart notice for a tmux chat an older Byx started, and that it is stopped (or closed by Byx when idle or for memory) with Resume.
import { byxText } from "../lib/brand.js";
import { h, clear } from "../lib/dom.js";
import { accountKind, accountLabel } from "../lib/accounts.js";
import { termBanners } from "../lib/termData.js";
import { memWarnText } from "../lib/fleet.js";
import { signInMessage, signInHash } from "../lib/loginsData.js";
import { banner } from "../components.js";

/** v: the chat view's shared state and actions (viewContext in termView.js). banners: the box under the header. */
export function createTermBanners(v, { banners }) {
  let signing = false;
  // "Sign in again": today's path (Settings › Accounts): a chat on this account in the home folder, opened at its Terminal tab, where the CLI's own /login runs.
  async function signIn(acct) {
    if (signing || !acct || !v.ws) return;
    signing = true;
    const r = await v.ws.call(signInMessage({ id: acct, kind: accountKind(acct), label: accountLabel(acct), rid: "" }), 20000);
    signing = false;
    const id = r && r.type === "v2_term_created" && r.terminal ? r.terminal.id : "";
    if (id) v.nav(signInHash(id)); else v.flash("err", (r && r.error) || "Could not open the sign-in chat.");
  }
  function draw(s) {
    const acct = s.account || "";
    const mem = memWarnText(s);
    if (!v.changed("banners", [s.status, s.failure, acct, !!s.needsLogin, s.live, mem, s.closedIdle ? s.closedIdle.why : "", !!s.browserRestart, s.needs ? s.needs.kind : ""])) return;
    clear(banners);
    for (const b of termBanners(s, { who: v.who(s), mem, kind: accountKind(acct), byxText })) {
      const act = b.action === "resume" ? h("button", { class: "btn btn--primary", type: "button", onClick: () => v.call({ type: "v2_term_resume", id: v.id() }, "Resuming…") }, "Resume")
        : b.action === "terminal" ? h("button", { class: "btn btn--primary", type: "button", onClick: () => v.setTab("term") }, "Open Terminal")
        : b.action === "signin" && acct ? h("button", { class: "btn", type: "button", title: "Opens a chat on this account at its Terminal tab, where you sign in", onClick: () => signIn(acct) }, "Sign in again")
        : null;
      const el = banner(b.kind, b.title, typeof b.text === "string" ? (b.text ? byxText(b.text) : "") : b.text, act);
      el.classList.add("tbanner", "tbanner--" + b.key);
      banners.append(el);
    }
    banners.hidden = !banners.childElementCount;
  }
  return { draw };
}
