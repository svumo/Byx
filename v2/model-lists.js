"use strict";
// The model list of each account: { account, source: "tool" | "settings" | "builtin", fetchedAt, defaults[], models[] }, a model being
// { id, label, group, section: "current" | "older" | "deprecated", disabled?, why? }. bundled: true on a Codex list that is only what the program was built with (the full one could not
// be read): it is shown, but a model it lacks is not gone or refused, and it never replaces a full list.
// Read only when a client asks and the saved one is over a day old or the tool's version changed, when Refresh is pressed, or when the account has just signed in or started a
// chat and still has the built-in list or a bundled one (src/terminals/index.ts refreshModels; start() below). No timer, nothing at server start.
// The last good list is saved owner-only in <data>/model-lists.json, keyed by account id plus a one-way hash of its login, so another login in the same folder starts clean.
// An added provider has no login: its hash is of its settings (endpoint, model list address, models), so an edited one, or another one under the same id, starts clean too.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const ACC = require("../server/accounts");
const SRC = require("./model-sources");
const { writeSecretFile } = require("../server/secure-file");

const DAY = 24 * 3600 * 1000, RETRY = 10 * 60 * 1000;
const m = (id, label, group = "") => ({ id, label, group, section: "current" });
const alias = (id, label, resolves) => ({ ...m(id, label), resolves });
const BUILTIN = {
  claude: { defaults: [alias("sonnet", "Sonnet 5.5", "claude-sonnet-5-5"), alias("fable", "Fable 5.1", "claude-fable-5-1"), alias("opus", "Opus 5.5", "claude-opus-5-5"), alias("haiku", "Haiku", "claude-haiku-5-5")], models: [] },
  codex: { defaults: [m("auto", "Auto (your Codex default)")], models: [] },
  copilot: { defaults: [m("auto", "Auto")], models: [m("claude-sonnet-5.5", "Claude Sonnet 5.5", "Claude"), m("claude-opus-5.5", "Claude Opus 5.5", "Claude")] },
};

/** "claude", "codex", "copilot" or "api" (a provider, or a Claude folder routed to another endpoint). */
function kindOf(accounts, id) {
  const r = accounts.get(id); if (!r) return "claude";
  if (r.kind === "claude") return accounts.route(r.id) ? "api" : "claude";
  return r.kind;
}

