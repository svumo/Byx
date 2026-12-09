// Settings › Safety (spec 6.9, concept #prefs setSec = security and approvals): the old Security page's parts, moved.
//   Sign-in and security: Web console: the second factors (passkeys, authenticator app: managed on /2fa), Lock now (this browser), the paired desktop apps (approve a
//     request with a fresh authenticator code, revoke one in two steps). Byx Desktop: the explanation (it has no sign-in of its own; that lives on the Server), and
//     when linked "Manage on the Server", which opens that Server's own Sign-in and security in the browser.
//   Approvals and audit: on Byx Desktop the "Allow Bypass perms" switch (GET/POST /api/v2/bypass); the counts (Waiting for you, Decided today, Running here), the audit log, and on the Web console the panic switch: "Cut off access…" asks
//     for the words and a fresh authenticator code (step two), then the result block "Access cut off." with what was done and the checklist.
// Real sources only: GET /api/v2/security (unlock, audit, checklist, devices), POST /api/v2/security/lock and /panic, and /devices/approve, /deny and /revoke.
// Approving a Byx Desktop needs a fresh authenticator code or a passkey (the server checks either; the page never knows the answer, so Approve is always enabled); Revoke needs none. Byx Desktop's engine answers { profile: "desktop", audit, about }.
// Text from the server (logins, device names, audit lines) goes in as text nodes only.
import { byxText } from "../lib/brand.js";
import { card, item, callout, picker, switchEl } from "../components.js";
import { h, clear, put } from "../lib/dom.js";
import { getJson, postJson } from "../lib/socket.js";
import { openExternal } from "../lib/firstRun.js";
import { getOptions, assertionJson, passkeySupported, passkeyError } from "../lib/passkeyConfirm.js";
import { clock, unlockText, aboutText, confirmOk, headState, approveText, deviceText, needsReconfirm, approvalCounts, auditLines, factorRows, bypassRow, loadBypass, saveBypass, BYPASS_LABEL, CONFIRM_WORDS, RES_COLOR, RES_TEXT } from "../lib/securityData.js";

/**
 * mode: "server" (the Web console) | "desktop". links(): the desktop app's Linked Servers ({ name, origin, state }), for "Manage on the Server".
 * on(capability): which gated features' audit lines may show (lib/securityData.js AUDIT_GATED; lib/features.js).
 */
