// Settings › Servers (Byx Desktop only; spec 6.9, concept #prefs setSec = servers): "Link a Server" in three step cards, and the Linked Servers.
//   Not linked: Step 1 Pick your Server (its tailnet address and this device's name -> its hello is checked, lib/linkedServers.js helloProblem), Step 2 Check the code
//   (the shell starts pairing and the short code is shown big, with the time left), Step 3 Approve on the Server (in its Settings › Sign-in and security, with a
//   fresh authenticator code). The step on screen has the accent ring. This page waits for that answer.
//   Linked: one row per Server (address, version, its state), the "Sync Local chats to it" switch (asks to confirm before it goes on, today's rule:
//   ui/sidebarMachines.js confirmSync), and a private build's own rows (serverRows: its switch for the Server's private features), each only when that Server reports the
//   capability (lib/features.js featureOn with the Server's features, spec 4). Public Byx passes none, so its bundle carries no trace of them.
//   Byx Desktop's own row for a Server whose hello names a private capability (lib/features.js offersPrivate): "Show this Server's extra features", off by default,
//   one switch per Server (extras). Its words never name a feature: once it is on, the names are the Server's own (lib/serverPages.js), as the sidebar shows them.
//   A Linked Server reads Connected, Can't reach it now, the 30-day re-confirm (a code box: a fresh code from THAT Server's authenticator), or
//   "This Server removed this device" with Link again. Unlink forgets it here only (the Server's own list is changed in its Sign-in and security).
// Everything from a Server (names, codes, words) goes in as text nodes. No token or key ever reaches this page's storage.
import { h } from "../lib/dom.js";
import { byxText } from "../lib/brand.js";
import { card, item, switchEl, pill } from "../components.js";
import { createLinkFlow, linkText } from "../lib/linkedServers.js";
import { syncNeedsConfirm, syncText } from "../lib/machines.js";
import { featureOn, offersPrivate, serverSwitchOn, setServerSwitch } from "../lib/features.js";
import { confirmSync } from "./sidebarMachines.js";

