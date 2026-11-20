// Settings > Accounts > Other providers: add any service that speaks Claude's own API (DeepSeek, Moonshot, MiniMax, Qwen, OpenRouter, a local proxy, ...).
// Each becomes an account that starts Claude Code terminals pointed at that endpoint, like the built-in glm account. The key is sent to the server once and never comes back
// (the list only says whether one is saved). Server side: v2/custom-providers.js. Everything the server sends goes in as text.
import { h, clear } from "../lib/dom.js";
import { button, armedButton } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { loadAccounts, accountIds } from "../lib/accounts.js";
import { formFrom, bodyOf, formIssue, modelOptions } from "../lib/providerForm.js";

const URL_ = "/api/v2/custom-providers";

/** onChanged(): called after a provider was saved or removed and the account table was reloaded (the page redraws what lists accounts). */
export function createProviders({ onChanged = () => {} } = {}) {
  let data = null, form = null, note = "", busy = false, loadedAt = 0, noteBad = false;
  const el = h("div", { class: "prov" });

  async function load(force) {
    if (busy || (!force && data && Date.now() - loadedAt < 30000)) return;
    const r = await getJson(URL_); loadedAt = Date.now();
    if (r && r.ok) data = r; else if (!data) data = { presets: [], providers: [], failed: true };
    draw();
  }
  const say = (t, bad) => { note = t; noteBad = !!bad; draw(); };
  async function after(r, okText) {
    if (r && r.ok) { data = { ...data, providers: r.providers || data.providers }; form = null; say(okText); await loadAccounts().catch(() => {}); onChanged(); return; }
    say((r && r.error) || "That did not work.", true);
  }
  async function save() {
    const issue = formIssue(form, { taken: accountIds().filter((x) => !(form.editing && x === form.id)) }); if (issue) { say(issue, true); return; }
    busy = true; say("Saving…"); const r = await postJson(URL_, { op: "save", provider: bodyOf(form) }); busy = false; await after(r, "Saved. It is in the New chat account list now.");
  }
  async function remove(p) { busy = true; const r = await postJson(URL_, { op: "remove", id: p.id }); busy = false; await after(r, "Removed " + p.label + "."); }
  async function test() {
    const issue = formIssue(form, { forTest: true }); if (issue) { say(issue, true); return; }
    busy = true; say("Asking the provider…"); const r = await postJson(URL_, { op: "test", provider: bodyOf(form) }); busy = false;
    if (r && r.ok) {
      form.modelList = r.models || [];
      if (r.models && r.models.length && !form.sonnet.trim()) form.sonnet = r.models[0];
      say("The key works. " + (r.models && r.models.length ? r.models.length + " models loaded: pick them from the lists." : r.note || ""));
    } else say((r && r.error) || "The provider did not answer.", true);
  }

  const field = (label, input, hint) => h("label", { class: "prov-f" }, h("span", null, label), input, hint ? h("small", null, hint) : null);
  const text = (key, props = {}) => { const i = h("input", { class: "field", type: "text", name: "prov-" + key, autocomplete: "off", spellcheck: "false", ...props }); i.value = form[key] || ""; i.addEventListener("input", () => { form[key] = i.value; }); return i; };

  function drawForm() {
    const presets = data.presets || [], list = "prov-models";
    const pick = h("select", { class: "field", name: "prov-preset", "aria-label": "Provider" }, ...presets.map((p) => h("option", { value: p.id }, p.label)));
    pick.value = form.preset; pick.disabled = form.editing;
    pick.addEventListener("change", () => { const keep = { key: form.key }; form = { ...formFrom(presets.find((p) => p.id === pick.value)), ...keep }; draw(); });
    const key = h("input", { class: "field", type: "password", name: "prov-key", autocomplete: "new-password", spellcheck: "false", placeholder: form.hasKey ? "Saved. Leave empty to keep it." : form.preset === "local" ? "Not needed for most local servers" : "Paste the API key" });
    key.value = form.key; key.addEventListener("input", () => { form.key = key.value; });
    const model = (k, label, hint) => field(label, text(k, { list, placeholder: "model name" }), hint);
    return h("div", { class: "acc-card prov-form" },
      h("div", { class: "acc-h" }, h("b", null, form.editing ? "Edit " + form.label : "Add a provider")),
      field("Provider", pick), field("Name", text("label", { placeholder: "Shown in the New chat list" })),
      field("Endpoint", text("baseUrl", { placeholder: "https://…" }), "Claude Code talks to this address (the provider's Anthropic-compatible one)."),
      field("Model list address (optional)", text("modelsUrl", { placeholder: "https://…/models" }), "Used by Test to list the models."),
      field("API key", key, "Stored on this machine, in the server's data folder. It is never shown again."),
      h("datalist", { id: list }, ...modelOptions(form).map((m) => h("option", { value: m }))),
      h("div", { class: "prov-models" }, model("sonnet", "Main model", "The one new chats use."), model("opus", "Best model (optional)"), model("haiku", "Fast model (optional)")),
      h("div", { class: "prov-btns" }, button("Test and load models", { onClick: test, disabled: busy }), h("span", { class: "grow" }), button("Cancel", { variant: "ghost", onClick: () => { form = null; note = ""; draw(); } }), button(form.editing ? "Save changes" : "Add provider", { variant: "primary", onClick: save, disabled: busy })),
      note ? h("div", { class: "prov-note" + (noteBad ? " prov-note--bad" : ""), role: "status" }, note) : null);
  }

  function card(p) {
    const host = (() => { try { return new URL(p.baseUrl).host; } catch { return p.baseUrl; } })();
    return h("div", { class: "acc-card" },
      h("div", { class: "acc-h" }, h("span", { class: "abadge", style: { color: p.color, background: "color-mix(in srgb, " + p.color + " 20%, transparent)" } }, (p.label || p.id)[0]), h("b", null, p.label), h("span", { class: "grow" }), h("span", { class: "st " + (p.hasKey ? "st--running" : "st--idle") }, p.hasKey ? "Key saved" : "No key")),
      h("div", { class: "kv" }, h("span", null, "Short name"), h("b", null, p.id)), h("div", { class: "kv" }, h("span", null, "Endpoint"), h("b", null, host)),
      h("div", { class: "kv" }, h("span", null, "Main model"), h("b", null, p.models.sonnet || "—")),
      h("div", { class: "prov-btns" }, button("Edit", { onClick: () => { form = formFrom(null, p); note = ""; draw(); } }), h("span", { class: "grow" }), armedButton({ label: "Remove", confirmLabel: "Remove it", onConfirm: () => remove(p) })));
  }

  function draw() {
    clear(el);
    if (!data) { el.append(h("p", { class: "set-p" }, "Loading…")); return; }
    el.append(h("h3", { class: "prov-h" }, "Other providers"),
      h("p", { class: "set-p" }, "Add any service that speaks Claude's own API (DeepSeek, Moonshot, MiniMax, Qwen, OpenRouter, a proxy on this machine…). It then appears in the New chat account list and runs in a Claude Code terminal, like GLM. Services that only speak the OpenAI API (OpenAI, Gemini, Mistral, Groq) do not work directly: run a translating proxy (such as LiteLLM) on this machine and add it as a Local proxy."));
    if (data.failed) el.append(h("p", { class: "prov-note prov-note--bad", role: "status" }, "Could not load the providers from the server."));
    if (data.providers.length) el.append(h("div", { class: "acc-grid" }, ...data.providers.map(card)));
    if (form) el.append(drawForm());
    else {
      el.append(h("div", { class: "prov-btns" }, button("Add a provider", { icon: "plus", variant: "primary", onClick: () => { form = formFrom((data.presets || [])[0]); note = ""; draw(); } })));
      if (note) el.append(h("div", { class: "prov-note" + (noteBad ? " prov-note--bad" : ""), role: "status" }, note));
    }
  }
  draw();
  return { el, update() { load(false); } };
}
