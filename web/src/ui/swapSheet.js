// "Move this chat to another account" sheet. Real behaviour only: POST /api/v2/term/<id>/swap { to }, progress from the
// v2_term_swap broadcasts (copying, stopping, resuming, done, failed). Only an idle, failed or stopped terminal can move
// (the server answers `busy` otherwise), so a working terminal shows why instead of a button that fails.
//
// Guard mode (mode: "guard"): the usage guard has compacted a terminal whose account is at the stop point and is waiting for the
// answer (phase `choose`). Same list and the same route, with reason "guard" ({ to, reason: "guard" }, to "" = stay); the move keeps this terminal,
// and there is a "Stay" button.
import { h, clear } from "../lib/dom.js";
import { modal, meter } from "../components.js";
import { accountColor } from "../lib/group.js";
import { postJson } from "../lib/socket.js";
import { swapRows, canSwapNow, swapBlockedReason, swapOutcome, swapBody, SWAP_STEPS, SWAP_LABEL, guardRows, guardWindow } from "../lib/termData.js";

/**
 * args(): () => { id, account, status, accounts, usage, suggestion, continueDefault, reauth } read fresh on every redraw.
 * `continueDefault`: is "continue my last message" ticked when the sheet opens (a turn cut off by a limit: yes). `reauth`: { ids: [signed-out accounts], block(id) -> element }
 * (the Re-auth control of ui/reauth.js, for the accounts the usage service says are signed out).
 * (guard mode: { id, account, accounts: ["spare", ...], usage: [{ name, percent, ok, loggedIn }], guard: { percent, kind, compacted, error } | null
 * once the guard is no longer asking, which closes the sheet unless its own move is under way).
 * Returns { close, refresh }.
 */
