// Settings › Other providers (spec 6.9, concept #prefs setSec=providers): add any service that speaks Claude's own API (DeepSeek, Moonshot, MiniMax, Qwen, OpenRouter, ...).
// Each becomes an account that starts Claude Code terminals pointed at that endpoint. The key is sent to the server once and never comes back
// (the list only says whether one is saved). Server side: v2/custom-providers.js. Everything the server sends goes in as text.
import { h, clear } from "../lib/dom.js";
import { button, armedButton, picker, card } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { loadAccounts, accountIds } from "../lib/accounts.js";
import { isReduced, readOnlyLine } from "../lib/readOnlyView.js";
import { formFrom, bodyOf, formIssue, modelOptions } from "../lib/providerForm.js";

const URL_ = "/api/v2/custom-providers";

/** onChanged(): called after a provider was saved or removed and the account table was reloaded (the page redraws what lists accounts). */
export function createProviders({ onChanged = () => {} } = {}) {
  let data = null, form = null, note = "", busy = false, loadedAt = 0, noteBad = false;
  const el = h("div", { class: "grp prov" });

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
    const pick = picker({ options: presets.map((p) => ({ value: p.id, label: p.label })), value: form.preset, label: "Provider", name: "prov-preset", disabled: form.editing });
    pick.addEventListener("change", () => { const keep = { key: form.key }; form = { ...formFrom(presets.find((p) => p.id === pick.value)), ...keep }; draw(); });
    const key = h("input", { class: "field", type: "password", name: "prov-key", autocomplete: "new-password", spellcheck: "false", placeholder: form.hasKey ? "Saved. Leave empty to keep it." : "Paste the API key" });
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

  // One item row per provider: its name, the endpoint's host, the key state and the main model; Edit and Remove on the right.
  function row(p) {
    const reduced = isReduced(data), host = (() => { try { return new URL(p.baseUrl).host; } catch { return p.baseUrl; } })();
    return h("div", { class: "li" },
      h("div", { class: "li-t" }, h("b", null, p.label), h("small", null, ...(reduced ? [] : [h("span", { class: "mono" }, host), " · "]), (p.notUsable ? "not usable: " + p.notUsable : p.hasKey ? "key saved" : "no key") + (p.models && p.models.sonnet ? " · " + p.models.sonnet : ""))),
      reduced ? null : h("div", { class: "lg-acts" }, button("Edit", { onClick: () => { form = formFrom(null, p); note = ""; draw(); } }), armedButton({ label: "Remove", confirmLabel: "Remove it", onConfirm: () => remove(p) })));
  }

  function draw() {
    clear(el);
    el.append(h("h3", null, "Other providers"),
      h("p", { class: "d" }, "Any service that speaks Claude's own API (DeepSeek, Moonshot, MiniMax, Qwen, OpenRouter…) becomes an account that runs Claude Code terminals. It then appears in the New chat account list. The key is sent once and never shown again. Services that only speak the OpenAI API (OpenAI, Gemini, Mistral, Groq) do not work directly."));
    if (!data) { el.append(h("p", { class: "d" }, "Loading…")); return; }
    if (data.failed) el.append(h("p", { class: "prov-note prov-note--bad", role: "status" }, "Could not load the providers from the server."));
    if (isReduced(data)) el.append(h("p", { class: "d" }, data.providers.length ? readOnlyLine("the providers' addresses are") : "None added."));      // and nothing to press: the Server refuses every change from here
    if (data.providers.length) el.append(card(data.providers.map(row), { list: true }));
    if (isReduced(data)) return;
    if (form) el.append(drawForm());
    else {
      el.append(h("div", { class: "prov-btns" }, button("Add a provider", { icon: "plus", variant: "primary", onClick: () => { form = formFrom((data.presets || [])[0]); note = ""; draw(); } })));
      if (note) el.append(h("div", { class: "prov-note" + (noteBad ? " prov-note--bad" : ""), role: "status" }, note));
    }
  }
  draw();
  return { el, update() { load(false); } };
}
