// Security: the audit log, the unlock state, the panic switch and the paired devices.
// Real sources only: GET /api/v2/security (unlock, audit, checklist, devices), POST /api/v2/security/lock and /panic, and /devices/approve, /deny and /revoke.
// Approving a Byx Desktop needs a fresh authenticator code (the server checks it); Revoke is at once and needs none.
// Byx Desktop's engine answers { profile: "desktop", audit, about } only: the page then shows the audit log alone (no unlock, no panic switch, no authenticator link).
// Text from the server (logins) goes in as text nodes only.
import { byxText } from "../lib/brand.js";
import { menuButton } from "../components.js";
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { getJson, postJson } from "../lib/socket.js";
import { clock, unlockText, aboutText, confirmOk, headState, approveText, deviceText, needsReconfirm, codeOk, CONFIRM_WORDS, RES_COLOR, RES_TEXT } from "../lib/securityData.js";

export function createSecurity({ getState }) {
  let data = null, err = "", loading = false, timer = 0, asking = false, showList = false, done = null, busy = false, typed = "", typedCode = "";
  const approveCode = new Map();      // request id -> the code typed so far (a refresh must not wipe it)
  let revoking = "", devErr = "";
  const body = h("div", { class: "sc-body" });
  const pill = h("span", { class: "sc-pill" }), sub = h("span", null, "Who is unlocked, and what has happened");
  const lockBtn = h("button", { class: "btn qc-btnsm", type: "button", onClick: () => lockNow() }, "Lock now");
  const head = h("header", { class: "page-head" },
    menuButton(),
    h("div", { class: "page-title" }, h("b", null, "Security"), sub),
    h("span", { class: "grow" }), pill, lockBtn);
  const el = h("section", { class: "page security", "aria-label": "Security" }, head, h("div", { class: "page-body sc-page" }, body));

  const auditOnly = () => !!(data && data.profile === "desktop");
  async function load() {
    if (loading) return; loading = true;
    const s = await getJson("/api/v2/security");
    loading = false;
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
    if (r && r.ok) { if (body.id) approveCode.delete(body.id); revoking = ""; await load(); return; }
    devErr = (r && r.error) || "That did not work."; draw();
  }

  // Every draw sets both from headState, so "Lock now" comes back whenever the state allows it again (never left hidden by an earlier draw).
  function drawPill() {
    const st = headState(data, busy);
    pill.hidden = !st.pill; lockBtn.hidden = !st.lock; lockBtn.disabled = st.lockDisabled;
    sub.textContent = st.auditOnly ? "What has happened" : "Who is unlocked, and what has happened";
    if (st.auditOnly) return;
    pill.className = "sc-pill" + (st.unlocked ? " sc-pill--ok" : "");
    clear(pill); put(pill, icon("lock", 14), unlockText(data && data.unlock));
  }
  const row = (e) => h("div", { class: "sc-row" }, h("span", { class: "sc-at mono" }, clock(e.at)),
    h("div", { class: "sc-what" }, h("span", { class: "sc-t" }, e.what), e.who ? h("span", { class: "sc-who" }, e.who) : null),
    h("span", { class: "sc-res", style: { color: RES_COLOR[e.res] || "var(--tx3)" } }, RES_TEXT[e.res] || ""));
  const empty = (text) => h("div", { class: "sc-empty" }, text);

  function drawPanic() {
    const kids = [h("div", { class: "sc-ph" }, h("b", null, "Panic switch"), h("span", { class: "grow" }), h("small", null, "Runs on this server")),
      h("p", { class: "sc-pt" }, "Locks every device, stops every terminal, and closes every open connection. Use it if you think access has leaked. Taking it off the network is a separate step on the host (see the checklist).")];
    if (done) kids.push(h("div", { class: "sc-done", role: "status" }, h("b", null, "Access cut off."), h("ul", null, ...(done.actions || []).map((a) => h("li", null, a))), h("small", null, ...byxText("Reload to unlock again. Byx stays idle until it is restarted."))));
    if (asking && !done) {
      const inp = h("input", { class: "sc-confirm", type: "text", name: "panic-confirm", autocomplete: "off", autocapitalize: "off", spellcheck: "false", placeholder: CONFIRM_WORDS, "aria-label": 'Type "' + CONFIRM_WORDS + '" to confirm' });
      inp.value = typed;                       // a refresh while typing must not wipe the words
      const codeInp = h("input", { class: "sc-confirm", type: "text", name: "panic-code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "9", placeholder: "123456", "aria-label": "Fresh code from your authenticator app" });
      inp.value = typed; codeInp.value = typedCode;
      const ready = () => confirmOk(inp.value) && /^\d[\d ]{4,}$/.test(codeInp.value.trim());
      const go = h("button", { class: "btn sc-danger", type: "button", disabled: busy || !ready() || null, onClick: () => panic(inp.value, codeInp.value) }, "Cut off access now");
      inp.addEventListener("input", () => { typed = inp.value; go.disabled = busy || !ready(); });
      codeInp.addEventListener("input", () => { typedCode = codeInp.value; go.disabled = busy || !ready(); });
      const enter = (e) => { if (e.key === "Enter" && ready()) panic(inp.value, codeInp.value); };
      inp.addEventListener("keydown", enter); codeInp.addEventListener("keydown", enter);
      kids.push(h("div", { class: "sc-ask" }, h("small", null, 'Type "' + CONFIRM_WORDS + '" and a fresh code from your authenticator app (one you have not just used to unlock: wait for the next). This stops all running work.'), h("div", { class: "sc-btns" }, inp, codeInp, go, h("button", { class: "btn btn--ghost", type: "button", onClick: () => { asking = false; draw(); } }, "Cancel"))));
      setTimeout(() => inp.focus(), 0);
    } else if (!done) kids.push(h("div", { class: "sc-btns" },
      h("button", { class: "btn sc-danger", type: "button", disabled: busy || (data && data.panicReady === false) || null, onClick: () => { asking = true; typed = ""; typedCode = ""; draw(); } }, "Cut off access"),
      h("button", { class: "btn", type: "button", onClick: () => { showList = !showList; draw(); } }, showList ? "Hide checklist" : "Show checklist")));
    if (done) kids.push(h("div", { class: "sc-btns" }, h("button", { class: "btn", type: "button", onClick: () => { showList = !showList; draw(); } }, showList ? "Hide checklist" : "Show checklist")));
    if (showList && data) kids.push(h("ol", { class: "sc-check" }, ...data.checklist.map((c) => h("li", null, h("b", null, c.title), h("span", null, c.note)))));
    return h("div", { class: "sc-card" }, ...kids);
  }

  // Paired devices (a Server only): what is waiting for approval, then what is paired. Names come from the devices: text nodes only.
  function drawDevices() {
    const dv = data && data.devices; if (!dv) return null;
    const kids = [h("div", { class: "sc-ph" }, h("b", null, "Paired devices"), h("span", { class: "grow" }), h("small", null, dv.list.length + " of " + dv.max))];
    for (const p of dv.pending) {
      const codeInp = h("input", { class: "sc-confirm", type: "text", name: "approve-code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "9", placeholder: "123456", "aria-label": "Fresh code from your authenticator app" });
      codeInp.value = approveCode.get(p.id) || "";
      const go = h("button", { class: "btn", type: "button", disabled: busy || !codeOk(codeInp.value) || null, onClick: () => deviceCall("approve", { id: p.id, code: codeInp.value.replace(/\s/g, "") }) }, "Approve");
      codeInp.addEventListener("input", () => { approveCode.set(p.id, codeInp.value); go.disabled = busy || !codeOk(codeInp.value); });
      codeInp.addEventListener("keydown", (e) => { if (e.key === "Enter" && codeOk(codeInp.value)) deviceCall("approve", { id: p.id, code: codeInp.value.replace(/\s/g, "") }); });
      kids.push(h("div", { class: "sc-ask sc-dev-ask" },
        h("b", null, approveText(p)),
        h("small", null, ...byxText("Check that the Byx Desktop shows the same code, then enter a fresh code from your authenticator app. It asked from the tailnet machine " + p.tailnetDevice + ".")),
        h("div", { class: "sc-btns" }, codeInp, go, h("button", { class: "btn btn--ghost", type: "button", disabled: busy || null, onClick: () => deviceCall("deny", { id: p.id }) }, "Deny"))));
    }
    if (!dv.list.length) kids.push(h("p", { class: "sc-pt" }, ...byxText("No device is paired. On a Byx Desktop, choose Link a Server and enter this Server's address.")));
    for (const d of dv.list) {
      const ask = revoking === d.id;
      kids.push(h("div", { class: "sc-dev" },
        h("div", { class: "sc-what" }, h("span", { class: "sc-t" }, d.name), h("span", { class: "sc-who" }, deviceText(d) + (needsReconfirm(d) ? " · needs a fresh code" : ""))),
        ask ? h("div", { class: "sc-btns" }, h("button", { class: "btn sc-danger", type: "button", disabled: busy || null, onClick: () => deviceCall("revoke", { id: d.id }) }, "Revoke now"), h("button", { class: "btn btn--ghost", type: "button", onClick: () => { revoking = ""; draw(); } }, "Cancel"))
          : h("button", { class: "btn sc-danger", type: "button", disabled: busy || null, onClick: () => { revoking = d.id; draw(); } }, "Revoke")));
    }
    if (devErr) kids.push(h("div", { class: "qc-err", role: "alert" }, devErr));
    return h("div", { class: "sc-card" }, ...kids);
  }

  function draw() {
    drawPill(); clear(body);
    if (!data) { put(body, empty(err || "Loading…")); return; }
    const left = h("div", { class: "sc-col sc-col--main" },
      h("div", { class: "sc-sec" }, h("span", { class: "sec-title" }, "Audit log")),
      h("div", { class: "sc-list" }, ...(data.audit.length ? data.audit.map(row) : [empty("Nothing logged yet.")])));
    const right = auditOnly() ? null : h("div", { class: "sc-col" },
      drawPanic(),
      drawDevices(),
      h("a", { class: "sc-link", href: "/2fa", target: "_blank", rel: "noopener" }, "Set up or change your authenticator and passkeys"));
    put(body, err ? h("div", { class: "qc-err", role: "alert" }, err) : null, data.about ? h("div", { class: "sc-about mono", "aria-label": "What is running" }, aboutText(data.about)) : null, h("div", { class: "sc-grid" }, left, right));
  }

  return {
    el,
    // not on every store change: a redraw would reset the confirm box. The timed refresh also waits while a code or the confirm words are being typed (a redraw would take the focus away).
    update() { if (!timer) { load(); timer = setInterval(() => { const a = document.activeElement; if (a && a.tagName === "INPUT" && body.contains(a)) return; load(); }, 30000); } },
    hide() { clearInterval(timer); timer = 0; },
  };
}
