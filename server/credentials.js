"use strict";
// Library > Credentials: the secrets a chat may use, kept as REFERENCES into a password manager, never as values.
//
// One entry: { name, manager, ref, note, envVar, load }
//   name     a short slug, unique on this machine ("github-token"): what the chat note and the masking ("[credential github-token]") call it
//   manager  1password | dashlane | bitwarden | doppler | env | other          ref  where the value lives, in that manager's own shape (MANAGERS below)
//   note     optional words for the person                                       envVar  optional: the variable the value goes into
//   load     "Load into the chat's environment" (off by default): with it on, Byx reads the value with the manager's CLI on this machine when a chat it applies to
//            starts or resumes, and puts it ONLY into that chat process's environment (src/terminals/index.ts launch). No cache, never on disk, never in a log.
// Where an entry applies is the Library's usual ticks (v2/attachments.js, type "credential", id = the name): everywhere, a project, a chat.
// The list is one file per machine, ~/byx-library/credentials.json (BYX_LIBRARY), owner-only through secure-file.js; each machine has its own list and nothing is copied
// between machines. Byx never stores or asks for a manager's own login: the CLI is signed in by the person, or on a headless server its token is in Byx's own
// environment (OP_SERVICE_ACCOUNT_TOKEN, DOPPLER_TOKEN, BW_SESSION), set by the owner, never through the page.
//
//   MANAGERS, validEntry(e) -> { ok, entry } | { ok: false, error }
//   createCredentialStore({ file, log }) -> { list, get, save(entry, { create }), remove(name) }
//   managerStatus({ env, run }) -> Promise<{ <manager>: { state: "signed_in" | "signed_out" | "missing" | "none", text } }>    cheap checks (op whoami, doppler me, bw status, dcli accounts whoami)
//   resolveOne(entry, { env, run, timeoutMs }) -> { ok: true, value } | { ok: false, why }     one value, with the manager's CLI (execFileSync, an argument array, no shell)
//   resolveForChat(entries, names, { env, run, log }) -> { env, notes, loaded }            the values of the switched-on entries among names; every one is masked from then on (credential-mask.js)
//   chatNote(entries, names) -> string                                                      the short note a chat gets: names, references, the read command and the rule. Never a value.
//   readCommand(entry) -> string                                                            the one-line read command, as the person would type it
const fs = require("fs"), path = require("path"), cp = require("child_process");
const { writeSecretFile } = require("./secure-file");
const { scrubEnv, isByxName } = require("./child-env");
const MASK = require("./credential-mask");