export function createSecurity({ mode = "server", links = () => [], on = () => false } = {}) {
  const desktop = mode === "desktop";
  let data = null, err = "", loading = false, timer = 0, asking = false, showList = false, done = null, busy = false, typed = "", typedCode = "", lastSt = null;
  const approveCode = new Map();      // request id -> the code typed so far (a refresh must not wipe it)
  const approveScope = new Map();     // request id -> "full" | "read" picked on its card (the same)
  let revoking = "", devErr = "";
  let bypass = null, bypassErr = "", bypassBusy = false;      // Byx Desktop only
  const open = new Set();             // which of the two sections is on screen: the data is loaded (and refreshed every 30 s) only while one is

  const signEl = h("div", { class: "set-sec sc", "aria-label": "Sign-in and security" });
  const apprEl = h("div", { class: "set-sec sc", "aria-label": "Approvals and audit" });
  const sumEl = h("div", { class: "sc-sum" });      // the counts: redrawn on their own as chats change (a full redraw would take the focus from the confirm box)
  const lockBtn = h("button", { class: "btn", type: "button", onClick: () => lockNow() }, "Lock now");

  const auditOnly = () => desktop || !!(data && data.profile === "desktop");
  async function load() {
    if (loading) return; loading = true;
    const [s, b] = await Promise.all([getJson("/api/v2/security"), desktop && !bypassBusy ? loadBypass(getJson) : null]);
    loading = false;
    if (b && b.ok) bypass = b;
    if (s && s.ok) { data = s; err = ""; } else err = data ? "Could not refresh. Showing what was loaded." : "Could not load the security data from the server.";
    draw();
  }
  async function lockNow() {
    if (busy) return; busy = true; draw();
    const r = await postJson("/api/v2/security/lock", {});
    busy = false;
    if (r && r.ok) location.reload();            // the cookie is gone, so the reload lands on the unlock page
    else { err = (r && r.error) || "Could not lock."; draw(); }
  }
  async function panic(words, code) {
    if (busy) return; busy = true; err = ""; draw();
    const r = await postJson("/api/v2/security/panic", { confirm: words, code });      // a FRESH authenticator code is required (server: v2/security.js)
    busy = false;
    if (r && r.ok) { done = r; asking = false; showList = true; draw(); setTimeout(load, 600); return; }
    err = (r && r.error) || "The panic switch did not run."; draw();
  }
  async function deviceCall(what, body) {
    if (busy) return; busy = true; devErr = ""; draw();
    const r = await postJson("/api/v2/security/devices/" + what, body);
    busy = false;
    if (r && r.ok) { if (body.id) { approveCode.delete(body.id); approveScope.delete(body.id); } revoking = ""; await load(); return; }
    devErr = (r && r.error) || "That did not work."; draw();
  }

  // Lock now: every draw sets it from headState, so it comes back whenever the state allows it again (never left hidden by an earlier draw).
  function drawLock() {
    const st = headState(data, busy);
    lockBtn.hidden = !st.lock; lockBtn.disabled = st.lockDisabled;
    return st;
  }
  const link2fa = (label) => h("a", { class: "btn", href: "/2fa", target: "_blank", rel: "noopener" }, label);
  const errLine = (text) => (text ? h("p", { class: "set-p set-err", role: "alert" }, text) : null);

  // ---- Sign-in and security
  // A passkey instead of a code: the server mints a challenge for this one request (approve-options), the browser asks for the passkey (user-verified), the answer approves.
  async function approveWithPasskey(id, scope = "full") {
    if (busy) return; busy = true; devErr = ""; draw();
    let cred = null;
    try {
      const o = await postJson("/api/v2/security/devices/approve-options", { id });
      if (!o || !o.ok) throw new Error((o && o.error) || "Could not start the passkey.");
      cred = await navigator.credentials.get({ publicKey: getOptions(o) });
    } catch (e) { busy = false; devErr = passkeyError(e); draw(); return; }
    busy = false;
    await deviceCall("approve", { id, passkey: assertionJson(cred), scope });
  }
  function drawPending() {
    const dv = data && data.devices; if (!dv) return [];
    const m = (data.unlock && data.unlock.methods) || {}, byKey = !!m.passkey && passkeySupported(), byCode = !!m.totp || !byKey;      // no factor the page can use: the code box shows, and the server says why
    return dv.pending.map((p) => {
      const codeInp = h("input", { class: "field mono sc-code", type: "text", name: "approve-code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "9", placeholder: "123456", "aria-label": "Fresh code from your authenticator app" });
      codeInp.value = approveCode.get(p.id) || "";
      // What the device may do (devices.js SCOPES): Full control (the default: the same as using this console) or Read only (it sees chats and their Terminal, changes nothing)
      const scopeSel = picker({ label: "What this device may do", name: "approve-scope", cls: "sc-scope", value: approveScope.get(p.id) || "full", onChange: (v) => { approveScope.set(p.id, v === "read" ? "read" : "full"); },
        options: [{ value: "full", label: "Full control", hint: "send, Stop, Resume, type in terminals, upload, start chats" }, { value: "read", label: "Read only", hint: "sees the chats and their Terminal, changes nothing" }] });
      const send = () => deviceCall("approve", { id: p.id, code: codeInp.value.replace(/\s/g, ""), scope: scopeSel.value === "read" ? "read" : "full" });
      // Always enabled (no client-side check of the code: the server checks it, with its rate limits)
      const go = h("button", { class: "btn btn--primary sc-approve", type: "button", disabled: busy || null, onClick: send }, "Approve");
      codeInp.addEventListener("input", () => { approveCode.set(p.id, codeInp.value); });
      codeInp.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
      const keyBtn = byKey ? h("button", { class: byCode ? "btn sc-passkey" : "btn btn--primary sc-passkey", type: "button", disabled: busy || null, onClick: () => approveWithPasskey(p.id, scopeSel.value === "read" ? "read" : "full") }, byCode ? "Use a passkey" : "Approve with a passkey") : null;
      const how = byCode && byKey ? "enter a fresh code from your authenticator app, or use a passkey (Windows Hello, your phone)." : byKey ? "approve with your passkey (Windows Hello, your phone)." : "enter a fresh code from your authenticator app.";
      return h("div", { class: "callout w sc-req" },
        h("span", { class: "ic", "aria-hidden": "true" }, "⇄"),
        h("div", { class: "callout-t" }, h("b", null, h("span", null, ...byxText("A Byx Desktop wants to link"))), h("span", null, approveText(p) + " Check that the app shows the same code, then " + how + " It asked from the tailnet machine " + p.tailnetDevice + ".")),
        h("div", { class: "sc-btns" }, scopeSel, byCode ? codeInp : null, h("button", { class: "btn", type: "button", disabled: busy || null, onClick: () => deviceCall("deny", { id: p.id }) }, "Deny"), byCode ? go : null, keyBtn),
        devErr ? h("p", { class: "set-p set-err sc-req-err", role: "alert" }, devErr) : null);
    });
  }
  function drawDevices() {
    const dv = data && data.devices; if (!dv) return null;
    const rows = dv.list.map((d) => {
      const ask = revoking === d.id;
      const right = ask ? h("div", { class: "sc-btns" }, h("button", { class: "btn btn--ghost", type: "button", onClick: () => { revoking = ""; draw(); } }, "Cancel"), h("button", { class: "btn sc-danger", type: "button", disabled: busy || null, onClick: () => deviceCall("revoke", { id: d.id }) }, "Revoke now"))
        : h("button", { class: "btn", type: "button", disabled: busy || null, onClick: () => { revoking = d.id; draw(); } }, "Revoke");
      return item(d.name, deviceText(d) + (d.scope === "read" ? " · Read only" : " · Full control") + (needsReconfirm(d) ? " · needs a fresh code" : ""), right);
    });
    return h("div", { class: "grp" }, h("h3", null, "Linked desktop apps"),
      h("p", { class: "d" }, ...byxText("They see this Server's chats and can start chats on it. " + dv.list.length + " of " + dv.max + ".")),
      rows.length ? card(rows, { list: true }) : h("p", { class: "set-p" }, ...byxText("No device is linked. On a Byx Desktop, open Settings › Servers and enter this Server's address.")),
      errLine(dv.pending.length ? "" : devErr));      // with a request waiting the error shows on its card
  }
  function drawSignIn() {
    clear(signEl);
    if (desktop) {
      const linked = links().filter((l) => l && l.state === "linked");
      put(signEl, h("div", { class: "grp" }, h("h3", null, "Sign-in and security"),
        h("p", { class: "d" }, ...byxText("The desktop app opens only on this computer, so it has no sign-in of its own. Passkeys and the authenticator app live on your Server" + (linked.length ? "." : "; link one to manage them from there."))),
        linked.length ? card(linked.map((l) => item("Sign-in on " + l.name, l.origin, h("button", { class: "btn", type: "button", onClick: () => openExternal(l.origin + "/#/settings/security") }, "Manage on the Server"))), { list: true }) : null));
      return;
    }
    if (!data) { put(signEl, h("div", { class: "grp" }, h("h3", null, "Sign-in and security"), h("p", { class: "set-p" }, err || "Loading…"))); return; }
    const st = drawLock();
    const rows = auditOnly() ? [] : [
      ...factorRows(data.unlock).map((r) => item(r.title, r.sub, link2fa(r.action))),
      item("Lock now", "This browser: " + unlockText(data.unlock) + ". It asks for your passkey or a code again.", st.lock ? lockBtn : h("span", { class: "set-note" }, unlockText(data.unlock))),
    ];
    put(signEl, ...drawPending(), h("div", { class: "grp" }, h("h3", null, "Sign-in and security"), card(rows, { list: true }), errLine(err)), drawDevices());
  }

  // ---- Approvals and audit
  async function setBypass(v) {
    if (bypassBusy) return; bypassBusy = true; bypassErr = "";      // no redraw yet: the switch already shows the new position
    const r = await saveBypass(postJson, v);
    bypassBusy = false;
    if (r && r.ok) bypass = r; else bypassErr = (r && r.error) || "Could not change it.";
    draw(); load();      // the audit log has a new line
  }
  function drawBypass() {
    const row = bypassRow(bypass); if (!row) return null;
    const sw = switchEl({ checked: row.checked, label: BYPASS_LABEL, onChange: setBypass });
    if (row.disabled || bypassBusy) { sw.disabled = true; sw.setAttribute("aria-disabled", "true"); }
    const sub = row.notes.length ? h("span", { class: "sc-bypass-notes" }, ...row.notes.map((n) => h("span", null, n))) : null;
    return h("div", { class: "sc-bypass", title: row.title || null }, card([item(BYPASS_LABEL, sub, sw)], { list: true }), errLine(bypassErr));
  }
  const auditRow = (e) => h("div", { class: "sc-line" }, h("span", { class: "mono" }, clock(e.at)),
    h("span", { class: "sc-what" }, e.what, e.who ? h("small", null, " · " + e.who) : null),
    RES_TEXT[e.res] ? h("span", { class: "sc-res", style: { color: RES_COLOR[e.res] || "var(--tx3)" } }, RES_TEXT[e.res]) : h("span"));
  function drawPanic() {
    if (auditOnly() || !data) return null;
    if (done) return h("div", { class: "card sc-done", role: "status" }, h("b", null, "Access cut off."),
      h("ul", null, ...(done.actions || []).map((a) => h("li", null, a))),
      h("ol", { class: "sc-check" }, ...data.checklist.map((c) => h("li", null, h("b", null, c.title), h("span", null, c.note)))),
      h("small", null, ...byxText("Reload to unlock again. Byx stays idle until it is restarted.")));
    if (asking) {
      const inp = h("input", { class: "field sc-confirm", type: "text", name: "panic-confirm", autocomplete: "off", autocapitalize: "off", spellcheck: "false", placeholder: CONFIRM_WORDS, "aria-label": 'Type "' + CONFIRM_WORDS + '" to confirm' });
      const codeInp = h("input", { class: "field mono sc-confirm", type: "text", name: "panic-code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "9", placeholder: "123456", "aria-label": "Fresh code from your authenticator app" });
      inp.value = typed; codeInp.value = typedCode;      // a refresh while typing must not wipe them
      const ready = () => confirmOk(inp.value) && /^\d[\d ]{4,}$/.test(codeInp.value.trim());
      const go = h("button", { class: "btn sc-danger", type: "button", disabled: busy || !ready() || null, onClick: () => panic(inp.value, codeInp.value) }, "Cut off access now");
      inp.addEventListener("input", () => { typed = inp.value; go.disabled = busy || !ready(); });
      codeInp.addEventListener("input", () => { typedCode = codeInp.value; go.disabled = busy || !ready(); });
      const enter = (e) => { if (e.key === "Enter" && ready()) panic(inp.value, codeInp.value); if (e.key === "Escape") { asking = false; draw(); } };
      inp.addEventListener("keydown", enter); codeInp.addEventListener("keydown", enter);
      setTimeout(() => inp.focus(), 0);
      return h("div", { class: "card sc-ask" }, h("b", null, "Cut off access?"),
        h("p", { class: "set-p" }, 'Type "' + CONFIRM_WORDS + '" and a fresh code from your authenticator app (one you have not just used to unlock: wait for the next). This stops all running work.'),
        h("div", { class: "sc-btns" }, inp, codeInp), h("div", { class: "sc-btns" }, h("button", { class: "btn btn--ghost", type: "button", onClick: () => { asking = false; draw(); } }, "Cancel"), go), errLine(err));
    }
    return h("div", { class: "sc-panic" },
      callout({ warn: true, title: "Panic switch", text: "Stops every terminal, locks every device and closes every open connection. Taking it off the network is a separate step on the host (see the checklist).",
        action: h("button", { class: "btn sc-danger", type: "button", disabled: busy || data.panicReady === false || null, onClick: () => { asking = true; typed = ""; typedCode = ""; draw(); } }, "Cut off access…") }),
      h("div", null, h("button", { class: "linkbtn sc-toggle", type: "button", "aria-expanded": String(showList), onClick: () => { showList = !showList; draw(); } }, showList ? "Hide checklist" : "Show checklist")),
      showList ? h("ol", { class: "sc-check" }, ...data.checklist.map((c) => h("li", null, h("b", null, c.title), h("span", null, c.note)))) : null);
  }
  let sumSig = "";
  function drawSum() {
    if (!data) return;
    const n = approvalCounts(lastSt && lastSt.v2terms, auditLines(data.audit, on)), sig = JSON.stringify(n);
    if (sig === sumSig && sumEl.childNodes.length) return;
    sumSig = sig;
    const count = (num, label, need) => h("div", { class: "card" + (need && num ? " need" : "") }, h("span", { class: "n" }, String(num)), h("span", { class: "l" }, label));
    sumEl.replaceChildren(count(n.waiting, "Waiting for you", true), count(n.decided, "Decided today"), count(n.running, desktop ? "Running here" : "Running on this Server"));
  }
  function drawApprovals() {
    clear(apprEl);
    const head = h("h3", null, "Approvals and audit");
    if (!data) { put(apprEl, h("div", { class: "grp" }, head, h("p", { class: "set-p" }, err || "Loading…"))); return; }
    const lines = auditLines(data.audit, on);
    drawSum();
    put(apprEl, h("div", { class: "grp" }, head, sumEl, drawBypass(),
      h("div", { class: "card sc-det" }, h("div", { class: "sc-dh" }, h("b", null, "Audit log"), data.about ? h("small", { class: "mono" }, aboutText(data.about)) : null),
        lines.length ? h("div", { class: "sc-audit" }, ...lines.map(auditRow)) : h("p", { class: "set-p" }, "Nothing logged yet.")),
      done || asking ? null : errLine(err),
      drawPanic()));
  }
  function draw() { if (open.has("signin")) drawSignIn(); if (open.has("approvals")) drawApprovals(); }

  // The data is asked for when a section opens and every 30 s while one is open; the timed refresh waits while a code or the confirm words are typed.
  function show(which, st) {
    lastSt = st || lastSt;
    const first = !open.has(which); open.add(which);
    if (first) draw();
    if (which === "signin" && desktop) return;
    if (!timer) { load(); timer = setInterval(() => { const a = document.activeElement; if (a && a.tagName === "INPUT" && (signEl.contains(a) || apprEl.contains(a))) return; load(); }, 30000); }
  }
  function hide(which) { open.delete(which); if (!open.size) { clearInterval(timer); timer = 0; } }
  return {
    signIn: { el: signEl, update(st) { show("signin", st); }, hide() { hide("signin"); } },
    approvals: { el: apprEl, update(st) { show("approvals", st); drawSum(); }, hide() { hide("approvals"); } },
  };
}