/** The words of the time left on a pairing request: "4:12 left". @param {number} ms */
export const timeLeft = (ms) => { const s = Math.max(0, Math.round(ms / 1000)); return Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0") + " left"; };

/** Which of the three steps is on screen: 1 (pick), 2 (check the code) or 3 (approve; the code is shown and the Server is asked). @param {{ step?: string } | null} s */
export const linkStepNo = (s) => (!s || !s.step || s.step === "error" || s.step === "denied" || s.step === "expired" || s.step === "cancelled" ? 1 : s.step === "checking" ? 1 : s.step === "code" ? 2 : 3);

/**
 * serverRows: [{ gate, row(m, redraw) }] rows a private build adds under a Linked Server; each is drawn only when featureOn(gate) holds for that Server's own capabilities.
 * @param {{ shell: import("../lib/linkedServers.js").Shell, provider: ReturnType<typeof import("../lib/linkedServers.js").createLinkedProvider>, onChange?: () => void, now?: () => number,
 * extras: the desktop app's per-Server switch for a Server's extra features: storage (localStorage), changed(origin, on), shown(origin) -> the names of the pages that Server
 * shows here now (lib/serverPages.js), sidebarOn() -> is "Show Servers in the sidebar" on (where they show). null: no such row.
 *   serverRows?: { gate: string, row: (m: any, redraw: () => void) => Node | null }[],
 *   extras?: { storage: any, changed: (origin: string, on: boolean) => void, shown?: (origin: string) => string[], sidebarOn?: () => boolean } | null }} o
 */
export function createLinkedServers({ shell, provider, onChange = () => {}, now = () => Date.now(), serverRows = [], extras = null }) {
  const el = h("div", { class: "set-sec ls" });
  let deviceName = "", address = "", name = "", nameTouched = false, err = "", busy = "", adding = false, codeAt = 0, tick = 0;
  /** @type {import("../lib/linkedServers.js").LinkStep | null} */ let step = null;
  const codes = new Map();      // origin -> the re-confirm code typed so far (a redraw must not wipe it)
  let polled = "";
  const flow = createLinkFlow({ shell, onUpdate: (s) => {
    step = s.step === "cancelled" ? null : s;
    if (s.step === "code" && !codeAt) codeAt = now();
    if (s.step !== "code") codeAt = 0;
    const busyFlow = s.step === "checking" || s.step === "code";
    if (polled && !busyFlow) { provider.polling(polled, false); polled = ""; }
    if (busyFlow && s.origin && !polled) { polled = s.origin; provider.polling(polled, true); }
    if (!busyFlow) { provider.refresh(); if (s.step === "linked") adding = false; }
    clearInterval(tick); tick = s.step === "code" ? setInterval(drawLeft, 1000) : 0;
    draw();
  } });
  provider.watch(() => { draw(); onChange(); });

  const act = async (/** @type {string} */ key, /** @type {() => Promise<unknown>} */ fn) => {
    if (busy) return; busy = key; err = ""; draw();
    try { await fn(); } catch (e) { err = String((e && /** @type {any} */ (e).message) || e); }
    busy = ""; draw(); onChange();
  };
  const linkAgain = (/** @type {string} */ origin) => { address = origin; step = null; adding = true; flow.start(origin, name || deviceName); };
  const btn = (/** @type {string} */ label, /** @type {() => void} */ onClick, cls = "btn", disabled = false) => h("button", { class: cls, type: "button", disabled: disabled || null, onClick }, label);

  // ---- one Linked Server: its row, then (linked) its Sync row and a private build's rows
  function rows(/** @type {any} */ m) {
    const revoked = m.status === "revoked" || m.state === "revoked";
    const sub = [m.origin, m.version ? h("span", null, ...byxText("Byx " + m.version)) : null, linkText(m)].filter(Boolean).flatMap((x, i) => (i ? [" · ", x] : [x]));
    const btns = [];
    // the request the Link flow is waiting on: its Cancel is the flow's (so the flow stops cleanly)
    if (m.state === "pending") btns.push(btn("Cancel", () => (m.origin === polled ? flow.cancel() : act("x" + m.origin, () => provider.unlink(m.origin))), "btn", !!busy));
    else if (revoked) {
      btns.push(btn("Remove", () => act("x" + m.origin, () => provider.unlink(m.origin)), "btn btn--ghost", !!busy));
      btns.push(btn("Link again", () => linkAgain(m.origin), "btn btn--primary", !!busy || !!step));
    } else {
      if (m.reconfirm) {
        const inp = h("input", { class: "field mono ls-code", type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "9", placeholder: "123456", "aria-label": "Fresh code from " + m.name + "'s authenticator app" });
        inp.value = codes.get(m.origin) || "";
        inp.addEventListener("input", () => codes.set(m.origin, inp.value));
        const send = () => act("r" + m.origin, async () => { await provider.reconfirm(m.origin, inp.value); codes.delete(m.origin); });
        inp.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
        btns.push(inp, btn(busy === "r" + m.origin ? "Confirming…" : "Confirm", send, "btn btn--primary", !!busy));
      } else if (m.status !== "connected") btns.push(btn("Check again", () => provider.refresh(m.origin), "btn", !!busy));
      const un = btn("Unlink", () => act("x" + m.origin, () => provider.unlink(m.origin)), "btn", !!busy);
      un.title = "Forgets it on this computer. Remove this device in the Server's Sign-in and security too.";
      btns.push(un);
    }
    const out = [h("div", { class: "li ls-row" + (revoked ? " ls-row--bad" : "") }, h("div", { class: "li-t" }, h("b", { title: m.name }, m.name), h("small", { class: "ls-sub" }, ...sub)), h("div", { class: "ls-btns" }, ...btns))];
    if (m.state === "linked" && !revoked && m.sync) {
      const sw = switchEl({ checked: !!m.sync.on, label: "Sync Local chats to " + m.name, onChange: (v) => {
        if (!syncNeedsConfirm(m, v)) { provider.setSync(m.id, v); return; }
        sw.setAttribute("aria-checked", "false");      // stays off until the dialog is answered
        confirmSync(m, (o) => { if (o.images !== !!m.sync.images && provider.setImages) provider.setImages(m.id, o.images); provider.setSync(m.id, true, o); });
      } });
      out.push(item("Sync Local chats to it", m.sync.on ? syncText(m) : "Copies this computer's chats to " + m.name + ", one way.", sw));
    }
    // the Server's extra features (its hello names a private capability): one switch for that Server, off by default
    if (extras && m.state === "linked" && !revoked && offersPrivate(m.features)) {
      const on = serverSwitchOn(extras.storage, m.origin), names = on && extras.shown ? extras.shown(m.origin) : [];
      const sw = switchEl({ checked: on, label: "Show " + m.name + "'s extra features in this app", onChange: (v) => { setServerSwitch(extras.storage, m.origin, v); extras.changed(m.origin, v); draw(); onChange(); } });
      const hint = !on ? m.name + " offers extra features of its own. On: they show in this app's sidebar under " + m.name + "'s name, and open as " + m.name + "'s own pages. Off (the default): nothing of them shows here."
        : extras.sidebarOn && !extras.sidebarOn() ? "On. They show once Show Servers in the sidebar (below) is on." : names.length ? "On. Showing " + names.join(", ") + " from " + m.name + "." : "On. Waiting for " + m.name + " to list them.";
      out.push(item("Show this Server's extra features", hint, sw));
    }
    // a private build's rows: the Server's own capability decides (as on its own Web console), never this app's engine
    if (m.state === "linked" && !revoked) for (const x of serverRows) if (featureOn(x.gate, { features: m.features, mode: "server" })) { const r = x.row(m, () => { draw(); onChange(); }); if (r) out.push(r); }
    return out;
  }

  // ---- Link a Server: the three steps
  const leftEl = h("p", { class: "ls-left set-note", role: "timer" });
  // the Server's request lasts 10 minutes (devices.js PENDING_MS), counted from when the code showed here
  function drawLeft() { leftEl.textContent = codeAt ? "Waiting for approval · " + timeLeft(10 * 60 * 1000 - (now() - codeAt)) : ""; }
  function steps() {
    const at = linkStepNo(step), working = !!step && (step.step === "checking" || step.step === "code");
    const a = h("input", { class: "field mono", type: "text", name: "ls-address", autocomplete: "off", autocapitalize: "off", spellcheck: "false", placeholder: "<name>.<tailnet>.ts.net", "aria-label": "The Server's tailnet address", disabled: working || null });
    a.value = address; a.addEventListener("input", () => { address = a.value; });
    const n = h("input", { class: "field", type: "text", name: "ls-name", autocomplete: "off", spellcheck: "false", maxlength: "40", placeholder: deviceName || "This computer", "aria-label": "This device's name on the Server", disabled: working || null });
    n.value = nameTouched ? name : ""; n.addEventListener("input", () => { name = n.value; nameTouched = true; });
    const go = () => { step = null; flow.start(address, name || deviceName); };
    a.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    const bad = step && (step.step === "error" || step.step === "denied" || step.step === "expired") ? (step.step === "denied" ? "The Server did not approve this device." : step.step === "expired" ? "The request expired before it was approved. Try again." : step.error || "That did not work.") : "";
    const head = (no, title) => [h("span", { class: "mono set-note" }, "Step " + no + " of 3"), h("h4", null, title)];
    drawLeft();
    return h("div", { class: "ls-steps" },
      card([...head(1, "Pick your Server"), h("p", null, "Type its tailnet address, and the name this computer gets there."),
        h("label", { class: "ls-lab" }, "Server address", a), h("label", { class: "ls-lab" }, "This device's name", n),
        bad ? h("p", { class: "ls-bad", role: "alert" }, bad) : null,
        h("div", { class: "ls-btns" }, step && step.step === "checking" ? h("span", { class: "set-note", role: "status" }, "Checking " + (step.origin || "") + "…") : btn("Next", go, "btn btn--primary"))], { current: at === 1, cls: "ls-step" }),
      card([...head(2, "Check the code"), step && step.step === "code" ? h("div", { class: "ls-bigcode mono", "aria-label": "Pairing code" }, step.code || "") : h("p", null, "The code shows here once the Server has the request."),
        step && step.step === "code" ? leftEl : null,
        step && step.step === "code" ? h("div", { class: "ls-btns" }, btn("Cancel", () => flow.cancel(), "btn btn--ghost")) : null], { current: at === 2, cls: "ls-step" }),
      card([...head(3, "Approve on the Server"), h("p", null, ...byxText("Byx on the Server shows this request at the top of Settings › Sign-in and security" + (step && step.name ? " as '" + step.name + "'" : "") + ". Check that the code matches, then approve with a fresh code from its authenticator app.")),
        step && step.step === "linked" ? pill("ok", "Linked") : null], { current: at === 3, cls: "ls-step" }));
  }

  function draw() {
    const byOrigin = new Map(provider.machines().map((m) => [m.origin, m]));
    const list = provider.entries().map((e) => byOrigin.get(e.origin) || { ...e, name: e.name, origin: e.origin });
    const linked = list.length > 0, showSteps = !linked || adding || (!!step && step.step !== "linked");
    const servers = linked ? h("div", { class: "grp" }, h("h3", null, "Servers"), card(list.flatMap(rows), { list: true }), err ? h("p", { class: "set-p ls-bad", role: "alert" }, err) : null,
      showSteps ? null : h("div", null, btn("Link another Server", () => { adding = true; draw(); }))) : null;
    const link = showSteps ? h("div", { class: "grp" }, h("h3", null, linked ? "Link another Server" : "Link a Server"),
      h("p", { class: "d" }, ...byxText("See your Server's chats here, start chats on it, and copy your Local chats to it. The Server keeps only this device's public key; its private key stays in this computer's keychain.")),
      !linked && err ? h("p", { class: "set-p ls-bad", role: "alert" }, err) : null,
      steps(),
      linked && !step ? h("div", null, btn("Cancel", () => { adding = false; draw(); }, "btn btn--ghost")) : null) : null;
    // the browser's own replaceChildren writes a null as the text "null" (h() skips it, this call does not)
    el.replaceChildren(...[servers, link].filter(Boolean));
  }
  draw();
  shell.links().then((l) => { deviceName = (l && l.deviceName) || ""; draw(); }, () => {});
  provider.refresh();
  let last = Date.now();
  // Settings redraws often: the Servers are asked again at most every 15 s from here (Check again asks at once)
  return { el, update() { if (Date.now() - last > 15000) { last = Date.now(); provider.refresh(); } }, linkedCount: () => provider.entries().filter((e) => e.state === "linked").length };
}
