// Library > Credentials (credentials.js on the server): what the page shows, shaped from GET /api/v2/credentials. Pure and DOM-free (unit-tested in node).
// An entry is a REFERENCE into a password manager (1Password, Dashlane, Bitwarden, Doppler), an environment variable name or a free-text hint; never a value.
//
//   MANAGERS / managerLabel(id)        the managers, in the order the form offers them
//   refProblem(manager, ref)           what is wrong with a reference's shape ("" when it looks right); the server checks again (credentials.js validEntry)
//   credentialRows(entries, attach)    the Library rows (type "credential": ticked like a skill, "Where it applies")
//   remoteRows(machine, answer)        a Linked Server's list in Byx Desktop: read-only rows under that Server's group
//   statusWords(s)                     a manager's sign-in state in words
//   credentialLinks(text)              the "credential: <name>" mentions in a memory note
//   secretHints(text)                  lines of a memory note that look like they hold a value (password:, PIN:, token: with text after it; sk-, ghp_, AKIA, xox keys; long random strings)
//   slugOf(text)                       a credential name made from a label ("GitHub token" -> "github-token")
//   prefillFrom(hint, noteTitle)       the new entry "Turn this into a credential" opens with: a name and a note, never the value
import { scopeTags } from "./ticks.js";

export const MANAGERS = Object.freeze([
  { id: "1password", label: "1Password", hint: "op://vault/item/field" },
  { id: "dashlane", label: "Dashlane", hint: "the item's title, or dl://<id>/password" },
  { id: "bitwarden", label: "Bitwarden", hint: "the item's name or id" },
  { id: "doppler", label: "Doppler", hint: "doppler://project/config/SECRET" },
  { id: "env", label: "Environment variable", hint: "a variable name in this app's own environment" },
  { id: "other", label: "Other", hint: "where to find it, in your own words" },
]);
/** @param {string} id */
export const managerLabel = (id) => (MANAGERS.find((m) => m.id === id) || { label: String(id || "") }).label;
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const CTRL = /[\u0000-\u001f\u007f]/;