export function openSwapSheet({ bus, args, onDone, onClose, mode = "user" }) {
  const guard = mode === "guard";
  let pick = "", moving = false, step = "", error = "", picked = false, lastGuard = null, carry = null;     // carry: "continue my last message" (null until the sheet has drawn once, so the default can come from the terminal's state)
  const body = h("div", { class: "swap" }), foot = h("div", { class: "swap-foot" });
  const off = bus.on("v2_term_swap", (m) => {
    const a = args(); if (!m || m.id !== a.id) return;
    step = m.step; if (m.step === "failed") { error = m.error || "the move failed"; if (!guard) moving = false; }   // guard mode: the reply to the POST ends the move (its card is still being reset by the server)
    draw();
  });
  // Close is idempotent: the "done" timer, Escape, the X, the scrim, a route change and the guard answered elsewhere can all ask for it, and
  // onClose (which the caller uses to forget this sheet) must run once, or a late second call would clear a newer sheet.
  let closed = false, doneTimer = 0; const opener = typeof document !== "undefined" ? document.activeElement : null;
  const box = modal({ title: guard ? "Pick an account to carry on" : "Move this chat to another account", body, foot, onClose: () => {
    if (closed) return; closed = true; clearTimeout(doneTimer); off();
    if (opener && opener !== document.body && opener.isConnected && typeof opener.focus === "function") { try { opener.focus(); } catch { /* the opener is gone */ } }   // keyboard users land back where they were
    if (onClose) onClose();
  } });
  box.box.classList.add("modal--swap");
  const close = () => { if (!closed) box.close(); };
  // Focus belongs inside the sheet while it is open: on open, and after a redraw that replaced the focused button.
  const focusIn = () => {
    if (closed || box.box.contains(document.activeElement)) return;
    const el = box.box.querySelector('.swrow.on') || box.box.querySelector(".btn--primary:not([disabled])") || box.box.querySelector(".iconbtn, .btn");
    if (el) el.focus();
  };

  async function go() {
    const a = args(); if (!pick || moving) return;
    moving = true; error = ""; step = "copying"; draw();
    const out = swapOutcome(await postJson("/api/v2/term/" + encodeURIComponent(a.id) + "/swap", guard ? { to: pick, reason: "guard" } : swapBody({ to: pick, carryOn: !!carry })), a.id);
    moving = false;
    if (closed) { if (out.ok) onDone(out); return; }        // the sheet went away while the request ran: the move still happened, so still report it; no redraw, no second close
    if (!out.ok) { error = out.error; step = ""; draw(); return; }
    step = "done"; draw();
    onDone(out);
    doneTimer = setTimeout(close, 700);
  }
  async function stay() {                                   // guard mode only: keep this account, the card goes away until the limit window changes
    const a = args(); if (moving) return;
    moving = true; error = ""; draw();
    const out = swapOutcome(await postJson("/api/v2/term/" + encodeURIComponent(a.id) + "/swap", { to: "", reason: "guard" }), a.id);
    moving = false;
    if (closed) { if (out.ok) onDone(out); return; }
    if (!out.ok) { error = out.error; draw(); return; }
    onDone(out); close();
  }

  function stepsEl() {                                     // copying, stopping, resuming, done: from the v2_term_swap broadcasts
    const idx = SWAP_STEPS.indexOf(step);
    return h("div", { class: "swap-steps", role: "status" }, ...SWAP_STEPS.map((s, i) => h("div", { class: "sstep" + (i < idx || step === "done" ? " done" : i === idx ? " now" : "") }, h("span", { class: "ck" }, i < idx || step === "done" ? "✓" : i === idx ? "…" : "·"), SWAP_LABEL[s])));
  }
  function drawGuard() {
    const a = args();
    if (a.guard) lastGuard = a.guard;
    else if (!moving && step !== "done" && !error) { close(); return; }   // the question was answered somewhere else (the banner, another device): nothing left to ask
    const g = lastGuard || {}, { rows, pick: dflt } = guardRows({ accounts: a.accounts, usage: a.usage, current: a.account });
    if (!picked || !rows.some((r) => r.id === pick && !r.disabled)) { pick = dflt; }
    clear(body); clear(foot);
    body.append(h("p", { class: "swap-p" }, (a.account || "This account") + " is at " + g.percent + "% of its " + guardWindow(g.kind) + " limit. " + (g.compacted ? "The conversation is compacted. " : "") + "Pick the account that should carry on, or stay where you are."));
    if (!rows.length) body.append(h("div", { class: "empty-note" }, "The server did not list any accounts to move to."));
    const list = h("div", { class: "swap-list", role: "radiogroup", "aria-label": "Account to carry on with" });
    for (const r of rows) {
      const on = r.id === pick && !r.disabled;
      list.append(h("button", { type: "button", class: "swrow" + (on ? " on" : "") + (r.disabled ? " dis" : ""), role: "radio", "aria-checked": String(on), disabled: r.disabled || moving,
        onClick: () => { pick = r.id; picked = true; draw(); } },
        h("span", { class: "swradio" }), h("span", { class: "dot", style: { background: accountColor(r.id) } }),
        h("span", { class: "swmain" }, h("b", null, r.id), h("small", null, r.sub)),
        r.pct != null ? [meter(r.pct, { small: true }), h("span", { class: "mono swpct" }, r.pct + "%")] : h("span", { class: "mono swpct" }, ""),
        h("span", { class: "swtag" + (r.tag === "Most free" ? " good" : "") }, r.tag)));
    }
    body.append(list);
    body.append(h("div", { class: "swap-how" }, h("span", { class: "sec-title" }, "How it moves"),
      h("div", { class: "swap-card" }, h("b", null, "Continue in this terminal"), h("span", null, "The conversation is copied to the account you pick and this terminal restarts there, in the same folder. Claude is told to check what is already done and carry on."),
        h("span", { class: "swap-fine" }, "If the history cannot be copied, a new terminal starts on that account with a short hand-off note and this one stays as it is."))));
    if (g.error || error) body.append(h("div", { class: "swap-err", role: "alert" }, error || g.error));
    if (moving || step) body.append(stepsEl());
    foot.append(h("button", { class: "btn", type: "button", disabled: moving, onClick: close }, "Decide later"),
      h("button", { class: "btn", type: "button", disabled: moving, onClick: stay }, "Stay on " + (a.account || "this account")),
      h("button", { class: "btn btn--primary", type: "button", disabled: !pick || moving || step === "done", onClick: go }, moving ? "Moving…" : pick ? "Move to " + pick : "Move"));
  }

  function draw() { if (guard) drawGuard(); else drawUser(); focusIn(); }
  function drawUser() {
    const a = args(), { rows, pick: dflt } = swapRows({ accounts: a.accounts, usage: a.usage, current: a.account, suggestion: a.suggestion });
    if (!picked || !rows.some((r) => r.id === pick && !r.disabled)) { pick = dflt; }
    const blocked = moving || canSwapNow(a.status) ? "" : swapBlockedReason(a.status);
    clear(body); clear(foot);
    body.append(h("p", { class: "swap-p" }, "Same chat, same history. Your next message is answered by the account you pick."));
    if (!rows.length) body.append(h("div", { class: "empty-note" }, "The server did not list any accounts to move to."));
    const list = h("div", { class: "swap-list", role: "radiogroup", "aria-label": "Account to move to" });
    for (const r of rows) {
      const on = r.id === pick && !r.disabled;
      list.append(h("button", { type: "button", class: "swrow" + (on ? " on" : "") + (r.disabled ? " dis" : ""), role: "radio", "aria-checked": String(on), disabled: r.disabled || moving,
        onClick: () => { pick = r.id; picked = true; draw(); } },
        h("span", { class: "swradio" }), h("span", { class: "dot", style: { background: accountColor(r.id) } }),
        h("span", { class: "swmain" }, h("b", null, r.id), h("small", null, r.sub)),
        r.pct != null ? [meter(r.pct, { small: true }), h("span", { class: "mono swpct" }, r.pct + "%")] : h("span", { class: "mono swpct" }, ""),
        h("span", { class: "swtag" + (r.tag === "Most free" ? " good" : "") }, r.tag)));
    }
    body.append(list);
    body.append(h("div", { class: "swap-how" }, h("span", { class: "sec-title" }, "How it moves"),
      h("div", { class: "swap-card" }, h("b", null, "Continue this chat"), h("span", null, "The session file is copied to the new account, so the full history carries over and nothing is summarised."),
        h("span", { class: "swap-fine" }, "If the history cannot be copied, a new terminal starts on the new account with a short hand-off note (your last request and Claude's last reply) instead, and this one stays as it is."))));
    body.append(h("div", { class: "swap-checks" },
      h("div", null, h("span", { class: "ck" }, "✓"), "The terminal, its folder and what is attached to it stay the same"),
      h("div", null, h("span", { class: "ck" }, "✓"), "It restarts on the new account, which takes a few seconds"),
      h("div", null, h("span", { class: "ck dim" }, "…"), "If starting on the new account fails, the terminal goes back to " + (a.account || "its old account"))));
    // "Continue my last message": the new account is told to carry on with the last request (a turn a limit cut off carries on at once). Off for a plain move.
    if (carry === null) carry = !!a.continueDefault;
    body.append(h("label", { class: "swap-carry" },
      h("input", { type: "checkbox", name: "carry-on", checked: carry, disabled: moving || step === "done", onChange: (ev) => { carry = ev.target.checked; } }),
      h("span", null, h("b", null, "Continue my last message"), h("small", null, "The new account is asked to pick up where the last turn stopped, instead of waiting for your next message."))));
    const out = a.reauth && a.reauth.ids && a.reauth.ids.length ? a.reauth.ids : [];       // signed-out accounts: sign them in again here, then pick them
    if (out.length) body.append(h("div", { class: "swap-reauth" }, h("span", { class: "sec-title" }, "Signed out"), ...out.map((id) => h("div", { class: "swap-ra" }, h("b", null, id), a.reauth.block(id)))));
    if (blocked) body.append(h("div", { class: "swap-warn" }, h("span", { class: "dot dot--needs" }), blocked));
    if (moving || step) body.append(stepsEl());
    if (error) body.append(h("div", { class: "swap-err", role: "alert" }, error));
    foot.append(h("button", { class: "btn", type: "button", disabled: moving, onClick: close }, "Cancel"),
      h("button", { class: "btn btn--primary", type: "button", disabled: !!blocked || !pick || moving || step === "done", onClick: go }, moving ? "Moving…" : pick ? "Move to " + pick : "Move"));
  }
  // A redraw while someone types the sign-in code would throw the cursor away: leave the sheet as it is until the field loses focus.
  const typing = () => { const a = document.activeElement; return !!a && a.tagName === "INPUT" && a.type === "text" && box.box.contains(a); };
  draw();
  return { close, refresh() { if (!typing()) draw(); } };
}
