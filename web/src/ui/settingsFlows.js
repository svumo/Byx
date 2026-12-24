// Settings › Workflows: the switch (off by default), the API keys workflows run on, and prices for providers. Server side: v2/flows/.
// A key is sent once and never comes back; the list only says whether one is set. Everything the server sends goes in as text.
import { h, clear } from "../lib/dom.js";
import { button, armedButton, switchEl, card, item, picker } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { NEEDS_KEY } from "../lib/flowsView.js";

const URL_ = "/api/v2/flows";
const CREDITS_PAGE = "https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan";

/** onChanged(on): the switch's state, so the sidebar shows or hides its entry. */
export function createFlowsSettings({ onChanged = () => {} } = {}) {
  let data = null, note = "", bad = false, busy = false;
  const el = h("div", { class: "set-sec flw-set" });
  const say = (t, isBad) => { note = t; bad = !!isBad; draw(); };
  async function load() { const r = await getJson(URL_); if (r && r.ok) { data = r; onChanged(r.enabled); } else if (!data) data = { failed: true, keys: [], accounts: [], prices: {} }; draw(); }
  async function send(body, okText) {
    if (busy) return null;
    busy = true; const r = await postJson(URL_, body); busy = false;
    if (r && r.ok) { data = r; onChanged(r.enabled); say(okText || ""); } else say((r && r.error) || "That did not work.", true);
    return r;
  }
  const field = (props) => h("input", { class: "field", autocomplete: "off", spellcheck: "false", ...props });
  // made once, so a redraw (a note, a test of another key) keeps what is being typed; emptied when the key is saved
  const label = field({ type: "text", name: "flw-label", placeholder: "Name, for example Work key", "aria-label": "Key name" });
  const key = field({ type: "password", name: "flw-key", autocomplete: "new-password", placeholder: "Paste a Claude API key", "aria-label": "Claude API key" });
  let cred = null;
  function keysCard() {
    cred = data.credentials && data.credentials.length ? picker({ options: [{ value: "", label: "Or use a Library credential…" }, ...data.credentials.map((c) => ({ value: c, label: c }))], value: cred ? cred.value : "", label: "Or a credential from the Library" }) : null;
    const add = async () => {
      const r = await send({ op: "addKey", label: label.value, ...(cred && cred.value ? { credential: cred.value } : { key: key.value }) }, "Key saved.");
      if (r && r.ok) { label.value = ""; key.value = ""; if (cred) cred.setValue(""); }
    };
    const test = async (k) => { say("Asking Anthropic…"); const r = await send({ op: "testKey", id: k.id }); if (r && r.ok) say(r.test.ok ? "Anthropic accepts this key. That does not show whether it has credit." : r.test.error, !r.test.ok); };
    return h("div", { class: "grp" }, h("h3", null, "API keys for workflows"),
      h("p", { class: "d" }, "Claude API keys, used by workflows only. A chat cannot pick one, but a key you keep in an environment variable of this app is visible to chats like any other variable. Anthropic is called only when you press Test."),
      data.keys.length ? card(data.keys.map((k) => item(k.label, k.set ? (k.source === "credential" ? "From the credential " + k.credential : "Key set") : "Not set",
        h("div", { class: "flw-acts" }, button("Test", { onClick: () => test(k) }), armedButton({ label: "Remove", confirmLabel: "Remove it", onConfirm: () => send({ op: "removeKey", id: k.id }, "Removed.") })))), { list: true }) : null,
      h("div", { class: "flw-form" }, label, key, cred, button("Add key", { variant: "primary", onClick: add })));
  }
  function pricesCard() {
    const rows = data.accounts.filter((a) => a.kind === "api" && a.allowed);
    if (!rows.length) return null;
    return h("div", { class: "grp" }, h("h3", null, "Provider prices"),
      h("p", { class: "d" }, "US dollars per million tokens. With both filled in, a run uses the dollar limit. Without them the cost is shown as unknown and a token limit applies."),
      card(rows.map((a) => {
        const p = data.prices[a.id] || {}, input = field({ type: "number", min: "0", step: "any", placeholder: "Input", "aria-label": a.label + " input price" }), output = field({ type: "number", min: "0", step: "any", placeholder: "Output", "aria-label": a.label + " output price" });
        input.value = p.input ?? ""; output.value = p.output ?? "";
        return item(a.label, null, h("div", { class: "flw-acts" }, input, output, button("Save", { onClick: () => send({ op: "price", account: a.id, input: input.value, output: output.value }, "Price saved.") })));
      }), { list: true }));
  }
  /** Draws the section again; the cursor stays where it was in the name or key field. */
  function draw() {
    const typing = [label, key].find((f) => f === document.activeElement && el.contains(f));
    const caret = typing && [typing.selectionStart, typing.selectionEnd];
    paint();
    if (typing && el.contains(typing)) { typing.focus({ preventScroll: true }); typing.setSelectionRange(caret[0], caret[1]); }
  }
  function paint() {
    clear(el);
    if (!data) { el.append(h("p", { class: "set-p" }, "Loading…")); return; }
    if (data.failed) { el.append(h("p", { class: "set-p set-err", role: "status" }, "Could not load Workflows from the server.")); return; }
    el.append(h("div", { class: "grp" }, h("h3", null, "Workflows"),
      card([item("Workflows", "A short chain of AI steps that you start by hand, watch, and approve or stop.", switchEl({ checked: data.enabled, label: "Turn Workflows on", onChange: (v) => send({ op: "enable", on: v }) }))], { list: true }),
      h("p", { class: "d" }, "Workflows are billed per use on an API key. " + NEEDS_KEY + " Note that some plans include monthly API credits: ",
        h("a", { href: CREDITS_PAGE, target: "_blank", rel: "noreferrer" }, "Anthropic's help article"), ".")));
    if (data.enabled) el.append(keysCard(), pricesCard() || "");
    if (note) el.append(h("p", { class: "set-p" + (bad ? " set-err" : ""), role: "status" }, note));
  }
  draw();
  return { el, update() { load(); } };
}
