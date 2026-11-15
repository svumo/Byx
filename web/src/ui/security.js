// Security: what needs your approval, what was decided today, the audit log, the unlock state and the panic switch.
// Real sources only: GET /api/v2/security (unlock, audit, handled, checklist), GET /api/v2/needs-you (approvals), POST /api/v2/security/lock and /panic.
// Text from the server (task titles, logins) goes in as text nodes only.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { getJson, postJson } from "../lib/socket.js";
import { loadNeeds, longAgo } from "../lib/tasksData.js";
import { needCard } from "./needsYou.js";

import { clock, unlockText, aboutText, isApproval, confirmOk, CONFIRM_WORDS, RES_COLOR, RES_TEXT } from "../lib/securityData.js";

export function createSecurity({ getState }) {
  let data = null, needs = null, err = "", loading = false, timer = 0, asking = false, showList = false, done = null, busy = false, typed = "";
  const body = h("div", { class: "sc-body" });
  const pill = h("span", { class: "sc-pill" });
  const lockBtn = h("button", { class: "btn qc-btnsm", type: "button", onClick: () => lockNow() }, "Lock now");
  const head = h("header", { class: "page-head" },
    h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20)),
    h("div", { class: "page-title" }, h("b", null, "Security"), h("span", null, "What needs your approval, and what has happened")),
    h("span", { class: "grow" }), pill, lockBtn);
  const el = h("section", { class: "page security", "aria-label": "Security" }, head, h("div", { class: "page-body sc-page" }, body));

  async function load() {
    if (loading) return; loading = true;
    const [s, n] = await Promise.all([getJson("/api/v2/security"), loadNeeds()]);
    loading = false;
    if (s && s.ok) { data = s; err = ""; } else err = data ? "Could not refresh. Showing what was loaded." : "Could not load the security data from the server.";
    if (n) needs = n.items || [];
    draw();
  }
  async function lockNow() {
    if (busy) return; busy = true; draw();
    const r = await postJson("/api/v2/security/lock", {});
    busy = false;
    if (r && r.ok) location.reload();            // the cookie is gone, so the reload lands on the unlock page
    else { err = (r && r.error) || "Could not lock."; draw(); }
  }
  async function panic(words) {
    if (busy) return; busy = true; err = ""; draw();
    const r = await postJson("/api/v2/security/panic", { confirm: words });
    busy = false;
    if (r && r.ok) { done = r; asking = false; showList = true; draw(); setTimeout(load, 600); return; }
    err = (r && r.error) || "The panic switch did not run."; draw();
  }

  function drawPill() {
    const u = data && data.unlock, ok = !!(u && u.enabled && u.unlocked);
    pill.className = "sc-pill" + (ok ? " sc-pill--ok" : "");
    clear(pill); put(pill, icon("lock", 14), unlockText(u));
    lockBtn.hidden = !ok; lockBtn.disabled = busy;
  }
  const row = (e) => h("div", { class: "sc-row" }, h("span", { class: "sc-at mono" }, clock(e.at)),
    h("div", { class: "sc-what" }, h("span", { class: "sc-t" }, e.what), e.who ? h("span", { class: "sc-who" }, e.who) : null),
    h("span", { class: "sc-res", style: { color: RES_COLOR[e.res] || "var(--tx3)" } }, RES_TEXT[e.res] || ""));
  const handledRow = (e) => h("div", { class: "sc-row" }, h("span", { class: "dot", style: { background: RES_COLOR[e.res] || "var(--tx3)" }, "aria-hidden": "true" }),
    h("span", { class: "sc-t sc-grow" }, e.what), h("span", { class: "sc-res", style: { color: RES_COLOR[e.res] || "var(--tx3)" } }, RES_TEXT[e.res] || ""), h("span", { class: "sc-at mono" }, clock(e.at)));
  const empty = (text) => h("div", { class: "sc-empty" }, text);

  function drawPanic() {
    const kids = [h("div", { class: "sc-ph" }, h("b", null, "Panic switch"), h("span", { class: "grow" }), h("small", null, "Runs on this server")),
      h("p", { class: "sc-pt" }, "Locks every device, stops every chat, terminal and scheduled run, and closes every open connection. Use it if you think access has leaked. Taking pi-web off the network is a separate step on the host (see the checklist).")];
    if (done) kids.push(h("div", { class: "sc-done", role: "status" }, h("b", null, "Access cut off."), h("ul", null, ...(done.actions || []).map((a) => h("li", null, a))), h("small", null, "Reload to unlock again. pi-web stays idle until it is restarted.")));
    if (asking && !done) {
      const inp = h("input", { class: "sc-confirm", type: "text", name: "panic-confirm", autocomplete: "off", autocapitalize: "off", spellcheck: "false", placeholder: CONFIRM_WORDS, "aria-label": 'Type "' + CONFIRM_WORDS + '" to confirm' });
      inp.value = typed;                       // a refresh while typing must not wipe the words
      const go = h("button", { class: "btn sc-danger", type: "button", disabled: busy || !confirmOk(typed) || null, onClick: () => panic(inp.value) }, "Cut off access now");
      inp.addEventListener("input", () => { typed = inp.value; go.disabled = busy || !confirmOk(inp.value); });
      inp.addEventListener("keydown", (e) => { if (e.key === "Enter" && confirmOk(inp.value)) panic(inp.value); });
      kids.push(h("div", { class: "sc-ask" }, h("small", null, 'Type "' + CONFIRM_WORDS + '" to confirm. This stops all running work.'), h("div", { class: "sc-btns" }, inp, go, h("button", { class: "btn btn--ghost", type: "button", onClick: () => { asking = false; draw(); } }, "Cancel"))));
      setTimeout(() => inp.focus(), 0);
    } else if (!done) kids.push(h("div", { class: "sc-btns" },
      h("button", { class: "btn sc-danger", type: "button", disabled: busy || (data && data.panicReady === false) || null, onClick: () => { asking = true; typed = ""; draw(); } }, "Cut off access"),
      h("button", { class: "btn", type: "button", onClick: () => { showList = !showList; draw(); } }, showList ? "Hide checklist" : "Show checklist")));
    if (done) kids.push(h("div", { class: "sc-btns" }, h("button", { class: "btn", type: "button", onClick: () => { showList = !showList; draw(); } }, showList ? "Hide checklist" : "Show checklist")));
    if (showList && data) kids.push(h("ol", { class: "sc-check" }, ...data.checklist.map((c) => h("li", null, h("b", null, c.title), h("span", null, c.note)))));
    return h("div", { class: "sc-card" }, ...kids);
  }

  function draw() {
    drawPill(); clear(body);
    if (!data) { put(body, empty(err || "Loading…")); return; }
    const approvals = (needs || []).filter(isApproval), others = (needs || []).filter((i) => i.group === "needs" && !isApproval(i)).length;
    const left = h("div", { class: "sc-col sc-col--main" },
      h("div", { class: "sc-sec" }, h("span", { class: "sec-title" }, "Needs you"), approvals.length ? h("span", { class: "tk-badge" }, String(approvals.length)) : null),
      ...(approvals.length ? approvals.map((i) => needCard(i, { after: () => setTimeout(load, 400) })) : [empty("Nothing is waiting for your approval.")]),
      others ? h("a", { class: "sc-link", href: "#/needs" }, others + " other thing" + (others === 1 ? "" : "s") + " in Needs you") : null,
      h("div", { class: "sc-sec sc-sec--gap" }, h("span", { class: "sec-title" }, "Handled today")),
      h("div", { class: "sc-list" }, ...(data.handled.length ? data.handled.map(handledRow) : [empty("Nothing decided yet today.")])));
    const right = h("div", { class: "sc-col" },
      h("div", { class: "sc-sec" }, h("span", { class: "sec-title" }, "Audit log")),
      h("div", { class: "sc-list" }, ...(data.audit.length ? data.audit.map(row) : [empty("Nothing logged yet.")])),
      drawPanic(),
      h("a", { class: "sc-link", href: "/2fa", target: "_blank", rel: "noopener" }, "Set up or change your authenticator and passkeys"));
    put(body, err ? h("div", { class: "qc-err", role: "alert" }, err) : null, data.about ? h("div", { class: "sc-about mono", "aria-label": "What is running" }, aboutText(data.about)) : null, h("div", { class: "sc-grid" }, left, right));
  }

  return {
    el,
    update() { if (!timer) { load(); timer = setInterval(load, 30000); } },   // not on every store change: a redraw would reset the confirm box
    hide() { clearInterval(timer); timer = 0; },
  };
}
