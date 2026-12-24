// The "Scan my setup" step on New chat (spec 10.3; the pure parts are lib/setupStep.js). It says in two lines what the scan reads and that nothing is changed,
// with "Not now" beside it. Pressing "Scan my setup" is the consent: it is saved on the engine (POST /api/v2/setup { op: "consent" }), the scan runs
// ({ op: "scan" }), and one line says what was found, with "Open the map" to the Library's map. The step never imports the map and adopts nothing.
//   - first run (Byx Desktop's cards): a card under "Your setup".
//   - the short list: one row, "Your setup", whose button opens the same two lines in place before anything is allowed.
// Gone once allowed or after "Not now" (remembered per browser); the Library's map keeps the way in. Everything the engine sends goes in as text.
import { h } from "../lib/dom.js";
import { button, sec, item } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { consentNodes, ROW_TITLE, ROW_TEXT, SKIPPED_TEXT, MAP_ROUTE, stepState, foundLine, failLine, isLater, setLater } from "../lib/setupStep.js";

const URL_ = "/api/v2/setup";

/** nav(hash): go to a screen. onChange(): the step changed, draw it again (view() builds what to show now).
 *  -> { view(short), state(), reload() }: view(short) is the elements to place, none when there is nothing to show. */
export function createSetupStep({ nav = (hash) => { location.hash = hash; }, onChange = () => {} } = {}) {
  let consent = null, readOnly = false, scanning = false, inventory = null, failed = "", skipped = false, laterHere = false, open = false, asked = false, focus = "", turnedOn = false;
  let refs = {};
  const state = () => stepState({ consent, later: laterHere || isLater(), scanning, inventory, failed, skipped, readOnly });
  function changed() { onChange(); const b = focus && refs[focus]; focus = ""; if (b && b.isConnected !== false) b.focus(); }

  // Also firstRun's reopen(): a first GET that got no answer (the engine was away for a moment) is asked again when New chat is shown again, not only on a page reload.
  async function load() {
    if (scanning) return;
    asked = true;
    const r = await getJson(URL_);
    if (r && r.ok && r.consent) { consent = { granted: r.consent.granted === true }; readOnly = r.access === "read"; }
    changed();
  }
  async function scan() {
    if (scanning) return;
    scanning = true; failed = ""; open = true; changed();
    let r = await postJson(URL_, { op: "consent", granted: true });
    if (r && r.ok) { if (!consent || !consent.granted) turnedOn = true; consent = { granted: true }; r = await postJson(URL_, { op: "scan" }); }
    scanning = false;
    if (r && r.ok && r.inventory) { inventory = r.inventory; focus = "map"; }
    else { failed = failLine(r && r.code); focus = "retry"; }
    changed();
  }
  // "Not now" after a scan that failed: the consent this step turned on a moment ago is turned off again (the person has just said no). A consent that was on before is left alone.
  function notNow() {
    if (turnedOn) { turnedOn = false; consent = { granted: false }; postJson(URL_, { op: "consent", granted: false }).catch(() => {}); }
    setLater(); laterHere = true; skipped = true; failed = ""; open = false; changed(); }

  const lines = () => consentNodes().map((parts) => h("p", { class: "fr-p" }, ...parts));
  const said = (text, alert) => h("p", { class: "fr-p fr-setup-said", role: alert ? "alert" : "status" }, text);
  const keep = (name, b) => { refs[name] = b; b.dataset.setup = name; return b; };
  const scanBtn = () => keep("scan", button(scanning ? "Scanning" : "Scan my setup", { variant: "primary", disabled: scanning, onClick: scan }));
  const laterBtn = () => keep("later", button("Not now", { variant: "ghost", disabled: scanning, onClick: notNow }));
  const mapBtn = () => keep("map", button("Open the map", { onClick: () => nav(MAP_ROUTE) }));
  const retryBtn = () => keep("retry", button("Try again", { onClick: scan }));
  // what a state shows under the heading: the two lines and the buttons, the result, or the failure
  function body(s) {
    if (s === "found") return [said(foundLine(inventory.counts)), h("div", { class: "chipsrow" }, mapBtn())];
    if (s === "failed") return [said(failed, true), h("div", { class: "chipsrow" }, retryBtn(), laterBtn())];
    return [...lines(), h("div", { class: "chipsrow", "aria-busy": scanning ? "true" : null }, scanBtn(), laterBtn())];
  }

  function card(s) {
    if (s === "skipped") return [h("div", { class: "fr-setup" }, sec(ROW_TITLE), said(SKIPPED_TEXT))];
    return [h("div", { class: "fr-setup" }, sec(ROW_TITLE), h("div", { class: "card fr-setup-c" }, h("b", null, "Scan my setup"), ...body(s)))];
  }
  function row(s) {
    if (s === "skipped") return [];
    if (s === "found") { const li = item(ROW_TITLE, foundLine(inventory.counts), mapBtn()); li.classList.add("fr-setup-li"); li.querySelector("small").setAttribute("role", "status"); return [li]; }
    const shown = open || s !== "ask";
    const ask = shown ? null : keep("open", button("Scan my setup", { title: "Says what the scan reads before anything is allowed", onClick: () => { open = true; focus = "scan"; changed(); } }));
    if (ask) ask.setAttribute("aria-expanded", "false");
    const li = item(ROW_TITLE, ROW_TEXT, ask); li.classList.add("fr-setup-li");
    return shown ? [li, h("div", { class: "fr-hows fr-setup-ask" }, ...body(s))] : [li];
  }

  /** The elements to show now. short: the short list's row (and what it opened); else the first run's card. */
  function view(short) {
    refs = {};
    if (!asked) setTimeout(() => { if (!asked) load(); }, 0);
    const s = state();
    if (s === "hidden") return [];
    return short ? row(s) : card(s);
  }

  return { view, state, reload: load };
}