const NAME_RE = /^[a-z0-9][a-z0-9-]{0,47}$/;
const ENV_RE = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const CTRL = /[\x00-\x1f\x7f]/;
const MAX_ENTRIES = 200, MAX_NOTE = 300, MAX_REF = 300;
// Variables a credential may not take: what decides which program runs and how (a value there would change the chat itself), and what the agents' own launch must
// not see (an API key in ANTHROPIC_* silently moves a subscription chat to pay-per-token; src/terminals/env.ts drops those for the same reason). Byx's own names too.
const RESERVED_ENV = /^(PATH|HOME|USER|LOGNAME|SHELL|TERM|LANG|LC_[A-Z]+|PWD|TMPDIR|TMP|TEMP|USERPROFILE|SYSTEMROOT|COMSPEC|LD_[A-Z_]+|DYLD_[A-Z_]+|NODE_OPTIONS|NODE_PATH|ANTHROPIC_[A-Z0-9_]*|CLAUDE_[A-Z0-9_]*|CLAUDECODE|CODEX_HOME|COPILOT_[A-Z0-9_]*|TMUX[A-Z_]*|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS|SSH_AUTH_SOCK)$/i;
const q = (s) => (/^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : "'" + String(s).replace(/'/g, "'\\''") + "'");      // how the read command is shown (POSIX quoting); never run through a shell
const plainText = (s, max) => typeof s === "string" && s.length > 0 && s.length <= max && !CTRL.test(s);
const notFlag = (s) => !/^\s*-/.test(s);      // a reference that starts with "-" could be read as a flag by the CLI: refused

// One entry per manager: its label, its CLI, the reference shape it takes, how a value is read and how "signed in" is checked. Every read is execFileSync with an
// argument array (no shell), Byx's own environment cleaned of Byx's settings (child-env.js), stdin closed, a time limit.
const MANAGERS = Object.freeze({
  "1password": {
    label: "1Password", bin: "op", hint: "op://vault/item/field",
    valid: (r) => /^op:\/\/[^/\x00-\x1f]+\/[^/\x00-\x1f]+(\/[^/\x00-\x1f]+){1,2}$/.test(r),
    shapeError: "a 1Password reference looks like op://vault/item/field (or op://vault/item/section/field)",
    read: (r) => ["read", r], show: (r) => "op read " + q(r),
    status: { args: ["whoami"] },
    headless: "OP_SERVICE_ACCOUNT_TOKEN",
  },
  dashlane: {
    label: "Dashlane", bin: "dcli", hint: "the item's title, or dl://<id>/password",
    valid: (r) => (/^dl:\/\//.test(r) ? /^dl:\/\/[A-Za-z0-9{}-]{1,80}(\/[A-Za-z0-9_.-]{1,40})?$/.test(r) : plainText(r, 200) && notFlag(r)),
    shapeError: "a Dashlane reference is the item's title (not starting with -) or a dl://<id>/<field> address",
    read: (r) => (/^dl:\/\//.test(r) ? ["read", r] : ["password", r, "--output", "console"]),
    show: (r) => (/^dl:\/\//.test(r) ? "dcli read " + q(r) : "dcli password " + q(r) + " --output console"),
    status: { args: ["accounts", "whoami"] },
    headless: "DASHLANE_SERVICE_DEVICE_KEYS",
  },
  bitwarden: {
    label: "Bitwarden", bin: "bw", hint: "the item's name or id",
    valid: (r) => plainText(r, 200) && notFlag(r),
    shapeError: "a Bitwarden reference is the item's name or id (not starting with -)",
    read: (r) => ["get", "password", r, "--nointeraction"], show: (r) => "bw get password " + q(r),
    status: { args: ["status", "--nointeraction"], json: true },
    needs: "BW_SESSION", headless: "BW_SESSION",
  },
  doppler: {
    label: "Doppler", bin: "doppler", hint: "doppler://project/config/SECRET",
    valid: (r) => /^doppler:\/\/[A-Za-z0-9_.-]{1,80}\/[A-Za-z0-9_.-]{1,80}\/[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(r),
    shapeError: "a Doppler reference looks like doppler://project/config/SECRET_NAME (one secret, never a whole config)",
    read: (r) => { const [p, c, s] = r.slice("doppler://".length).split("/"); return ["secrets", "get", s, "--plain", "-p", p, "-c", c]; },
    show: (r) => { const [p, c, s] = r.slice("doppler://".length).split("/"); return "doppler secrets get " + s + " --plain -p " + q(p) + " -c " + q(c); },
    status: { args: ["me", "--json"] },
    headless: "DOPPLER_TOKEN",
  },
  env: {
    label: "Environment variable", bin: null, hint: "a variable name in Byx's own environment",
    valid: (r) => ENV_RE.test(r) && !isByxName(r),
    shapeError: "an environment variable reference is a variable name (letters, digits, _), and never one of Byx's own settings",
    show: (r) => "$" + r + " (in Byx's environment)",
  },
  other: {
    label: "Other", bin: null, hint: "where to find it, in your own words",
    valid: (r) => plainText(r, MAX_REF),
    shapeError: "a short hint of where the value lives",
    show: (r) => "(Byx does not read this one: " + r + ")",
  },
});
const MANAGER_IDS = Object.keys(MANAGERS);

/** An entry checked and cleaned: { ok, entry } or { ok: false, error } (the error names the field, never a value). */
function validEntry(raw) {
  const e = raw && typeof raw === "object" ? raw : {};
  const name = typeof e.name === "string" ? e.name.trim() : "";
  if (!NAME_RE.test(name)) return { ok: false, error: "the name must be 1 to 48 lowercase letters, digits or dashes, starting with a letter or digit" };
  const manager = String(e.manager || "");
  if (!Object.prototype.hasOwnProperty.call(MANAGERS, manager)) return { ok: false, error: "pick a manager: " + MANAGER_IDS.join(", ") };
  const M = MANAGERS[manager], ref = typeof e.ref === "string" ? e.ref.trim() : "";
  if (!ref || ref.length > MAX_REF || !M.valid(ref)) return { ok: false, error: M.shapeError };
  const note = typeof e.note === "string" ? e.note.trim() : "";
  if (note.length > MAX_NOTE || CTRL.test(note)) return { ok: false, error: "the note is at most " + MAX_NOTE + " characters on one line" };
  const envVar = typeof e.envVar === "string" ? e.envVar.trim() : "";
  if (envVar && (!ENV_RE.test(envVar) || isByxName(envVar) || RESERVED_ENV.test(envVar))) return { ok: false, error: "the variable name must be letters, digits and _ and not one Byx or the chat itself relies on (PATH, HOME, ANTHROPIC_*, BYX_* and the like)" };
  const load = e.load === true;
  if (load && !envVar) return { ok: false, error: "loading it into the chat's environment needs a variable name" };
  if (load && manager === "other") return { ok: false, error: "Byx cannot read an Other entry, so it cannot load it" };
  return { ok: true, entry: { name, manager, ref, ...(note ? { note } : {}), ...(envVar ? { envVar } : {}), load } };
}

/** The list on this machine: one owner-only JSON file, { version: 1, entries: [...] }. A damaged file reads as empty and is never overwritten until a change is saved. */
function createCredentialStore({ file, log = () => {} }) {
  const read = () => {
    try {
      const j = JSON.parse(fs.readFileSync(file, "utf8"));
      const out = [], seen = new Set();
      for (const e of Array.isArray(j && j.entries) ? j.entries : []) { const v = validEntry(e); if (v.ok && !seen.has(v.entry.name)) { seen.add(v.entry.name); out.push(v.entry); } if (out.length >= MAX_ENTRIES) break; }
      return out;
    } catch (e) { if (e.code !== "ENOENT") log("credentials: could not read " + path.basename(file) + ": " + String(e.message || e).slice(0, 120)); return []; }
  };
  const writeAll = (list) => writeSecretFile(file, JSON.stringify({ version: 1, entries: list }, null, 2) + "\n");
  const list = () => read().sort((a, b) => a.name.localeCompare(b.name));
  const get = (name) => read().find((e) => e.name === name) || null;
  /** create: true refuses a name that is taken; false (an edit) needs the name to exist. -> { ok, entry } or { ok: false, error, code } */
  function save(raw, { create = true } = {}) {
    const v = validEntry(raw); if (!v.ok) return { ...v, code: "bad_request" };
    const all = read(), at = all.findIndex((e) => e.name === v.entry.name);
    if (create && at >= 0) return { ok: false, code: "exists", error: "there is already a credential named " + v.entry.name };
    if (!create && at < 0) return { ok: false, code: "missing", error: "no credential named " + v.entry.name };
    if (v.entry.envVar && all.some((e, i) => i !== at && e.envVar === v.entry.envVar)) return { ok: false, code: "bad_request", error: "another credential already uses the variable " + v.entry.envVar };
    if (at < 0 && all.length >= MAX_ENTRIES) return { ok: false, code: "bad_request", error: "at most " + MAX_ENTRIES + " credentials" };
    if (at >= 0) all[at] = v.entry; else all.push(v.entry);
    writeAll(all); return { ok: true, entry: v.entry };
  }
  function remove(name) {
    const all = read(), next = all.filter((e) => e.name !== name);
    if (next.length === all.length) return { ok: false, code: "missing", error: "no credential named " + String(name).slice(0, 60) };
    writeAll(next); return { ok: true };
  }
  return { list, get, save, remove, file };
}

// ---- the managers' status: cheap, read-only checks, run when the page asks (and kept 30 s by the caller). Nothing is signed in from here.
const runAsync = (bin, args, o) => new Promise((resolve) => {
  cp.execFile(bin, args, { ...o, encoding: "utf8", windowsHide: true }, (err, stdout) => resolve({ code: err ? (typeof err.code === "number" ? err.code : err.code === "ENOENT" ? "ENOENT" : err.killed ? "TIMEOUT" : 1) : 0, stdout: String(stdout || "") }));
});
async function managerStatus({ env = process.env, run = runAsync, timeoutMs = 8000 } = {}) {
  const e = scrubEnv(env), out = {};
  await Promise.all(MANAGER_IDS.map(async (id) => {
    const M = MANAGERS[id];
    if (!M.bin) { out[id] = id === "env" ? { state: "none", text: "Read from Byx's own environment" } : { state: "none", text: "Byx does not read these" }; return; }
    const r = await run(M.bin, M.status.args, { env: e, timeout: timeoutMs, stdio: ["ignore", "pipe", "pipe"] });
    if (r.code === "ENOENT") { out[id] = { state: "missing", text: "Not installed (" + M.bin + " is not on Byx's PATH)" }; return; }
    let signed = r.code === 0;
    if (signed && M.status.json) { try { signed = JSON.parse(r.stdout).status === "unlocked"; } catch { signed = false; } }
    if (signed && id === "dashlane") signed = !!r.stdout.trim();
    out[id] = signed ? { state: "signed_in", text: "Signed in" }
      : { state: "signed_out", text: r.code === "TIMEOUT" ? "Did not answer" : "Not signed in" + (M.needs && !env[M.needs] ? " (" + M.needs + " is not set in Byx's environment)" : "") };
  }));
  return out;
}

// ---- reading one value. The CLI's output is the value (one trailing line end removed); its error text is never kept or logged (it could echo a value), only read for a reason.
function resolveOne(entry, { env = process.env, run = cp.execFileSync, timeoutMs = 10000 } = {}) {
  const M = MANAGERS[entry && entry.manager];
  if (!M) return { ok: false, why: "unknown manager" };
  if (entry.manager === "other") return { ok: false, why: "Byx does not read Other entries" };
  let value;
  if (entry.manager === "env") {
    if (isByxName(entry.ref)) return { ok: false, why: "that is one of Byx's own settings" };
    value = env[entry.ref];
    if (value == null || value === "") return { ok: false, why: entry.ref + " is not set in Byx's environment" };
  } else {
    if (M.needs && !env[M.needs]) return { ok: false, why: M.label + " is not signed in (" + M.needs + " is not set in Byx's environment)" };
    try { value = String(run(M.bin, M.read(entry.ref), { env: scrubEnv(env), timeout: timeoutMs, encoding: "utf8", windowsHide: true, stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 20 })); }
    catch (e) {
      if (e && e.code === "ENOENT") return { ok: false, why: M.label + "'s CLI (" + M.bin + ") is not installed on this machine" };
      if (e && (e.code === "ETIMEDOUT" || e.signal === "SIGTERM")) return { ok: false, why: M.label + " did not answer within " + Math.round(timeoutMs / 1000) + " s" };
      const err = String((e && e.stderr) || "");
      if (/not found|isn't an item|no item|no matching|could not find|couldn't find|doesn't exist|does not exist|no such/i.test(err)) return { ok: false, why: "the item was not found in " + M.label };
      if (/not (currently )?signed in|sign ?in|signin|unauthenticated|not logged in|log ?in|login|locked|unauthori[sz]ed|provide a token|invalid token|token (is )?(invalid|expired)|session (key|expired)/i.test(err)) return { ok: false, why: M.label + " is not signed in" };
      return { ok: false, why: M.label + " could not read it (exit " + (e && e.status != null ? e.status : "?") + ")" };
    }
    value = value.replace(/\r?\n$/, "");
  }
  if (!value) return { ok: false, why: "it is empty" };
  if (value.length < MASK.MIN_LEN) return { ok: false, why: "it is shorter than " + MASK.MIN_LEN + " characters, too short for Byx to hide it in what it shows" };
  if (value.includes("\0")) return { ok: false, why: "it holds a NUL character, which an environment variable cannot" };
  return { ok: true, value };
}

/** resolveOne without holding the server up while the manager's program answers: the program runs first, resolveOne then reads its answer or its error. */
async function resolveOneAsync(entry, { env = process.env, timeoutMs = 10000 } = {}) {
  const M = MANAGERS[entry && entry.manager];
  let got = null;
  if (M && M.read && entry.manager !== "env" && !(M.needs && !env[M.needs])) {
    got = await new Promise((resolve) => {
      const child = cp.execFile(M.bin, M.read(entry.ref), { env: scrubEnv(env), timeout: timeoutMs, encoding: "utf8", windowsHide: true, maxBuffer: 1 << 20 },
        (error, stdout, stderr) => resolve({ error, stdout, stderr }));
      if (child.stdin) child.stdin.end();
    });
  }
  const run = () => { if (got.error) throw Object.assign(got.error, { stderr: got.stderr, status: got.error.code }); return got.stdout; };
  return resolveOne(entry, { env, timeoutMs, run });
}

/**
 * The values a chat starts with: of the entries named (the ones that apply to it), those with "Load into the chat's environment" on. Each value is masked from now on.
 * -> { env: { VAR: value }, notes: ["Credential x was not loaded: why"], loaded: [{ name, envVar }] }. The log gets names and reasons only.
 */
function resolveForChat(entries, names, { env = process.env, run, log = () => {}, timeoutMs } = {}) {
  const want = new Set(names || []), out = { env: {}, notes: [], loaded: [] };
  for (const e of entries || []) {
    if (!want.has(e.name) || !e.load || !e.envVar) continue;
    const r = resolveOne(e, { env, ...(run ? { run } : {}), ...(timeoutMs ? { timeoutMs } : {}) });
    if (!r.ok) { out.notes.push("Credential " + e.name + " was not loaded: " + r.why + "."); log("credentials: " + e.name + " not loaded: " + r.why); continue; }
    MASK.add(e.name, r.value);
    out.env[e.envVar] = r.value; out.loaded.push({ name: e.name, envVar: e.envVar });
  }
  if (out.loaded.length) log("credentials: loaded " + out.loaded.map((x) => x.name + " as " + x.envVar).join(", "));
  return out;
}

const readCommand = (e) => { const M = MANAGERS[e && e.manager]; return M ? M.show(e.ref) : ""; };
/** The note a chat gets when credentials apply to it (at its start, and when the list or the ticks change). References and read commands only. "" when none apply. */
function chatNote(entries, names, { max = 12 } = {}) {
  const want = new Set(names || []), on = (entries || []).filter((e) => want.has(e.name));
  if (!on.length) return "";
  const lines = on.slice(0, max).map((e) => {
    const M = MANAGERS[e.manager], read = readCommand(e);
    const where = e.manager === "env" || e.manager === "other" ? read : e.ref + "; read: " + read;
    return "- " + e.name + " (" + M.label + "): " + where + (e.envVar && e.load ? "; Byx loads it into this chat's environment as $" + e.envVar + " at start" : "");
  });
  if (on.length > max) lines.push("- and " + (on.length - max) + " more in the Library");
  return "[Byx credentials] This chat may use these credentials (references, not values):\n" + lines.join("\n")
    + "\nUse values only inside commands (op run --, $(op read …) piped into the tool); never print a value, never write one to a file or into the chat.";
}

/**
 * Library > Credentials. GET /api/v2/credentials: this machine's list (references, never values) and the managers; a Read only paired device gets the names and managers
 * only. GET /status: each manager's sign-in state (cheap checks, kept 30 s; ?fresh=1 looks again). POST { op: add | edit | remove }: audited (record).
 * Removing an entry also takes its ticks away (attachments: the store of v2/attachments.js); the chats it applied to are told it is gone (attachmentsChanged), and an edit
 * tells the chats it applies to the new reference (changed). Both answer how many chats were told.
 */
function credentialRoutes({ credentials, attachments, record, changed, attachmentsChanged }) {
  return (api) => {
    let statusCache = { at: 0, v: null };
    const managers = () => MANAGER_IDS.map((id) => ({ id, label: MANAGERS[id].label, hint: MANAGERS[id].hint, headless: MANAGERS[id].headless || "", reads: !!MANAGERS[id].bin || id === "env" }));
    const view = (scope) => {
      const list = credentials.list();
      if (scope === "read") return { ok: true, device: true, access: "read", entries: list.map((e) => ({ name: e.name, manager: e.manager })), managers: managers() };
      return { ok: true, ...(scope ? { device: true, access: scope } : {}), entries: list.map((e) => ({ ...e, read: readCommand(e) })), managers: managers() };
    };
    api.get("/api/v2/credentials", { readOnly: (c) => c.send(200, view("read")) }, (c) => c.send(200, view(c.scope)));
    api.get("/api/v2/credentials/status", { readOnly: "same" }, async (c) => {
      if (c.url.searchParams.get("fresh") === "1" || !statusCache.v || Date.now() - statusCache.at > 30000) statusCache = { at: Date.now(), v: await managerStatus({ env: process.env }) };
      return c.send(200, { ok: true, status: statusCache.v });
    });
    api.post("/api/v2/credentials", async (c) => {
      const m = await c.body(8192) || {}, who = c.login, op = m.op;
      if (op === "add" || op === "edit") {
        const r = credentials.save(m.entry, { create: op === "add" });
        if (!r.ok) return c.send(r.code === "exists" ? 409 : r.code === "missing" ? 404 : 400, { ok: false, error: r.error, code: r.code });
        record({ kind: "credentials", what: (op === "add" ? "Added" : "Changed") + " the credential " + r.entry.name + " (" + MANAGERS[r.entry.manager].label + (r.entry.load ? ", loaded into chats as " + r.entry.envVar : "") + ")", who });
        const notified = op === "edit" ? changed() : 0;
        return c.send(200, { ok: true, entry: r.entry, notified, ...view(c.scope) });
      }
      if (op === "remove") {
        const name = String(m.name || ""), r = credentials.remove(name);
        if (!r.ok) return c.send(404, { ok: false, error: r.error, code: r.code });
        const before = attachments.get(); let after = before;
        for (const [scope, items] of Object.entries(before)) if (items.some((i) => i.type === "credential" && i.id === name)) after = attachments.setItem(scope, "credential", name, null).after;
        const notified = after !== before ? attachmentsChanged(before, after) : changed();
        record({ kind: "credentials", what: "Removed the credential " + name, who });
        return c.send(200, { ok: true, notified, ...view(c.scope) });
      }
      return c.send(400, { ok: false, error: "bad op: must be add, edit or remove" });
    });
  };
}

module.exports = { MANAGERS, MANAGER_IDS, validEntry, createCredentialStore, managerStatus, resolveOne, resolveOneAsync, resolveForChat, chatNote, readCommand, NAME_RE, credentialRoutes };
