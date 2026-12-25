"use strict";
// Settings > Accounts: the logins of the tools Byx runs (Claude Code, GitHub Copilot, OpenAI Codex). An account is a name for the folder one tool keeps its login in
// (accounts.js). This is the only place the web console can add one: it writes data/accounts.json, the same file accounts.js reads at start-up, and rebuilds the table.
//   GET  /api/v2/logins   { ok, accounts: [{ id, kind, label, color, source, folder, removable, signedIn, who, org, sameAs, route, ownAccess, installed }], found: [{ kind, folder, label, signedIn, who, sameAs, route, ownAccess }],
//                           tools: { claude, copilot, codex: { found, error? } }, os: "win" | "unix" }      (a Read only device: names and signed in or not, no folder and no identity)
// installed: false when the account's tool is not found on this machine (tools(): the same lookup a chat start makes, src/terminals/agents/*.ts find). The page then shows
// that tool as "Not installed" with its install command and Check again, never Sign in (which could only fail with "executable not found"); a fresh computer with
// the gh CLI but no Copilot CLI used to list Copilot and Codex as accounts to sign in to (owner, macOS VM, 2026-11-30). New chat leaves them out (markInstalled).
//   POST /api/v2/logins/chrome-profile   { op: "list" | "save" | "forget" | "open", id, folder?, target? }   Set up Chrome (src/accounts/chrome-profiles.ts, chrome-open.ts)
//   POST /api/v2/logins   { op: "add", kind, label, dir? } | { op: "adopt", kind, folder, label } | { op: "rename", id, label } | { op: "remove", id }   (needPost: CSRF + write allowed; audited)
// found: the tool folders already in the home folder (~/.claude-<name>, ~/.codex-<name>, ~/.copilot-<name>, src/accounts/detect.ts) that no account uses yet; "adopt" adds one of
// them as it is (only a folder from that list: the body cannot name any other). A new account gets a new folder named after it the same way (~/.claude-<name>), so the tools
// themselves and other programs see it too.
// signedIn / who / org / sameAs: whether the folder holds a login, the email (Claude) or user name (Copilot) it is signed in as, and the other accounts signed in to the very same
// login (so two profiles that are really one account are easy to see). Read from the tool's own settings file, the email and ids only: never a token.
// route: { provider, host, models, keySet } on a Claude folder whose settings.json sends Claude Code to another endpoint (env.ANTHROPIC_BASE_URL on a host that is not
// Anthropic's, src/accounts/detect.ts routeOf); left out for every other folder. Such a folder (~/.claude-zai for Z.ai's GLM models, owner, Windows, 2026-11-30) is shown as that provider with its
// models: never as "same login" as the folder its .claude.json was copied from, and its key is never read out (keySet only says one is there).
// ownAccess: true on a Claude folder whose own settings.json gives Claude Code a way in that is not a Claude login (a key, a key helper, Bedrock or Vertex:
// src/accounts/detect.ts ownAccessOf, the same check New chat uses); left out for every other folder. The page then says so, not "Not signed in". Only yes: never the key or the helper.
// What this never does: read, copy or write a credential (it makes the folder and nothing in it), change anything inside a tool's folder, or move a chat from one account to another.
// An account that is not in the file (the built-in ones, or BYX_ACCOUNTS in the environment) is listed but cannot be changed or removed here. Removing an account forgets its name only:
// its folder, and the login in it, stay where they are, so adding the same name again gets the same login back.
const fs = require("fs"), path = require("path");
const { pathKey } = require("../src/platform/index.ts");
const ACC = require("../server/accounts");
const { writeSecretFile } = require("../server/secure-file");
const { answerFixed, ownWords } = require("../server/http-kit");
const DETECT = require("../src/accounts/detect.ts");
const { ENGINE_OS } = require("../src/desktop/clis.ts");