function createModelLists({ file = null, dataDir = null, accounts = ACC, now = Date.now, env = process.env, home = null, providers = null, run = SRC.runTool, find = null, version = null, onUpdate = () => {}, log = () => {} } = {}) {
  let saved = {};
  if (file) { try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (j && typeof j.accounts === "object") saved = j.accounts; } catch { /* none yet */ } }
  const running = new Map(), failed = new Map();
  const homeDir = () => home || require("../src/platform/index.ts").homeDir(env) || "";
  const settingsOf = (r) => JSON.stringify([(r.terminal || {}).baseUrl, ((providers && providers.list().find((p) => p.id === r.id)) || {}).modelsUrl, r.models, r.modelList]);
  const loginOf = (id) => { let key = ""; try { const r = accounts.get(id); key = r && r.kind === "api" ? settingsOf(r) : accounts.identity(id, homeDir(), env).key; } catch { /* unknown */ } return crypto.createHash("sha256").update(id + "|" + key).digest("hex").slice(0, 24); };
  // a failed read holds back the next ones for RETRY, for the login it was read with only: a sign-in (or another login in the folder) is read at once
  const fail = (id, login) => failed.set(id, { at: now(), login });
  const heldBack = (id) => { const f = failed.get(id); return !!f && now() - f.at < RETRY && f.login === loginOf(id); };
  const signedOut = (id) => { try { const r = accounts.get(id); return !!r && r.kind !== "api" && accounts.identity(id, homeDir(), env).signedIn === false; } catch { return false; } };
  const finder = (kind) => (find ? find(kind) : require("../src/terminals/agents/" + kind + ".ts")[{ claude: "findClaude", codex: "findCodex", copilot: "findCopilot" }[kind]](env));
  const versions = new Map();
  async function versionNow(kind) {
    if (version) return version(kind);
    const hit = versions.get(kind); if (hit && now() - hit.at < 60000) return hit.v;
    let v = null; try { const bin = finder(kind); if (bin) v = await require("../src/desktop/clis.ts").versionOf(bin, kind, { env }); } catch { v = null; }
    versions.set(kind, { at: now(), v }); return v;
  }

  // the names a provider or a routed folder lists in its own settings; no model name is typed into Byx. A provider's configured models come first (the first is a new chat's default),
  // in the order of the web's accountModelList (web/src/lib/accounts.js), also over a list its address gave
  function settingsList(id) {
    const r = accounts.get(id), route = r && r.kind === "claude" ? accounts.route(id) : null;
    const hit = saved[id] && saved[id].login === loginOf(id) ? saved[id] : null;
    const own = (r && r.models) || {}, listed = hit ? hit.models.map((x) => x.id) : (r && r.modelList) || [];
    const names = route ? route.models : [own.sonnet, own.opus, own.haiku, ...listed];
    const uniq = [...new Set(names.filter((x) => typeof x === "string" && x))];
    return { account: id, source: "settings", fetchedAt: hit ? hit.fetchedAt : 0, defaults: uniq.length ? [] : [m("default", "Default")], models: uniq.map((x) => m(x, x)) };
  }

  /** The list as it is now. Never runs anything. */
  function peek(account) {
    const id = account || accounts.defaultId(), kind = kindOf(accounts, id);
    if (kind === "api") return settingsList(id);
    const hit = saved[id];
    if (hit && hit.login === loginOf(id)) return { account: id, source: "tool", fetchedAt: hit.fetchedAt, defaults: hit.defaults, models: hit.models, ...(hit.bundled ? { bundled: true } : {}) };
    const b = BUILTIN[kind] || BUILTIN.claude;
    return { account: id, source: "builtin", fetchedAt: 0, defaults: b.defaults, models: b.models };
  }

  /** The list a resume checks its pinned version against (src/terminals/bridge/model.ts resumeChoice): asOf = when the tool made it. */
  function forResume(account) {
    const list = peek(account), hit = saved[list.account];
    return list.source === "tool" ? { ...list, asOf: hit.asOf || hit.fetchedAt } : list;
  }

  async function read(id, kind, v) {
    const h = homeDir();
    if (kind === "claude") {
      const dir = accounts.configDir(id, h, env), orgId = require("../src/accounts/detect.ts").orgIdOf(accounts.terminalDir(id, h, env), { home: h });
      return SRC.claudeCatalog({ dir, orgId, version: v });
    }
    const bin = finder(kind); if (!bin) throw new Error("not installed");
    const { cleanEnv } = require("../src/terminals/env.ts");
    const e = require("../src/terminals/agents/" + kind + ".ts")[kind + "Env"](cleanEnv(env));
    e[kind === "codex" ? "CODEX_HOME" : "COPILOT_HOME"] = accounts.terminalDir(id, h, env);
    const cwd = path.join(dataDir, "model-list-cwd"); fs.mkdirSync(cwd, { recursive: true });
    const go = (args, extra = {}) => run({ bin, kind, args, env: { ...e, ...extra }, cwd });
    if (kind === "codex") {
      try { return SRC.codexModels(await go(["debug", "models"])); }
      catch { return { ...SRC.codexModels(await go(["debug", "models", "--bundled"])), bundled: true }; }      // what this Codex was built with: it can lack a newer model
    }
    return SRC.copilotModels(await go(["--no-auto-update", "help", "config"], { COPILOT_AUTO_UPDATE: "false" }));
  }

  async function readProvider(id) {
    const row = providers && providers.list().find((p) => p.id === id);
    if (!row || !row.modelsUrl) return null;      // nothing to ask: the settings are the list
    const r = await providers.test(row);
    if (!r.ok || !r.models.length) throw new Error("no models listed");
    return { defaults: [], models: r.models.map((x) => m(x, x)) };
  }

  function store(id, entry) {
    saved[id] = entry;
    if (file) { try { writeSecretFile(file, JSON.stringify({ accounts: saved }, null, 1)); } catch (e) { log("model lists: " + e.message); } }
  }

  /** Reads the list again (one run at a time per account). A failure keeps the last good list, else the built-in one. Never throws. */
  function refresh(account, v) {
    const id = account || accounts.defaultId();
    if (running.has(id)) return running.get(id);
    const kind = kindOf(accounts, id);
    const p = (async () => {
      let login = "";
      try {
        const ver = v !== undefined ? v : kind === "api" ? null : await versionNow(kind); login = loginOf(id);
        const got = kind === "api" ? await readProvider(id) : await read(id, kind, ver);
        const good = saved[id] && saved[id].login === login && !saved[id].bundled;
        if (got && got.bundled) fail(id, login); else failed.delete(id);      // the full list is tried again after RETRY, not after a day
        if (got && got.bundled && good) return { ...peek(id), failed: true };
        if (got) {
          store(id, { login, version: ver, fetchedAt: now(), defaults: got.defaults, models: got.models, ...(got.asOf ? { asOf: got.asOf } : {}), ...(got.bundled ? { bundled: true } : {}) });
          const list = peek(id); try { onUpdate(list); } catch { /* a closed socket */ }
        }
      } catch {
        fail(id, login || loginOf(id));
        if (!signedOut(id)) log("model lists: could not read the " + kind + " list of " + id);      // no error text: it may hold a path or a login. Not signed in yet: nothing to report
        return { ...peek(id), failed: true };      // on this answer only
      } finally { running.delete(id); }
      return peek(id);
    })();
    running.set(id, p); return p;
  }

  let pending = Promise.resolve();
  /** The answer at once; a stale list is read again behind it and sent through onUpdate. */
  function get(account) {
    const id = account || accounts.defaultId(), kind = kindOf(accounts, id), list = peek(id);
    if (kind !== "api" && !running.has(id) && !heldBack(id)) {
      pending = (async () => {
        const hit = saved[id] && saved[id].login === loginOf(id) ? saved[id] : null, v = await versionNow(kind);
        if (!hit || hit.bundled || now() - hit.fetchedAt > DAY || (v && hit.version !== v)) await refresh(id, v);
      })().catch(() => {});
    }
    return list;
  }

  /** A chat of the account has started: read its list when it has none of its own yet (or only a bundled one), unless it is being read or a read failed in the last RETRY.
   *  The tool is not asked for its version (a chat start runs no second CLI for it), and a list that is there is left to get(). */
  function start(account) {
    const id = account || accounts.defaultId();
    if (kindOf(accounts, id) === "api" || running.has(id) || heldBack(id)) return false;
    const hit = saved[id] && saved[id].login === loginOf(id) ? saved[id] : null;
    if (hit && !hit.bundled) return false;
    pending = refresh(id, null).catch(() => {}); return true;
  }

  return { get, start, peek, forResume, refresh, /** tests */ settled: () => pending };
}

let current = null;
/** The server's own lists (v2/index.js configures them); before that, the built-in ones. */
const configure = (o) => (current = createModelLists(o));
const use = (x) => { current = x; };
const lists = () => current || (current = createModelLists({}));

module.exports = { createModelLists, configure, use, lists, BUILTIN };