/** "" when the reference has the manager's shape, else what is wrong. @param {string} manager @param {string} ref */
export function refProblem(manager, ref) {
  const r = String(ref || "").trim();
  if (!r) return "Fill in the reference.";
  if (r.length > 300 || CTRL.test(r)) return "The reference is one line of at most 300 characters.";
  if (manager === "1password" && !/^op:\/\/[^/]+\/[^/]+(\/[^/]+){1,2}$/.test(r)) return "A 1Password reference looks like op://vault/item/field.";
  if (manager === "doppler" && !/^doppler:\/\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/[A-Za-z_][A-Za-z0-9_]*$/.test(r)) return "A Doppler reference looks like doppler://project/config/SECRET_NAME (one secret).";
  if (manager === "bitwarden" && /^\s*-/.test(r)) return "A Bitwarden reference is the item's name or id (not starting with -).";
  if (manager === "dashlane" && (/^dl:\/\//.test(r) ? !/^dl:\/\/[A-Za-z0-9{}-]{1,80}(\/[A-Za-z0-9_.-]{1,40})?$/.test(r) : /^\s*-/.test(r))) return "A Dashlane reference is the item's title or a dl://<id>/<field> address.";
  if (manager === "env" && !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(r)) return "An environment variable reference is a variable name (letters, digits, _).";
  return "";
}

/** @param {any[] | null | undefined} entries @param {any} attach */
export function credentialRows(entries, attach) {
  return (entries || []).map((e) => ({ key: "cred:" + e.name, kind: "cred", type: "credential", id: e.name, name: e.name,
    desc: managerLabel(e.manager) + (e.ref ? " · " + e.ref : "") + (e.load && e.envVar ? " · loaded as " + e.envVar : ""), source: managerLabel(e.manager),
    scope: scopeTags(attach || {}, "credential", e.name), attachable: true, entry: e }));
}

/**
 * A Linked Server's list (on the desktop app): read-only, under that Server's own group; its chats use it, this computer's list never goes there.
 * A Read only device gets the names and managers only. @param {{ id: string, name: string }} machine @param {any} answer
 */
export function remoteRows(machine, answer) {
  const list = answer && answer.ok && Array.isArray(answer.entries) ? answer.entries : [];
  return list.filter((e) => e && typeof e.name === "string" && NAME_RE.test(e.name)).map((e) => ({ key: "rcred:" + machine.id + ":" + e.name, kind: "rcred", type: "credential", id: e.name, name: e.name,
    desc: managerLabel(e.manager) + (typeof e.ref === "string" && e.ref ? " · " + e.ref : ""), source: machine.name, scope: [{ kind: "lib", text: "On " + machine.name }], attachable: false,
    entry: e, machine: machine.name, access: answer.access === "read" ? "read" : "full" }));
}

/** @param {{ state?: string, text?: string } | null | undefined} s */
export function statusWords(s) {
  if (!s) return { text: "Checking…", cls: "" };
  if (s.state === "signed_in") return { text: s.text || "Signed in", cls: "ok" };
  if (s.state === "signed_out") return { text: s.text || "Not signed in", cls: "warn" };
  if (s.state === "missing") return { text: s.text || "Not installed", cls: "muted" };
  return { text: s.text || "", cls: "muted" };
}

/** Every "credential: <name>" in a note, in order, once each. @param {string} text */
export function credentialLinks(text) {
  const out = [], seen = new Set(), re = /\bcredential:\s*([a-z0-9][a-z0-9-]{0,47})\b/gi;
  for (let m = re.exec(String(text || "")); m; m = re.exec(String(text || ""))) { const n = m[1].toLowerCase(); if (!seen.has(n)) { seen.add(n); out.push(n); } }
  return out;
}

// A value written into a note: a label that names a secret followed by text, or a key in a known shape, or a long random-looking string.
const LABELLED = /^\s*(?:[-*]\s*)?([A-Za-z][\w .-]{0,40}?)?\b(password|passwd|passphrase|pin|token|secret|api[ _-]?key)\s*[:=]\s*(\S.*)$/i;
const KEY_SHAPES = [
  { re: /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{16,}/, kind: "an API key (sk-…)" },
  { re: /(?<![A-Za-z0-9_])gh[pousr]_[A-Za-z0-9]{20,}/, kind: "a GitHub token (ghp_…)" },
  { re: /(?<![A-Z0-9])(?:AKIA|ASIA)[A-Z0-9]{16}(?![A-Z0-9])/, kind: "an AWS key (AKIA…)" },
  { re: /(?<![A-Za-z0-9-])xox[abposr]-[A-Za-z0-9-]{10,}/, kind: "a Slack token (xox…)" },
];
/** A long run that mixes letters, digits and case like a generated key, not a word, a path or a hash-like id people write on purpose. @param {string} s */
function randomLooking(s) {
  for (const m of String(s).matchAll(/[A-Za-z0-9_+/=-]{28,}/g)) {
    const w = m[0];
    if (/^[0-9a-f]{40}$/i.test(w) || /^[0-9a-f-]{36}$/i.test(w)) continue;      // a commit hash, a uuid
    if (/[a-z]/.test(w) && /[A-Z]/.test(w) && /\d/.test(w)) return true;
  }
  return false;
}
const isPlaceholder = (v) => /^(?:\$\{?|<|\{\{|\[credential|credential:|op:\/\/|doppler:\/\/|dl:\/\/|x{3,}|\*{3,}|changeme|example|see |in |from |stored |kept |use )/i.test(String(v).trim());

/** The lines of a note that look like they hold a value: [{ line (1-based), label, kind }]. Never the value itself. @param {string} text */
export function secretHints(text) {
  const out = [];
  String(text || "").split(/\r?\n/).forEach((l, i) => {
    const m = LABELLED.exec(l);
    if (m && m[3] && !isPlaceholder(m[3]) && m[3].trim().length >= 3) { out.push({ line: i + 1, label: ((m[1] || "") + " " + m[2]).trim(), kind: m[2].toLowerCase() === "pin" ? "a PIN" : "a " + m[2].toLowerCase() }); return; }
    const k = KEY_SHAPES.find((s) => s.re.test(l));
    if (k) { out.push({ line: i + 1, label: "", kind: k.kind }); return; }
    if (randomLooking(l) && !/credential:|op:\/\/|doppler:\/\//.test(l)) out.push({ line: i + 1, label: "", kind: "a long random-looking string" });
  });
  return out;
}

/** @param {string} text */
export const slugOf = (text) => String(text || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 48) || "secret";
/** @param {{ label?: string, kind?: string, line?: number }} hint @param {string} noteTitle */
export function prefillFrom(hint, noteTitle) {
  const base = hint && hint.label ? hint.label : (hint && hint.kind ? hint.kind.replace(/^an? /, "").replace(/\(.*\)/, "") : "secret");
  return { name: slugOf(base), manager: "1password", ref: "", note: ("From the memory note " + String(noteTitle || "") + (hint && hint.line ? ", line " + hint.line : "")).slice(0, 300) };
}
