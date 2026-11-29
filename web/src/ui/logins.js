// Settings › Accounts (spec 6.9, concept #prefs setSec=accounts): the logins of Claude Code, GitHub Copilot and OpenAI Codex. An account is a name for the folder one tool keeps its login in; a chat started on it
// runs under that login and stays on it. Adding one makes its folder and lists it in New chat. Signing in is done in the tool itself: "Sign in" opens a chat on the
// account at its Terminal tab. Byx never reads, copies or sends a login. Server side: v2/account-store.js. Everything the server sends goes in as text.
import { h, clear } from "../lib/dom.js";
import { button, armedButton, segmented, card, item, acct } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { loadAccounts, modelKind } from "../lib/accounts.js";
import { byxText } from "../lib/brand.js";
import { TOOLS, toolOf, toolName, SOURCE, signInSteps, addIssue, addBody, signInMessage, signInHash } from "../lib/loginsData.js";

const URL_ = "/api/v2/logins";

/** ws, bus: the console's socket and event bus (to open the sign-in chat). nav(hash): go to a screen. onChanged(): the account table was reloaded. */
export function createLogins({ ws = null, bus = null, nav = (hash) => { location.hash = hash; }, onChanged = () => {} } = {}) {
  let data = null, form = null, note = "", noteBad = false, busy = false, loadedAt = 0, fresh = null, rid = 0, waiting = null, renaming = null;
  const el = h("div", { class: "grp lg" });

  async function load(force) {
    if (busy || (!force && data && Date.now() - loadedAt < 15000)) return;
    const r = await getJson(URL_); loadedAt = Date.now();
    if (r && r.ok) data = r; else if (!data) data = { accounts: [], tools: {}, failed: true };
    draw();
  }
  const say = (t, bad) => { note = t; noteBad = !!bad; draw(); };
  async function after(r, okText) {
    if (r && r.ok) { data = { ...data, accounts: r.accounts || data.accounts }; await loadAccounts().catch(() => {}); onChanged(); return true; }
    say((r && r.error) || "That did not work.", true); return false;
  }

  async function add() {
    const issue = addIssue(form, data.accounts); if (issue) { say(issue, true); return; }
    busy = true; say("Adding…"); const r = await postJson(URL_, addBody(form)); busy = false;
    if (await after(r)) { fresh = r.account; form = null; note = ""; draw(); } 
  }
  async function rename(a, text) {
    const label = String(text || "").trim(); renaming = null;
    if (!label || label === a.label) { draw(); return; }
    busy = true; const r = await postJson(URL_, { op: "rename", id: a.id, label }); busy = false; if (await after(r)) say("Renamed."); 
  }
  async function remove(a) {
    busy = true; const r = await postJson(URL_, { op: "remove", id: a.id }); busy = false;
    if (await after(r)) { if (fresh && fresh.id === a.id) fresh = null; say("Removed " + a.label + ". Its folder and the login in it were left alone, so adding the same name again brings the login back."); }
  }

  // Open a chat on the account in the home folder, at its Terminal tab, so the person can sign in.
  function signIn(a) {
    if (!ws || !bus) { say("Not connected to the server. Try again in a moment.", true); return; }
    waiting = { id: a.id, rid: "signin-" + (++rid) + "-" + Date.now() };
    say("Opening a chat on " + a.label + "…");
    if (!ws.send(signInMessage({ id: a.id, kind: modelKind(a.id) || a.kind, label: a.label, rid: waiting.rid }))) { waiting = null; say("Not connected to the server. Try again in a moment.", true); }
  }
  if (bus) {
    bus.on("v2_term_created", (m) => { if (!waiting || !m || m.rid !== waiting.rid) return; const id = m.terminal && m.terminal.id; waiting = null; if (id) { note = ""; nav(signInHash(id)); } else say("The server did not say which chat it opened.", true); });
    bus.on("v2_term_error", (m) => { if (!waiting || !m || m.rid !== waiting.rid) return; waiting = null; say(m.error || "Could not open the chat.", true); });
  }

  const field = (label, input, hint) => h("label", { class: "prov-f" }, h("span", null, label), input, hint ? h("small", null, hint) : null);
  const badge = (a) => h("span", { class: "abadge", style: { color: a.color, background: "color-mix(in srgb, " + a.color + " 20%, transparent)" } }, (a.label || a.id)[0]);

  function drawForm() {
    const tool = toolOf(form.kind), found = ((data.tools || {})[form.kind] || {}).found !== false;
    const name = h("input", { class: "field", type: "text", name: "lg-name", autocomplete: "off", spellcheck: "false", maxlength: "40", placeholder: "Work", "aria-label": "Account name" });
    name.value = form.label; name.addEventListener("input", () => { form.label = name.value; });
    name.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
    const dir = h("input", { class: "field mono", type: "text", name: "lg-dir", autocomplete: "off", spellcheck: "false", placeholder: "Leave empty to get a new folder" });
    dir.value = form.dir; dir.addEventListener("input", () => { form.dir = dir.value; });
    const adv = h("details", { class: "lg-adv" }, h("summary", null, "Use a folder I already have"),
      field("Login folder", dir, "The full path, for example D:\\claude-work. Only for a login you already signed in somewhere else."));
    adv.open = !!form.dir;
    return h("div", { class: "acc-card prov-form" },
      h("div", { class: "acc-h" }, h("b", null, "Add an account")),
      field("Which tool is it for?", segmented({ options: TOOLS.map((t) => ({ value: t.kind, label: t.name })), value: form.kind, onChange: (v) => { form.kind = v; draw(); } })),
      found ? null : h("div", { class: "prov-note prov-note--bad", role: "status" }, tool.full + " was not found on this PC. " + tool.install + " You can still add the account now."),
      field("Name", name, "Whatever tells it apart: Work, Personal, Max 20x. Shown in New chat and in the sidebar."),
      adv,
      h("div", { class: "prov-btns" }, h("span", { class: "grow" }), button("Cancel", { variant: "ghost", onClick: () => { form = null; note = ""; draw(); } }), button("Add account", { variant: "primary", onClick: add, disabled: busy })),
      note ? h("div", { class: "prov-note" + (noteBad ? " prov-note--bad" : ""), role: "status" }, note) : null);
  }

  function drawFresh() {
    const a = fresh; if (!a) return null;
    return h("div", { class: "acc-card lg-next", role: "status" },
      h("div", { class: "acc-h" }, badge(a), h("b", null, a.label + " is added. One more step: sign in."), h("span", { class: "grow" }), button("Not now", { variant: "ghost", onClick: () => { fresh = null; draw(); } })),
      h("p", { class: "set-p" }, ...byxText("Byx made an empty folder for this " + toolName(a.kind) + " login. Sign in once, in the tool itself, and the login stays in that folder. Byx never sees it.")),
      h("ol", { class: "lg-steps" }, ...signInSteps(a.kind).map((s) => h("li", null, s))),
      h("div", { class: "prov-btns" }, button("Sign in now", { variant: "primary", onClick: () => signIn(a), disabled: !!waiting })));
  }

  // One row per account (concept: the account chip, the tool and its login folder in mono, Sign in again); Rename and Remove for the ones added here.
  function row(a) {
    const edit = renaming === a.id;
    const name = edit ? (() => { const i = h("input", { class: "field", type: "text", maxlength: "40", "aria-label": "New name" }); i.value = a.label; i.addEventListener("keydown", (e) => { if (e.key === "Enter") rename(a, i.value); if (e.key === "Escape") { renaming = null; draw(); } }); setTimeout(() => i.focus(), 0); return i; })() : acct(a.label, a.color);
    return h("div", { class: "li lg-row" },
      h("div", { class: "li-t" }, name, h("small", null, (a.kind === "claude" || !a.kind ? "Claude Code" : toolName(a.kind)) + " · ", h("span", { class: "mono" }, a.folder || "the tool's own folder"), a.source && SOURCE[a.source] ? " · " + SOURCE[a.source] : "")),
      h("div", { class: "lg-acts" },
        button("Sign in again", { onClick: () => signIn(a), disabled: !!waiting, title: "Opens a chat on this account at its Terminal tab, where you sign in" }),
        a.removable ? (edit ? button("Save name", { variant: "primary", onClick: (e) => rename(a, e.currentTarget.closest(".lg-row").querySelector("input").value) }) : button("Rename", { variant: "ghost", onClick: () => { renaming = a.id; draw(); } })) : null,
        a.removable ? armedButton({ label: "Remove", confirmLabel: "Remove it", onConfirm: () => remove(a) }) : null));
  }
  const openForm = (kind) => { form = { kind, label: "", dir: "" }; fresh = null; note = ""; draw(); };
  // Copilot and Codex have a row even before an account of theirs is added (concept): "Not added" with Add, which opens the form on that tool.
  const toolRow = (t) => item(t.name, "Not added yet", button("Add", { onClick: () => openForm(t.kind) }));

  function draw() {
    clear(el);
    el.append(h("h3", null, "Accounts"),
      h("p", { class: "d" }, ...byxText("Each account is one login of Claude Code, GitHub Copilot or OpenAI Codex, kept in a folder of its own. A chat stays on the account it started on. Byx never reads or copies a login, and never switches a chat to another account.")));
    if (!data) { el.append(h("p", { class: "d" }, "Loading…")); return; }
    if (data.failed) el.append(h("p", { class: "prov-note prov-note--bad", role: "status" }, "Could not load the accounts from the server."));
    const kinds = new Set(data.accounts.map((a) => a.kind)), missing = TOOLS.filter((t) => t.kind !== "claude" && !kinds.has(t.kind));
    if (data.accounts.length || missing.length) el.append(card([...data.accounts.map(row), ...missing.map(toolRow)], { list: true }));
    const next = drawFresh(); if (next) el.append(next);
    if (form) el.append(drawForm());
    else {
      el.append(h("div", { class: "prov-btns" }, button("Add an account", { icon: "plus", variant: "primary", onClick: () => openForm("claude") })));
      if (note) el.append(h("div", { class: "prov-note" + (noteBad ? " prov-note--bad" : ""), role: "status" }, note));
    }
  }
  draw();
  return { el, update() { load(false); } };
}