const KINDS = ["claude", "copilot", "codex"];
const KIND_NAME = { claude: "Claude", copilot: "GitHub Copilot", codex: "OpenAI Codex" };
const MAX_FILE_ACCOUNTS = 12, MAX_REMOVED = 200;
const bad = (m, code = "bad") => Object.assign(new Error(m), { code });
const label40 = (v) => String(typeof v === "string" ? v : "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 40);
const slug = (s) => String(s).toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
const same = (a, b) => pathKey(String(a)) === pathKey(String(b));

function createAccountStore({ file = ACC.defaultFile(), accounts = ACC, home, env = process.env, busy = () => false, tools = () => ({}), audit = () => {}, onChange = () => {}, log = () => {} } = {}) {
  const readFile = () => { try { return accounts.parseFile(fs.readFileSync(file, "utf8")); } catch { return []; } };
  /** The folders of accounts that were removed here: the logins in them were left alone, so a Read only device is still not shown them (v2/index.js hiddenDirs). Kept in the same file ("removed"): the last MAX_REMOVED that are still there. */
  const removed = () => { try { const j = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")); return Array.isArray(j.removed) ? j.removed.filter((d) => typeof d === "string" && path.isAbsolute(d)) : []; } catch { return []; } };
  const writeFile = (rows, gone = "") => {
    const left = [...new Set([...removed(), ...(gone ? [gone] : [])])].filter((d) => fs.existsSync(d) && !rows.some((r) => r.dir && same(path.resolve(r.dir), path.resolve(d)))).slice(-MAX_REMOVED);
    writeSecretFile(file, JSON.stringify({ accounts: rows.map((r) => ({ id: r.id, label: r.label, kind: r.kind, configDir: r.dir })), ...(left.length ? { removed: left } : {}) }, null, 1) + "\n");
  };
  const fileIds = () => new Set(readFile().map((r) => r.id));
  const folderOf = (id) => { const d = accounts.terminalDir(id, home, env); return d || (accounts.kindOf(id) === "claude" ? path.join(home, ".claude") : ""); };

  // { claude, copilot, codex: false when that tool is not found }; a tools() that throws or says nothing counts as found (never hide an account on a guess).
  const toolsFound = () => { let t = {}; try { t = tools() || {}; } catch { t = {}; } return Object.fromEntries(KINDS.map((k) => [k, !(t[k] && t[k].found === false)])); };
  const idOf = (id) => { try { return accounts.identity(id, home, env); } catch { return DETECT.UNKNOWN; } };
  const ownOf = (kind, dir, routed) => { try { return kind === "claude" && !routed && dir && DETECT.ownAccessOf(dir, { home }) ? { ownAccess: true } : {}; } catch { return {}; } };      // { ownAccess: true } or nothing
  const routeOf = (id) => { try { const r = accounts.route(id, home, env); return r ? { route: r } : {}; } catch { return {}; } };      // { route } on a routed folder only, else nothing
  /** Every account that is a login of one of the three tools (not the providers added under "Other providers"), with where it came from and which login it holds. */
  function list() {
    const inFile = fileIds(), found = toolsFound();
    const rows = accounts.publicList().filter((a) => KINDS.includes(a.kind)).map((a) => {
      const source = inFile.has(a.id) ? "file" : a.id === "default" || a.id === "copilot" || a.id === "codex" ? "builtin" : "env", who = idOf(a.id), via = routeOf(a.id), folder = folderOf(a.id);
      return { id: a.id, kind: a.kind, label: a.label, color: a.color, default: !!a.default, source, folder, removable: source === "file", signedIn: who.signedIn, who: who.who, org: who.org, key: who.key, installed: found[a.kind] !== false, ...via, ...ownOf(a.kind, folder, !!via.route) };
    });
    const same = DETECT.sameLogin(rows);
    return rows.map(({ key, ...r }) => ({ ...r, sameAs: (same.get(r.id) || []).map((id) => ({ id, label: accounts.label(id) })) }));
  }
  /** The tool folders in the home folder that no account uses yet, with the login each holds. sameAs: the accounts already signed in to that login. */
  function found() {
    const used = accounts.ids().map(folderOf).filter(Boolean).map((d) => path.resolve(d));
    const keys = new Map(); for (const id of accounts.ids()) { const k = idOf(id).key; if (k) keys.set(k, [...(keys.get(k) || []), id]); }
    return DETECT.scanFolders(home).filter((f) => !used.some((d) => same(d, f.dir))).map((f) => {
      const who = DETECT.identityOf(f.kind, f.dir, { home });
      const route = f.kind === "claude" ? DETECT.routeOf(f.dir, { home }) : null;
      return { kind: f.kind, folder: f.dir, name: f.name, label: f.suffix || KIND_NAME[f.kind], signedIn: who.signedIn, who: who.who, org: who.org, ...(route ? { route } : {}), ...ownOf(f.kind, f.dir, !!route), sameAs: who.key ? (keys.get(who.key) || []).map((id) => ({ id, label: accounts.label(id) })) : [] };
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
  function newDir(id, typed, kindOfNew = "claude") {
    let dir;
    if (typed != null && String(typed).trim() !== "") {
      dir = String(typed).trim();
      if (dir.length > 300 || /[\u0000-\u001f]/.test(dir)) throw bad("that folder is not a valid path");
      if (!path.isAbsolute(dir)) throw bad("type the full path of the folder (for example D:\\claude-work)");
      dir = path.resolve(dir);
    } else dir = path.join(home, DETECT.PREFIX[kindOfNew] + "-" + id);      // ~/.claude-<name>: where people keep a second login by hand, so it is found again like one
    for (const a of accounts.ids()) { const d = folderOf(a); if (d && same(path.resolve(d), dir)) throw bad("that folder is already the login folder of the account " + accounts.label(a)); }
    return dir;
  }

  function add(input, who) {
    const m = input && typeof input === "object" ? input : {};
    const kind = String(m.kind || "").toLowerCase(); if (!KINDS.includes(kind)) throw bad("pick Claude, GitHub Copilot or OpenAI Codex");
    const label = label40(m.label); if (!label) throw bad("give the account a name, for example Work");
    const rows = readFile(); if (rows.length >= MAX_FILE_ACCOUNTS) throw bad("that is as many accounts as this page keeps (" + MAX_FILE_ACCOUNTS + ")");
    const id = newId(kind, label), dir = newDir(id, m.dir, kind);
    try { fs.mkdirSync(dir, { recursive: true }); } catch (e) { throw bad("could not make the folder " + dir + " (" + String((e && e.code) || "error") + ")"); }
    writeFile([...rows, { id, kind, label, dir }]);
    accounts.configure(); onChange();
    audit({ kind: "account", what: "Added the " + KIND_NAME[kind] + " account " + label + " (" + id + ")", who, res: "ok" });
    return list().find((a) => a.id === id);
  }
  /** Add a folder that is already there (one of found(), and nothing else) as an account, as it is: nothing in it is touched. */
  function adopt(input, who) {
    const m = input && typeof input === "object" ? input : {};
    const kind = String(m.kind || "").toLowerCase(); if (!KINDS.includes(kind)) throw bad("pick Claude, GitHub Copilot or OpenAI Codex");
    const hit = found().find((f) => f.kind === kind && typeof m.folder === "string" && same(f.folder, m.folder));
    if (!hit) throw bad("that folder is not one of the account folders found on this computer (or it is already an account)");
    const label = label40(m.label) || hit.label;
    const rows = readFile(); if (rows.length >= MAX_FILE_ACCOUNTS) throw bad("that is as many accounts as this page keeps (" + MAX_FILE_ACCOUNTS + ")");
    const id = newId(kind, label);
    writeFile([...rows, { id, kind, label, dir: hit.folder }]);
    accounts.configure(); onChange();
    audit({ kind: "account", what: "Added the " + KIND_NAME[kind] + " account " + label + " (" + id + ") on the folder " + hit.folder + " that was already there", who, res: "ok" });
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
    writeFile(rows.filter((x) => x !== r), r.dir); accounts.configure(); onChange();
    audit({ kind: "account", what: "Removed the account " + r.label + " (" + r.id + "). Its folder and the login in it were left alone", who, res: "ok" });
    return { id: r.id };
  }
  return { list, found, removed, add, adopt, rename, remove, tools, kinds: () => KINDS.slice() };
}

/**
 * The account table for the web client (GET /api/v2/accounts, accounts.js publicList) with installed: false on the Copilot and Codex accounts whose CLI is not found
 * on this machine (tools: the account store's tools()), so New chat does not offer them (web/src/lib/accounts.js startableAccounts). The rows stay in the list: a chat
 * that already runs on such an account still needs its name and colour. Claude accounts are never marked (build choice): New chat would be left with nothing to pick, and a
 * missing claude already has its own message there.
 */
function markInstalled(rows, tools = {}) {
  const off = new Set(["copilot", "codex"].filter((k) => tools && tools[k] && tools[k].found === false));
  return (Array.isArray(rows) ? rows : []).map((r) => (r && off.has(r.kind) ? { ...r, installed: false } : r));
}

/**
 * GET /api/v2/accounts: the account table (accounts.js) for the web client: id, kind, label, colour and which one is the default. No folders.
 * installed: false on a Copilot or Codex account whose CLI is not on this machine (markInstalled), so New chat leaves it out. accountStore: null when this engine has none.
 * A Read only device gets the same table without who each one is signed in as: only that it is signed in.
 */
// A Read only device: which provider a routed folder uses, by name; an endpoint without a name of its own is known by its address, which is left out.
const routeName = (r) => ({ ...r, provider: /^Custom endpoint /.test(r.provider) ? "Custom endpoint" : r.provider });
const accountRoutes = ({ accounts, accountStore = null }) => (top) => {
  const api = top.with({ onError: answerFixed("could not read the accounts") });
  const table = () => { let tools = {}; try { tools = accountStore ? accountStore.tools() : {}; } catch { tools = {}; } return markInstalled(accounts.publicList(), tools); };
  const readOnly = (c) => c.send(200, { ok: true, device: true, access: "read", accounts: table().map(({ who, ...a }) => ({ ...a, ...(who ? { signedIn: true } : {}), ...(a.route ? { route: routeName(a.route) } : {}) })) });
  api.get("/api/v2/accounts", { readOnly }, (c) => c.send(200, { ok: true, accounts: table() }));
};
/** GET, POST /api/v2/logins: the logins of Claude Code, Copilot and Codex. The folder each one lives in is shown here (this is the settings page, behind the same gate), never a credential. */
function loginRoutes({ accountStore, sharedSetup = null, chromeSetup = null }) {
  // the saved Chrome name per row, from Byx's own file only: nothing of Chrome's is read here
  const rows = () => accountStore.list().map((a) => { const m = chromeSetup && chromeSetup.offered ? chromeSetup.profiles.match(a.id) : null; return m ? { ...a, chromeProfile: m.name } : a; });
  return (top) => {
    const api = top.with({ onError: answerFixed("could not read the accounts") }), CODES = ["bad", "fixed", "missing", "busy"];      // the codes of this file's own refusals (bad above)
    // A Read only device: each account's name, tool and whether it is signed in; no folder, no email or organisation, no Chrome profile, and the folders found as a count. That another account holds the same login is said
    // (the sign-in banner needs it), not which one; and the provider of a routed folder by name.
    const readOnly = (c) => c.send(200, { ok: true, device: true, access: "read",
      accounts: accountStore.list().map((a) => ({ id: a.id, kind: a.kind, label: a.label, color: a.color, default: a.default, installed: a.installed, signedIn: a.signedIn, ...(a.ownAccess ? { ownAccess: true } : {}),
        sameAs: a.sameAs && a.sameAs.length ? [{ id: "", label: "another account here" }] : [], ...(a.route ? { route: { provider: routeName(a.route).provider, models: a.route.models, keySet: a.route.keySet } } : {}) })),
      tools: Object.fromEntries(Object.entries(accountStore.tools()).map(([k, v]) => [k, { found: !!(v && v.found) }])), os: ENGINE_OS, counts: { found: accountStore.found ? accountStore.found().length : 0 } });
    api.get("/api/v2/logins", { readOnly }, (c) => c.send(200, { ok: true, accounts: rows(), found: accountStore.found ? accountStore.found() : [], tools: accountStore.tools(), os: ENGINE_OS, chromeSetup: !!(chromeSetup && chromeSetup.offered) }));
    // What a new account starts with: shared setup on or off, how many items were linked into this account's folder, and what could not be (sentences, no paths).
    const startOf = (account, who) => {
      if (!sharedSetup) return {};
      const shared = { enabled: !!sharedSetup.state().enabled, linked: 0, problems: [] };
      try { const r = sharedSetup.recheck(who); shared.linked = (r.perAccount || {})[account.id] || 0; shared.problems = [...new Set((r.problems || []).filter((p) => p.account === account.id).map((p) => String(p.error).slice(0, 200)))]; }      // shared-setup.js answers in fixed sentences (the file system's own words go to its log); each one once
      catch (e) { if (shared.enabled) shared.problems.push("the shared setup could not be linked"); /* the account is added either way */ }
      return { shared };
    };
    api.post("/api/v2/logins", async (c) => {
      const m = await c.body(8192) || {}, who = c.login;
      try {
        if (m.op === "add") { const account = accountStore.add(m, who); return c.send(200, { ok: true, account, ...startOf(account, who), accounts: rows() }); }
        if (m.op === "adopt") { const account = accountStore.adopt(m, who); return c.send(200, { ok: true, account, ...startOf(account, who), accounts: rows(), found: accountStore.found() }); }
        if (m.op === "rename") { const account = accountStore.rename(m.id, m.label, who); return c.send(200, { ok: true, account, accounts: rows() }); }
        if (m.op === "remove") return c.send(200, { ok: true, ...accountStore.remove(m.id, who), accounts: rows() });
        return c.send(400, { ok: false, error: "bad op: must be add, adopt, rename or remove" });
      } catch (e) { return c.send(e && e.code === "missing" ? 404 : 400, { ok: false, error: ownWords(e, CODES, "could not change the accounts") }); }
    });
  };
}

// POST /api/v2/logins/chrome-browsers   { ok, accounts: [{ id, state, browsers }] }: Find Chrome browsers (src/accounts/chrome-browsers.ts). It starts programs, so it needs the write
// check. The body is ignored. The audit line has no browser names.
function chromeBrowserRoutes({ chromeBrowsers, record = () => {} }) {
  return (top) => {
    const api = top.with({ onError: answerFixed("could not read the accounts") });
    api.post("/api/v2/logins/chrome-browsers", async (c) => {
      const accounts = await chromeBrowsers.check();
      const asked = accounts.filter((a) => !["skipped", "signed_out", "not_installed"].includes(a.state)).length;
      try { record({ kind: "account", what: "Asked " + asked + " Claude account" + (asked === 1 ? "" : "s") + " which Chrome browsers are connected", who: c.login, res: "ok" }); } catch { /* the audit tap must never break an answer */ }
      return c.send(200, { ok: true, accounts });
    });
  };
}

// POST /api/v2/logins/chrome-profile. Byx Desktop only: anywhere else 403 before anything of Chrome's is read (the page's postJson repeats a request after a 403, so
// every 403 comes before anything is done). Extra fields are refused; audit lines name the Byx account id only.
const CHROME_FIELDS = { list: [], save: ["folder"], forget: [], open: ["target"] };
function chromeProfileRoutes({ chromeSetup, accountStore, record = () => {} }) {
  return (top) => {
    const api = top.with({ onError: answerFixed("could not read the accounts") });
    api.post("/api/v2/logins/chrome-profile", async (c) => {
      if (!chromeSetup.offered) return c.send(403, { ok: false, code: "desktop_only", error: "Chrome setup is part of Byx Desktop." });
      const m = await c.body(2048) || {}, fields = Object.hasOwn(CHROME_FIELDS, m.op) ? CHROME_FIELDS[m.op] : null;
      if (!fields || Object.keys(m).some((k) => k !== "op" && k !== "id" && !fields.includes(k))) return c.send(400, { ok: false, code: "bad", error: "bad request" });
      const account = accountStore.list().find((a) => a.id === m.id && a.kind === "claude" && !a.route && !a.ownAccess);
      if (!account) return c.send(400, { ok: false, code: "bad", error: "no such Claude account" });
      const note = (what) => { try { record({ kind: "account", what: what + " " + account.id, who: c.login, res: "ok" }); } catch { /* the audit tap must never break an answer */ } };
      const { profiles, open } = chromeSetup;
      if (m.op === "list") { const r = profiles.list(); return c.send(200, { ok: true, ...r }); }
      if (m.op === "save") {
        let r;
        try { r = profiles.save(account.id, m.folder); } catch { return c.send(500, { ok: false, code: "not_saved" }); }
        if (!r.ok) return c.send(400, r);
        note("Saved a Chrome profile for the account");
        return c.send(200, { ok: true, name: r.match.name });
      }
      if (m.op === "forget") { try { profiles.forget(account.id); } catch { return c.send(500, { ok: false, code: "not_saved" }); } note("Removed the Chrome profile of the account"); return c.send(200, { ok: true }); }
      const target = m.target === undefined ? "open" : m.target;
      if (!["open", "extension", "signin"].includes(target)) return c.send(400, { ok: false, code: "bad", error: "bad request" });
      note("Asked to open Chrome for the account");
      return c.send(200, { ok: true, ...(await open.open(account.id, target)) });
    });
  };
}

module.exports = { createAccountStore, markInstalled, KINDS, KIND_NAME, accountRoutes, loginRoutes, chromeBrowserRoutes, chromeProfileRoutes };
