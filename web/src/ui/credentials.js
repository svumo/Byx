// Library > Credentials (credentials.js on the server): one entry's card on the right of the Library, and the sheet that adds or edits one.
// An entry is a reference into a password manager, never a value. The page never asks for a value or for a manager's own login: the managers are signed in on this
// machine by the person, or on a headless server through Byx's own environment (OP_SERVICE_ACCOUNT_TOKEN, DOPPLER_TOKEN, BW_SESSION), set by the owner.
// Sources: GET /api/v2/credentials (the list and the managers), GET /api/v2/credentials/status (signed in / not signed in / not installed), POST /api/v2/credentials.
// A Linked Server's list (Byx Desktop) is shown read-only under that Server's group: its chats use it, and this computer's list is never sent there.
import { h } from "../lib/dom.js";
import { button, armedButton, card, kv, sheet, picker } from "../components.js";
import { byxText } from "../lib/brand.js";
import { MANAGERS, managerLabel, refProblem, statusWords, NAME_RE } from "../lib/credentialsView.js";
import { getJson, postJson } from "../lib/socket.js";
import { readOnlyLine } from "../lib/readOnlyView.js";

export const loadCredentials = async () => { const j = await getJson("/api/v2/credentials"); return j && j.ok ? j : null; };
export const loadCredentialStatus = async (fresh) => { const j = await getJson("/api/v2/credentials/status" + (fresh ? "?fresh=1" : "")); return j && j.ok ? j.status || {} : null; };
const saveCredential = (op, entry) => postJson("/api/v2/credentials", { op, entry });
const removeCredential = (name) => postJson("/api/v2/credentials", { op: "remove", name });

/** What the page says about where a value can still end up. Plain words (owner's call: say it plainly). */
export const transcriptNote = () => byxText("Byx hides every value it loaded wherever it shows or sends text (the chat, the Terminal tab, Sync, logs, notifications). Claude Code's own transcript file on this machine's disk may still hold a value Claude printed.");

/**
 * The right-hand card for one credential. cur: a row from lib/credentialsView.js. ctx: { status, arms, onEdit(entry), onRemoved(answer), say(text, ok) }.
 * A Linked Server's row (kind "rcred") is read-only: no Edit, no Delete, and for a Read only device only its name and manager.
 * ctx.readOnly: this device is Read only on this Server. It is sent names and managers, so the card says no more and offers nothing to press.
 * ctx.bare: the Library's detail already shows the name and kind above it, so the facts come without a heading or a card around them.
 */
export function credentialCard(cur, ctx) {
  const e = cur.entry || {}, remote = cur.kind === "rcred";
  const headRow = h("div", { class: "det-h" }, h("b", null, cur.name), h("span", { class: "tag" }, remote ? "Credential on " + cur.machine : "Credential"));
  const facts = [["Manager", managerLabel(e.manager)]];
  if (e.ref) facts.push(["Reference", h("span", { class: "mono" }, e.ref)]);
  if (e.read) facts.push(["Read with", h("span", { class: "mono" }, e.read)]);
  if (e.envVar) facts.push(["Variable", h("span", { class: "mono" }, e.envVar)]);
  if (!ctx.readOnly && (!remote || e.ref)) facts.push(["Load into the chat's environment", e.load ? "On: read at each start and resume, for that chat's process only" : "Off"]);
  if (e.note) facts.push(["Note", e.note]);
  if (!remote) { const s = statusWords(ctx.status && ctx.status[e.manager]); if (e.manager !== "other") facts.push(["Status", h("span", { class: "cred-st " + s.cls }, s.text)]); }
  const kids = ctx.bare ? [kv(facts)] : [headRow, kv(facts)];
  if (remote) kids.push(h("p", { class: "lnote" }, cur.access === "read" ? "This device is Read only on " + cur.machine + ": it sees the names, not the references, and cannot change them." : "Chats on " + cur.machine + " use " + cur.machine + "'s own list. Change it in that Server's own console; this computer's list is never sent there."));
  else if (ctx.readOnly) kids.push(h("p", { class: "lnote" }, readOnlyLine("the reference and the settings are")));
  else {
    kids.push(h("p", { class: "lnote" }, ...byxText("Chats it applies to get a short note with its name, its reference and the read command, never the value." + (e.load ? " With loading on, Byx reads the value with " + managerLabel(e.manager) + " on this machine when such a chat starts or resumes and puts it only into that chat's environment." : ""))));
    kids.push(h("p", { class: "lnote" }, ...transcriptNote()));
    kids.push(h("div", { class: "chipsrow" }, button("Edit", { variant: "pri", onClick: () => ctx.onEdit(e) }),
      armedButton({ label: "Delete", confirmLabel: "Really delete?", arms: ctx.arms, armKey: "cred-delete:" + e.name, onConfirm: async () => {
        const r = await removeCredential(e.name);
        if (!r || !r.ok) { ctx.say("Could not delete: " + ((r && r.error) || "no answer")); return; }
        ctx.onRemoved(r);
      } })));
  }
  return ctx.bare ? h("div", { class: "lb-cred" }, kids) : card(kids, { cls: "det" });
}

