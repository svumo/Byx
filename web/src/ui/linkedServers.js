// Settings > Linked Servers (Byx Desktop only, spec 7): "Link a Server" and the list of Linked Servers with their states.
//   Link: the Server's tailnet address and this device's name -> its hello is checked (lib/linkedServers.js helloProblem), the shell starts pairing and the short code
//   is shown big, to compare with the one on the Server's Security page, where the person approves with a fresh authenticator code. This page waits for that answer.
//   A Linked Server reads Connected, Can't reach it now, the 30-day re-confirm (a code box: a fresh code from THAT Server's authenticator), or
//   "This Server removed this device" with Link again. Unlink forgets it here only (the Server's own list is changed on its Security page).
// Everything from a Server (names, codes, words) goes in as text nodes. No token or key ever reaches this page's storage.
import { h } from "../lib/dom.js";
import { byxText } from "../lib/brand.js";
import { createLinkFlow, linkText } from "../lib/linkedServers.js";

/** @param {{ shell: import("../lib/linkedServers.js").Shell, provider: ReturnType<typeof import("../lib/linkedServers.js").createLinkedProvider> }} o */
export function createLinkedServers({ shell, provider }) {
  const el = h("div", { class: "set-sec ls" });
  let deviceName = "", address = "", name = "", nameTouched = false, err = "", busy = "";
  /** @type {import("../lib/linkedServers.js").LinkStep | null} */ let step = null;
  const codes = new Map();      // origin -> the re-confirm code typed so far (a redraw must not wipe it)
  let polled = "";
  const flow = createLinkFlow({ shell, onUpdate: (s) => {
    step = s.step === "cancelled" ? null : s;
    const busyFlow = s.step === "checking" || s.step === "code";
    if (polled && !busyFlow) { provider.polling(polled, false); polled = ""; }
    if (busyFlow && s.origin && !polled) { polled = s.origin; provider.polling(polled, true); }
    if (!busyFlow) provider.refresh();
    draw();
  } });
  provider.watch(() => draw());

  const act = async (/** @type {string} */ key, /** @type {() => Promise<unknown>} */ fn) => {
    if (busy) return; busy = key; err = ""; draw();
    try { await fn(); } catch (e) { err = String((e && /** @type {any} */ (e).message) || e); }
    busy = ""; draw();
  };
  const linkAgain = (/** @type {string} */ origin) => { address = origin; step = null; flow.start(origin, name || deviceName); };

  function row(/** @type {any} */ m) {
    const kids = [h("div", { class: "ls-head" }, h("b", null, m.name), h("span", { class: "ls-addr mono" }, m.origin)), h("p", { class: "set-p ls-state" + (m.status === "revoked" || m.state === "revoked" ? " ls-bad" : "") }, linkText(m))];
    const btns = [];
    // the request the Link flow below is waiting on: its Cancel is the flow's (so the flow stops cleanly)
    if (m.state === "pending") btns.push(h("button", { class: "btn btn--ghost", type: "button", disabled: !!busy, onClick: () => (m.origin === polled ? flow.cancel() : act("x" + m.origin, () => provider.unlink(m.origin))) }, "Cancel"));
    else if (m.status === "revoked" || m.state === "revoked") {
      btns.push(h("button", { class: "btn btn--primary", type: "button", disabled: !!busy || !!step, onClick: () => linkAgain(m.origin) }, "Link again"));
      btns.push(h("button", { class: "btn btn--ghost", type: "button", disabled: !!busy, onClick: () => act("x" + m.origin, () => provider.unlink(m.origin)) }, "Remove"));
    } else {
      if (m.reconfirm) {
        const inp = h("input", { class: "field mono ls-code", type: "text", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "9", placeholder: "123456", "aria-label": "Fresh code from " + m.name + "'s authenticator app" });
        inp.value = codes.get(m.origin) || "";
        inp.addEventListener("input", () => codes.set(m.origin, inp.value));
        const send = () => act("r" + m.origin, async () => { await provider.reconfirm(m.origin, inp.value); codes.delete(m.origin); });
        inp.addEventListener("keydown", (e) => { if (e.key === "Enter") send(); });
        btns.push(inp, h("button", { class: "btn btn--primary", type: "button", disabled: !!busy, onClick: send }, busy === "r" + m.origin ? "Confirming…" : "Confirm"));
      } else if (m.status !== "connected") btns.push(h("button", { class: "btn", type: "button", disabled: !!busy, onClick: () => provider.refresh(m.origin) }, "Check again"));
      btns.push(h("button", { class: "btn btn--ghost", type: "button", disabled: !!busy, title: "Forgets it on this computer. Remove this device on the Server's Security page too.", onClick: () => act("x" + m.origin, () => provider.unlink(m.origin)) }, "Unlink"));
    }
    return h("div", { class: "ls-row" }, ...kids, h("div", { class: "ls-btns" }, ...btns));
  }

  function drawFlow() {
    if (!step) return null;
    if (step.step === "checking") return h("p", { class: "set-p", role: "status" }, "Checking " + (step.origin || "") + "…");
    if (step.step === "code") return h("div", { class: "ls-pair", role: "status" },
      h("p", { class: "set-p" }, "On that Server, open Security and approve '" + (step.name || "") + "'. Check that it shows this code, then give a fresh code from its authenticator app."),
      h("div", { class: "ls-bigcode mono", "aria-label": "Pairing code" }, step.code || ""),
      h("div", { class: "ls-btns" }, h("span", { class: "set-note" }, "Waiting for approval…"), h("button", { class: "btn btn--ghost", type: "button", onClick: () => flow.cancel() }, "Cancel")));
    const words = step.step === "linked" ? "Linked." : step.step === "denied" ? "The Server did not approve this device." : step.step === "expired" ? "The request expired before it was approved. Try again." : step.error || "That did not work.";
    return h("p", { class: "set-p" + (step.step === "linked" ? "" : " ls-bad"), role: "status" }, words);
  }

  function drawForm() {
    if (step && (step.step === "checking" || step.step === "code")) return null;
    const a = h("input", { class: "field mono", type: "text", name: "ls-address", autocomplete: "off", autocapitalize: "off", spellcheck: "false", placeholder: "<name>.<tailnet>.ts.net", "aria-label": "The Server's tailnet address" });
    a.value = address; a.addEventListener("input", () => { address = a.value; });
    const n = h("input", { class: "field", type: "text", name: "ls-name", autocomplete: "off", spellcheck: "false", maxlength: "40", placeholder: deviceName || "This computer", "aria-label": "This device's name on the Server" });
    n.value = nameTouched ? name : ""; n.addEventListener("input", () => { name = n.value; nameTouched = true; });
    const go = () => { step = null; flow.start(address, name || deviceName); };
    a.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    return h("div", { class: "ls-form" }, h("label", { class: "ls-lab" }, "Server address", a), h("label", { class: "ls-lab" }, "This device's name", n),
      h("div", null, h("button", { class: "btn btn--primary", type: "button", onClick: go }, "Link a Server")));
  }

  function draw() {
    const byOrigin = new Map(provider.machines().map((m) => [m.origin, m]));
    const rows = provider.entries().map((e) => byOrigin.get(e.origin) || { ...e, name: e.name, origin: e.origin });
    el.replaceChildren(
      h("h2", { class: "set-h" }, "Linked Servers"),
      h("p", { class: "set-p" }, ...byxText("Link this computer to a Byx Server on your tailnet. The Server keeps only this device's public key; its private key stays in this computer's keychain.")),
      rows.length ? h("div", { class: "ls-list" }, ...rows.map(row)) : null,
      err ? h("p", { class: "set-p ls-bad", role: "alert" }, err) : null,
      drawFlow(), drawForm());
  }
  draw();
  shell.links().then((l) => { deviceName = (l && l.deviceName) || ""; draw(); }, () => {});
  provider.refresh();
  let last = Date.now();
  // Settings redraws often: the Servers are asked again at most every 15 s from here (Check again asks at once)
  return { el, update() { if (Date.now() - last > 15000) { last = Date.now(); provider.refresh(); } } };
}
