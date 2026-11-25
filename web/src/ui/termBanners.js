// The banners over a terminal chat (ui/termView.js): why it failed, that its account is not signed in, and that it is stopped
// (or closed by Byx when idle) with Resume.
import { byxText } from "../lib/brand.js";
import { h, clear } from "../lib/dom.js";
import { accountKind } from "../lib/accounts.js";
import { failureView } from "../lib/termData.js";

/** v: the chat view's shared state and actions (viewContext in termView.js). banners: the box under the header. */
export function createTermBanners(v, { banners }) {
  function draw(s) {
    const acct = s.account || "";
    if (!v.changed("banners", [s.status, s.failure, acct, !!s.needsLogin, s.live])) return;
    clear(banners);
    const f = failureView(s.failure);
    if (f) {
      banners.append(h("div", { class: "tbanner tbanner--err", role: "alert" }, h("span", { class: "dot dot--failed" }),
        h("span", { class: "tb-t" }, h("b", null, f.title + ". "), h("span", null, f.message || ""))));
    }
    if (s.needsLogin && s.live && !(s.status === "needs_you" && s.needs && s.needs.kind === "startup")) {      // (the startup card says the same when the sign-in screen is what stopped the chat)      // the tool is showing its own sign-in screen: Byx cannot sign in for you and never touches the login
      const k = accountKind(acct), how = k === "codex" ? "choose how to sign in" : k === "copilot" ? "type /login" : "sign in (or type /login)";
      banners.append(h("div", { class: "tbanner", role: "status" }, h("span", { class: "dot dot--needs" }), h("span", { class: "tb-t" }, h("b", null, "This account is not signed in. "), h("span", null, "Open the Terminal tab and " + how + ". The login stays in this account's own folder.")),
        h("button", { class: "btn btn--primary", type: "button", onClick: () => v.setTab("term") }, "Open Terminal")));
    }
    if (s.status === "stopped") {
      banners.append(h("div", { class: "tbanner" }, h("span", { class: "dot dot--stopped" }), h("span", { class: "tb-t" }, h("b", null, s.closedIdle ? "Closed (idle), resume to continue. " : "This terminal has no running process. "), h("span", null, ...byxText((s.closedIdle ? (s.closedIdle.why === "recycled" ? "Byx closed it to make room for a new chat. " : "Byx closed it after it sat idle. ") : "") + "The history below is read from its session file. Resume starts " + v.who(s) + " again" + (acct ? " on " + acct : "") + "."))),
        h("button", { class: "btn btn--primary", type: "button", onClick: () => v.call({ type: "v2_term_resume", id: v.id() }, "Resuming…") }, "Resume")));
    }
    banners.hidden = !banners.childElementCount;
  }
  return { draw };
}