/** The managers' state, one line each, for the Credentials section's foot. status: GET /status's answer, or null while it loads. */
export function statusCard(status, onRecheck) {
  const rows = MANAGERS.filter((m) => m.id !== "other").map((m) => { const s = statusWords(status && status[m.id]); return [m.label, h("span", { class: "cred-st " + s.cls }, s.text)]; });
  return card([h("b", null, "Password managers on this machine"), kv(rows),
    h("p", { class: "lnote" }, ...byxText("Byx never asks for a manager's own login. Sign the CLI in on this machine, or on a headless server set its token in Byx's environment: OP_SERVICE_ACCOUNT_TOKEN (1Password), DOPPLER_TOKEN (Doppler), BW_SESSION (Bitwarden).")),
    h("div", { class: "chipsrow" }, button("Check again", { size: "sm", onClick: onRecheck }))], { cls: "det" });
}

/**
 * The sheet that adds (or edits) a credential. editing: an entry (its name cannot change), prefill: a new entry's starting fields (Memory's "Turn this into a credential").
 * onSaved(answer): the server's answer, with the new list.
 */
export function openCredentialSheet({ editing = null, prefill = null, onSaved }) {
  const start = editing || prefill || {};
  const f = { name: start.name || "", manager: start.manager || "1password", ref: editing ? start.ref || "" : prefill && prefill.ref || "", note: start.note || "", envVar: start.envVar || "", load: !!start.load };
  const field = (attrs) => h("input", { class: "field", type: "text", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false", ...attrs });
  const name = field({ name: "cred-name", maxlength: "48", placeholder: "github-token", value: f.name, disabled: editing ? true : null });
  const mgr = picker({ name: "cred-manager", label: "Manager", value: f.manager, options: MANAGERS.map((m) => ({ value: m.id, label: m.label })) });
  const ref = field({ name: "cred-ref", maxlength: "300", value: f.ref });
  const note = field({ name: "cred-note", maxlength: "300", placeholder: "Optional: what it is for", value: f.note });
  const envVar = field({ name: "cred-env", maxlength: "64", placeholder: "Optional, e.g. GITHUB_TOKEN", value: f.envVar });
  const load = h("input", { type: "checkbox", name: "cred-load", checked: f.load ? true : null });
  const hint = h("p", { class: "lnote" }), msg = h("p", { class: "lib-msg", role: "status" });
  const syncHint = () => { const m = MANAGERS.find((x) => x.id === mgr.value); ref.placeholder = m ? m.hint : ""; hint.replaceChildren(...byxText(mgr.value === "other" ? "Byx never reads an Other entry: chats only get the hint." : mgr.value === "env" ? "The value comes from Byx's own environment on this machine." : "One secret per entry. Byx reads it with " + (m ? m.label : "") + "'s own CLI on this machine, never stores it.")); load.disabled = mgr.value === "other"; if (load.disabled) load.checked = false; };
  mgr.addEventListener("change", syncHint); syncHint();
  const go = button(editing ? "Save changes" : "Add credential", { variant: "pri", onClick: async () => {
    const entry = { name: name.value.trim(), manager: mgr.value, ref: ref.value.trim(), note: note.value.trim(), envVar: envVar.value.trim(), load: !!load.checked };
    if (!NAME_RE.test(entry.name)) { msg.textContent = "The name is lowercase letters, digits and dashes, e.g. github-token."; return; }
    const p = refProblem(entry.manager, entry.ref); if (p) { msg.textContent = p; return; }
    if (entry.load && !entry.envVar) { msg.textContent = "Loading it into the chat's environment needs a variable name."; return; }
    go.disabled = true; msg.textContent = "";
    const r = await saveCredential(editing ? "edit" : "add", entry); go.disabled = false;
    if (!r || !r.ok) { msg.textContent = "Could not save: " + ((r && r.error) || "no answer"); return; }
    m.close(); onSaved(r);
  } });
  const body = h("div", { class: "lib-add" },
    h("label", { class: "fl" }, "Name", name), h("label", { class: "fl" }, "Manager", mgr), h("label", { class: "fl" }, "Reference", ref), hint,
    h("label", { class: "fl" }, "Note", note), h("label", { class: "fl" }, "Environment variable", envVar),
    h("label", { class: "fl cred-load" }, load, " Load into the chat's environment"),
    h("p", { class: "lnote" }, ...byxText("Off by default. On: when a chat this credential applies to starts or resumes, Byx reads the value on this machine and puts it only into that chat's environment. It is never written to disk, a log, Sync or another machine. If it cannot be read, the chat starts anyway and says why.")),
    h("p", { class: "lnote" }, "Never paste the value itself anywhere on this page."), msg,
    h("div", { class: "popa" }, button("Cancel", { onClick: () => m.close() }), go));
  const m = sheet({ title: editing ? "Edit " + f.name : "Add a credential", body, label: editing ? "Edit a credential" : "Add a credential" });
  return m;
}

