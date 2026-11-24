"use strict";
// Settings > Accounts: the logins of the tools Byx runs (Claude Code, GitHub Copilot, OpenAI Codex). An account is a name for the folder one tool keeps its login in
// (accounts.js). This is the only place the web console can add one: it writes data/accounts.json, the same file accounts.js reads at start-up, and rebuilds the table.
//   GET  /api/v2/logins   { ok, accounts: [{ id, kind, label, color, source, folder, removable }], tools: { claude, copilot, codex: { found, error? } } }
//   POST /api/v2/logins   { op: "add", kind, label, dir? } | { op: "rename", id, label } | { op: "remove", id }       (needPost: CSRF + write allowed; audited)
// What this never does: read, copy or write a credential (it makes the folder and nothing in it), look at whether a login is signed in, or move a chat from one account to another.
// An account that is not in the file (the built-in ones, or BYX_ACCOUNTS in the environment) is listed but cannot be changed or removed here. Removing an account forgets its name only:
// its folder, and the login in it, stay where they are, so adding the same name again gets the same login back.
const fs = require("fs"), path = require("path");
const { pathKey } = require("../src/platform/index.ts");
const ACC = require("../accounts");
const { writeSecretFile } = require("../secure-file");

const KINDS = ["claude", "copilot", "codex"];
const KIND_NAME = { claude: "Claude", copilot: "GitHub Copilot", codex: "OpenAI Codex" };
const MAX_FILE_ACCOUNTS = 12;
const bad = (m, code = "bad") => Object.assign(new Error(m), { code });
const label40 = (v) => String(typeof v === "string" ? v : "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
const slug = (s) => String(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const same = (a, b) => pathKey(String(a)) === pathKey(String(b));

function createAccountStore({ file = ACC.defaultFile(), accounts = ACC, home, env = process.env, busy = () => false, tools = () => ({}), audit = () => {}, onChange = () => {}, log = () => {} } = {}) {
  const readFile = () => { try { return accounts.parseFile(fs.readFileSync(file, "utf8")); } catch { return []; } };
  const writeFile = (rows) => writeSecretFile(file, JSON.stringify({ accounts: rows.map((r) => ({ id: r.id, label: r.label, kind: r.kind, configDir: r.dir })) }, null, 1) + "\n");
  const fileIds = () => new Set(readFile().map((r) => r.id));
  const folderOf = (id) => { const d = accounts.terminalDir(id, home, env); return d || (accounts.kindOf(id) === "claude" ? path.join(home, ".claude") : ""); };

  /** Every account that is a login of one of the three tools (not the providers added under "Other providers"), with where it came from. */
  function list() {
    const inFile = fileIds();
    return accounts.publicList().filter((a) => KINDS.includes(a.kind)).map((a) => {
      const source = inFile.has(a.id) ? "file" : a.id === "default" || a.id === "copilot" || a.id === "codex" ? "builtin" : "env";
      return { id: a.id, kind: a.kind, label: a.label, color: a.color, default: !!a.default, source, folder: folderOf(a.id), removable: source === "file" };
    });
  }

  /** A short name for a new account: from what the person typed, never one that is taken. */
  function newId(kind, text) {
    const base = (slug(text) || kind).slice(0, 14).replace(/-+$/g, "") || kind, ns = [2, 3, 4, 5, 6, 7, 8, 9];
    const WORDS = ["default", "copilot", "codex", "new", "me", "all", "everywhere"];      // names the table keeps for itself: the tool's name goes in front
    const tries = WORDS.includes(base) ? [kind + "-" + base, ...ns.map((n) => kind + "-" + base + "-" + n)] : [base, ...ns.map((n) => base + "-" + n), kind + "-" + base];
    for (const t of tries) { const id = t.slice(0, 20).replace(/-+$/g, ""); if (accounts.ID.test(id) && id !== "default" && !accounts.isTaken(id)) return id; }
    throw bad("could not make a short name for that: try a different name");
  }
  /** The folder for a new account: the one typed (an absolute path) or Byx's own place for it. Never a folder another account already uses. */
  function newDir(id, typed) {
    let dir;
    if (typed != null && String(typed).trim() !== "") {
      dir = String(typed).trim();
      if (dir.length > 300 || /[\u0000-\u001f]/.test(dir)) throw bad("that folder is not a valid path");
      if (!path.isAbsolute(dir)) throw bad("type the full path of the folder (for example D:\\claude-work)");
      dir = path.resolve(dir);
    } else dir = path.join(home, ".byx", "accounts", id);
    for (const a of accounts.ids()) { const d = folderOf(a); if (d && same(path.resolve(d), dir)) throw bad("that folder is already the login folder of the account " + accounts.label(a)); }
    return dir;
  }

  function add(input, who) {
    const m = input && typeof input === "object" ? input : {};
    const kind = String(m.kind || "").toLowerCase(); if (!KINDS.includes(kind)) throw bad("pick Claude, GitHub Copilot or OpenAI Codex");
    const label = label40(m.label); if (!label) throw bad("give the account a name, for example Work");
    const rows = readFile(); if (rows.length >= MAX_FILE_ACCOUNTS) throw bad("that is as many accounts as this page keeps (" + MAX_FILE_ACCOUNTS + ")");
    const id = newId(kind, label), dir = newDir(id, m.dir);
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { throw bad("could not make the folder " + dir + " (" + String((e && e.code) || "error") + ")"); }
    writeFile([...rows, { id, kind, label, dir }]);
    accounts.configure(); onChange();
    audit({ kind: "account", what: "Added the " + KIND_NAME[kind] + " account " + label + " (" + id + ")", who, res: "ok" });
    return list().find((a) => a.id === id);
  }
  const mine = (id) => { const rows = readFile(), r = rows.find((x) => x.id === String(id)); if (!r) throw bad(accounts.isKnown(String(id)) ? "that account is built in or set in BYX_ACCOUNTS: change it there" : "no such account", accounts.isKnown(String(id)) ? "fixed" : "missing"); return { rows, r }; };
  function rename(id, text, who) {
    const { rows, r } = mine(id), label = label40(text); if (!label) throw bad("give the account a name");
    writeFile(rows.map((x) => (x === r ? { ...x, label } : x))); accounts.configure(); onChange();
    audit({ kind: "account", what: "Renamed the account " + r.id + " to " + label, who, res: "ok" });
    return list().find((a) => a.id === r.id);
  }
  function remove(id, who) {
    const { rows, r } = mine(id);
    if (busy(r.id)) throw bad("a chat is running on this account: stop it first", "busy");
    writeFile(rows.filter((x) => x !== r)); accounts.configure(); onChange();
    audit({ kind: "account", what: "Removed the account " + r.label + " (" + r.id + "). Its folder and the login in it were left alone", who, res: "ok" });
    return { id: r.id };
  }
  return { list, add, rename, remove, tools, kinds: () => KINDS.slice() };
}

module.exports = { createAccountStore, KINDS, KIND_NAME };
