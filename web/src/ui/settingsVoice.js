// Settings › Voice input: whether this machine can turn speech into text (v2/voice.js GET /api/v2/voice), the model's name, "Download model (82 MB)"
// (POST /api/v2/voice/setup, then the status is read every second until the download ends), and the how-to line while whisper-cli is missing.
// Byx downloads the model only; whisper-cli is installed by the owner.
import { h } from "../lib/dom.js";
import { card, item, tag } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { statusLine, voiceStatus } from "../lib/voice.js";

/** Returns { el, update(), hide() }. */
export function createVoiceSettings() {
  const statusRow = h("div", { class: "li" }), modelRow = h("div", { class: "li" }), howRow = h("div", { class: "li li--wrap" });
  const list = h("div", { class: "card list" }, statusRow, modelRow);
  const el = h("div", { class: "grp" }, h("h3", null, "Voice input"),
    h("p", { class: "d" }, "The mic beside Send records you and this machine turns the speech into text, which goes in the message box for you to check and send. The audio stays on this machine."), list);
  let st = /** @type {any} */ (null), poll = 0, busy = false, shown = false, lastLoad = 0;

  function draw() {
    const line = statusLine(st), err = st && st.setup === "failed" && st.error ? st.error : "";
    statusRow.replaceChildren(h("div", { class: "li-t" }, h("b", null, "Status"), h("small", null, line)), tag(st && st.ready ? "Ready" : st && st.setup === "downloading" ? "Downloading" : "Not set up", { warn: !(st && st.ready) }));
    const canGet = !!st && !st.model && st.setup !== "downloading";
    modelRow.replaceChildren(h("div", { class: "li-t" }, h("b", null, "Model"), h("small", null, err || (st ? (st.modelName || "") + (st.model ? ", downloaded" : st.setup === "downloading" ? ", " + (st.pct || 0) + "%" : ", not downloaded") : ""))),
      ...(canGet ? [h("button", { class: "btn", type: "button", disabled: busy ? true : null, onClick: download }, "Download model (82 MB)")] : []));      // replaceChildren would print a null as text
    if (st && st.how) { howRow.replaceChildren(h("div", { class: "li-t" }, h("b", null, "whisper-cli"), h("small", null, st.how))); if (howRow.parentNode !== list) list.append(howRow); }
    else if (howRow.parentNode === list) howRow.remove();
  }
  async function load() {
    lastLoad = Date.now();
    st = await getJson("/api/v2/voice");
    draw();
    clearTimeout(poll);
    if (shown && st && st.setup === "downloading") poll = setTimeout(load, 1000);
    else if (st) voiceStatus(undefined, true).catch(() => {});      // the mic buttons see the new state at once
  }
  async function download() {
    busy = true; draw();
    const r = await postJson("/api/v2/voice/setup", {});
    busy = false;
    if (r && r.ok) st = r;
    draw(); load();
  }
  return {
    el,
    update() { shown = true; if (Date.now() - lastLoad > 4000 && (!st || st.setup !== "downloading")) load(); },      // Settings redraws often: read at most every 4 s
    hide() { shown = false; clearTimeout(poll); },
  };
}
