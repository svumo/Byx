"use strict";
// Wires the v2 pieces (attach model, skill discovery, usage poller, settings) into server.js with as little touching of it as possible.
// server.js calls:   const V2 = require("./v2").createV2({...});   V2.handleApi(req, res, url)   V2.handleWs(m, ctx)
//                    V2.start()   V2.stop()
// Chats are Claude Code terminals (terminals.js, through v2/terminal-bridge.js). `piHistory` (pi-history.js) is the read-only list of the old pi chats.
// The HTTP routes sit AFTER server.js's identity and step-up gates, and every POST also needs writeAllowed(req).
const path = require("path");
const { readBody, statusOf, createRoutes, needPost: needPostKit } = require("../http-kit");
const A = require("./attachments");
const ACC = require("../accounts");
const { isInside } = require("../paths");
const { discoverSkills } = require("./skills");
const { suggestSwap } = require("../usage");
const { createSettings } = require("./settings");
const { createPrompts } = require("./prompts");
const { createTasks, makeWorkflowsAdapter } = require("./tasks");
const { createPush } = require("./push");
const { createBridge } = require("./terminal-bridge");
const { createBtw, claudeSide } = require("./btw");           // /btw side questions, contract in v2/btw.js
const { createFiles } = require("./files");
const { createQuick } = require("./quick");                    // G2: Quick change, contract in v2/quick.README.md
const { createChangelog } = require("./changelog");           // What's new page data (written by scripts/deploy.ps1)
const { createSecurity } = require("./security");              // Security screen: audit log, lock now, panic switch
const { createProviderUsage } = require("./provider-usage");   // Copilot credits and Z.ai (glm) plan and limits, for the Accounts screen
const { createClaudeMemory } = require("./claude-memory");      // Memory screen: the master Claude memory store (a git repo of notes), see v2/claude-memory.js

function createV2({ dataDir, home, projScan, bcast: bcastRaw, sendJson, writeAllowed, piHistory = null, usage = null, log = () => {}, terminals = null, liveBrowser = null, wf = null, pool = null, servers = null, customProviders = null, tasksOpts = null, termAccounts, createAccounts = undefined, defaultAccount, pushSender = null, stepUp = null, quickOpts = null, btwOpts = null, panic = null, termGuard = null, termUsage = undefined, termLimitPct = undefined, changelogFile = path.join(__dirname, "..", "changelog.json") }) {
  const changelog = createChangelog({ file: changelogFile });
  let security = null;                                            // the Security screen's audit tap (v2/security.js), created below once readJson exists
  const bcast = (m) => { bcastRaw(m); if (security) { try { security.observe(m); } catch (e) { log("audit: " + e.message); } } };
  const store = A.createStore({ file: path.join(dataDir, "attachments.json"), log });
  const settings = createSettings({ file: path.join(dataDir, "settings.json"), log });
  const prompts = createPrompts({ file: path.join(dataDir, "prompts.json"), log });
  // The one usage service (usage.js) is built by server.js and handed in, because the guard, the pool and the terminal list read the same one.
  // Without one (a test, a bare console) there are simply no numbers: no accounts, never polled, stale.
  const poller = usage || { start() {}, stop() {}, get: () => ({ accounts: [], at: 0, stale: true }), refresh: async () => ({ refreshed: false, note: "No usage service is running." }), subscribe: () => () => {} };
  let unsubUsage = null;                                      // the listener is dropped on stop(), so a closed V2 does not keep broadcasting (or keep the service holding it)
  const attachUsage = () => { if (!unsubUsage) unsubUsage = poller.subscribe((u) => bcast({ type: "usage_all", accounts: u.accounts, at: u.at, stale: u.stale, ...(u.note ? { note: u.note } : {}) })); };    // every poll (and a too-soon refresh, with its note) goes to every screen
  const detachUsage = () => { if (unsubUsage) { try { unsubUsage(); } catch { /* already gone */ } unsubUsage = null; } };
  attachUsage();
  // ---- terminal bridge and web push (lane D2, contract in v2/terminal-bridge.README.md)
  const push = createPush({ dataDir, getPrefs: (login) => settings.notifyPrefs(login), sender: pushSender, log });
  const bridge = terminals ? createBridge({ terms: terminals, dataDir, projScan, bcast, push, log, home, accounts: termAccounts, createAccounts, defaultAccount, guard: termGuard, usage: termUsage, limitPct: termLimitPct, attachments: store, piHistory }) : null;
  // /btw: a forked, tool-less headless Claude per question (v2/btw.js). Only Claude accounts (glm needs its own endpoint environment).
  const btw = terminals ? createBtw({ terminals, configDirFor: (a) => ACC.configDir(a, home), run: claudeSide({ env: process.env }), promote: bridge ? ({ id, name, text }) => bridge.startFrom(id, { name, text }) : null, log, ...(btwOpts || {}) }) : null;
  let skillCache = { at: 0, v: [] };
  const skills = () => { if (Date.now() - skillCache.at > 10000) skillCache = { at: Date.now(), v: discoverSkills({ home, projects: projScan() }) }; return skillCache.v; };

  const projectOf = (s) => {
    if (s.tchat) return s.project || null;                       // a terminal chat knows the project it was made in (its worktree's folder is not inside it)
    for (const p of projScan()) if (isInside(s.cwd, p.path)) return p.name;
    return null;
  };
  // A terminal chat (Claude Code) is known by its terminal id for good: ids survive restarts and moves, so its scope is always chat:<terminal id>.
  const chatKeys = (s) => [s.id];
  const viewOf = (s) => ({ project: projectOf(s), chats: chatKeys(s) });
  // The chats that take attachment notes: the Claude Code terminals (their notes are delivered by the terminal bridge, see v2/terminal-bridge.js).
  const allChats = () => (bridge ? bridge.chats() : []);
  const sessionFor = (key) => allChats().find((s) => s.id === key) || null;

  // ---- change notes: the terminal bridge keeps each chat's own baseline and delivers by itself
  function onAttachmentsChanged(before, after) { return bridge ? bridge.attachmentsChanged(before, after) : 0; }

  // ---- HTTP
  const readJson = (req, max = 65536) => readBody(req, { limit: max });                  // rejects with code too_large (413) or bad_json (400); see http-kit.js
  const loginOf = (req) => String(req.headers["tailscale-user-login"] || "").toLowerCase();
  const needPost = (req, res) => needPostKit(req, res, writeAllowed, sendJson);              // POST only, and writeAllowed (http-kit.js); handed to every module below

  // ---- tasks (v2/tasks/): the server owns the work. Its own routes, ws messages and timers; see v2/tasks/README.md.
  // The Files tab browses the folder the SERVER has on record for that terminal (terminals.js t.cwd); the page sends only a relative path.
  const files = createFiles({ rootOf: (id) => { const t = terminals && terminals.get ? terminals.get(id) : null; return t && typeof t.cwd === "string" ? t.cwd : null; }, log });
  const tasks = createTasks({ dataDir, projScan, readJson, sendJson, needPost, loginOf, bcast, terminals, workflows: wf ? makeWorkflowsAdapter(wf) : null, pool, servers, log, ...(tasksOpts || {}) });

  // ---- quick change (v2/quick.js): throwaway worktree + preview, then a PR pipeline that stops at merge-ready. Ship needs step-up (`stepUp` = server.js's STEP).
  const quick = createQuick({ dataDir, home, projects: tasks._projects, bcast, readJson, sendJson, needPost, loginOf, stepUp, defaultAccount, log, ...(quickOpts || {}) });

  security = createSecurity({ dataDir, stepUp, sendJson, needPost, readJson, loginOf, panic, log });

  // ---- Claude memory (v2/claude-memory.js): browse and edit the master memory store. PI_WEB_CLAUDE_MEMORY overrides the folder (default ~/claude-memory).
  const claudeMemory = createClaudeMemory({ dir: process.env.PI_WEB_CLAUDE_MEMORY || path.join(home, "claude-memory"), sendJson, needPost, readJson, loginOf, log, audit: (e) => { try { security.record(e); } catch { /* the audit tap must never break an edit */ } } });

  const api = createRoutes({ send: sendJson, needPost, onError: (res, e) => {
    const msg = String((e && e.message) || e).slice(0, 200), st = statusOf(e);
    sendJson(res, st !== 500 ? st : /^bad |must be/.test(msg) ? 400 : 500, { ok: false, error: msg });
  } });
  api.get("/api/v2/skills", (req, res) => sendJson(res, 200, { ok: true, skills: skills() }));
  // The account table (accounts.js) for the web client: id, kind, colour and which one is the default. No folders or profile names.
  api.get("/api/v2/accounts", (req, res) => sendJson(res, 200, { ok: true, accounts: ACC.publicList() }));
  api.get("/api/v2/attachments", (req, res, url) => {
    const q = url.searchParams, project = q.get("project") || null, chat = q.get("chat") || null;
    const s = chat ? sessionFor(chat) : null;
    if (s) chatKeys(s);                                  // moves chat:<live id> to chat:<file> once the file is known, before we read
    const data = store.get(), out = { ok: true, data };
    if (project || chat) {
      const chats = chat ? [...new Set([chat, ...(s ? [s.id] : [])])] : [];
      out.resolved = A.resolve(data, { project: project || (s && projectOf(s)) || null, chats });
    }
    return sendJson(res, 200, out);
  });
  api.post("/api/v2/attachments", async (req, res) => {
    const m = await readJson(req), scope = m.scope;
    let r;
    if (Array.isArray(m.items)) r = store.replaceScope(scope, m.items);
    else r = store.setItem(scope, m.type, m.id, m.mode === undefined ? null : m.mode);
    const notified = onAttachmentsChanged(r.before, r.after);
    return sendJson(res, 200, { ok: true, scope, items: r.after[scope] || [], notified });
  });
  const providers = createProviderUsage({ env: process.env });
  api.get("/api/v2/providers", async (req, res, url) => sendJson(res, 200, await providers.status(url.searchParams.get("refresh") === "1")));
  // Providers added from Settings (v2/custom-providers.js): the list never has a key in it; every change needs writeAllowed (api.post does that) and is audited.
  if (customProviders) {
    api.get("/api/v2/custom-providers", (req, res) => sendJson(res, 200, { ok: true, presets: customProviders.presets(), providers: customProviders.list() }));
    api.post("/api/v2/custom-providers", async (req, res) => {
      const m = await readJson(req, 16384) || {}, who = loginOf(req);
      try {
        if (m.op === "save") return sendJson(res, 200, { ok: true, provider: customProviders.saveProvider(m.provider, who), providers: customProviders.list() });
        if (m.op === "remove") return sendJson(res, 200, { ok: true, ...customProviders.removeProvider(m.id, who), providers: customProviders.list() });
        if (m.op === "test") return sendJson(res, 200, await customProviders.test(m.provider));
        return sendJson(res, 400, { ok: false, error: "bad op: must be save, remove or test" });
      } catch (e) { return sendJson(res, e && e.code === "missing" ? 404 : 400, { ok: false, error: e && e.code ? e.message : "could not save that provider" }); }
    });
  }
  api.get("/api/v2/usage", (req, res, url) => {
    const u = poller.get(), cur = url.searchParams.get("current");
    return sendJson(res, 200, { ok: true, accounts: u.accounts, at: u.at, stale: u.stale, suggestion: cur ? suggestSwap(u.accounts, { current: cur, threshold: u.limitPct }) : null });
  });
  // Earlier chats (pi): read-only. The list, and one chat's messages (a bounded, plain message list; see pi-history.js). "Continue in Claude Code" is the v2_term_continue ws message.
  api.get("/api/v2/pi-chats", async (req, res) => sendJson(res, 200, { ok: true, chats: piHistory ? await piHistory.list() : [] }));
  api.get(/^\/api\/v2\/pi-chats\/([^/]+)$/, async (req, res, url, pc) => {
    let id = ""; try { id = decodeURIComponent(pc[1]); } catch { return sendJson(res, 400, { ok: false, error: "bad id", code: "bad_id" }); }
    const r = piHistory ? await piHistory.read(id) : { ok: false, code: "no_such_chat", error: "no such earlier chat" };
    return sendJson(res, r.ok ? 200 : r.code === "bad_id" ? 400 : r.code === "failed" ? 500 : 404, r);
  });
  api.get("/api/v2/changelog", (req, res) => sendJson(res, 200, { ok: true, ...changelog.get() }));
  api.get("/api/v2/settings", (req, res) => sendJson(res, 200, { ok: true, settings: settings.get(loginOf(req)) }));
  api.post("/api/v2/settings", async (req, res) => { const r = settings.set(loginOf(req), await readJson(req, 65536)); return sendJson(res, r.ok ? 200 : 400, r); });
  // Custom prompts (v2/prompts.js): per login, pasted into a chat from the @ menu.
  api.get("/api/v2/prompts", (req, res) => sendJson(res, 200, { ok: true, prompts: prompts.list(loginOf(req)) }));
  api.post("/api/v2/prompts", async (req, res) => {
    const login = loginOf(req), m = await readJson(req, 65536), op = m && m.op;
    const r = op === "create" ? prompts.create(login, { title: m.title, body: m.body })
      : op === "update" ? prompts.update(login, String(m.id || ""), { ...("title" in m ? { title: m.title } : {}), ...("body" in m ? { body: m.body } : {}) })
      : op === "delete" ? prompts.remove(login, String(m.id || ""))
      : { ok: false, error: "bad op: must be create, update or delete" };
    return sendJson(res, r.ok ? 200 : r.error === "not found" ? 404 : 400, r);
  });

  async function handleApi(req, res, url) {
    const p = url.pathname;
    if (security.matches(p)) return security.handleApi(req, res, url);
    if (claudeMemory.matches(p)) return claudeMemory.handleApi(req, res, url);
    if (tasks.matches(p)) return tasks.handleApi(req, res, url);
    if (quick.matches(p)) return quick.handleApi(req, res, url);
    if (files.matches(p)) return files.handleApi(req, res, url, { sendJson });       // read-only file explorer: before the bridge, which would answer any /api/v2/term/ path
    try {
      if (p.startsWith("/api/v2/push/")) return await push.handleApi(req, res, url, { readJson, needPost, loginOf, sendJson });   // D2
      if (bridge && (p === "/api/v2/term" || p.startsWith("/api/v2/term/") || p.startsWith("/api/v2/term-images/"))) return await bridge.handleApi(req, res, url, { readJson, needPost, sendJson });   // D2
      if (await api.handle(req, res, url)) return;
      return sendJson(res, 404, { ok: false, error: "not found" });
    } catch (e) {
      const msg = String((e && e.message) || e).slice(0, 200), st = statusOf(e);
      return sendJson(res, st !== 500 ? st : /^bad |must be/.test(msg) ? 400 : 500, { ok: false, error: msg });
    }
  }

  // ---- WebSocket: "v2_sync" asks for the current state of everything pushed (usage, this person's settings, notes still waiting)
  function handleWs(m, { reply, login, ws }) {
    if (tasks.handleWs(m, { reply, login })) return true;
    if (quick.handleWs(m, { reply })) return true;                              // G2: v2_quick_sync
    if (btw && btw.handleWs(m, { reply })) return true;                        // v2_btw_*
    if (bridge && bridge.handleWs(m, { reply, login, ws })) return true;      // D2: v2_term_*
    if (liveBrowser && liveBrowser.handleWs(m, { reply, login, ws })) return true;      // the Web tab: v2_web_*
    if (m.type === "usage_refresh") {                                          // the Refresh buttons: a real poll at most once per 15 s; the answer goes to every screen as usage_all
      poller.refresh({ force: m.force === true, account: typeof m.account === "string" ? m.account : "" }).then((r) => reply({ type: "usage_refresh_result", refreshed: !!r.refreshed, note: r.note || null }), (e) => reply({ type: "usage_refresh_result", refreshed: false, note: "Refresh failed: " + String((e && e.message) || e).slice(0, 120) }));
      return true;
    }
    if (m.type !== "v2_sync") return false;
    const u = poller.get();
    reply({ type: "usage_all", accounts: u.accounts, at: u.at, stale: u.stale });
    reply({ type: "v2_settings", settings: settings.get(login) });
    const waiting = [];
    if (bridge) waiting.push(...bridge.pendingNotes());
    reply({ type: "attach_pending", pending: waiting });
    return true;
  }

  return { record: (e) => security.record(e), handleApi, handleWs, observeEvent: (e) => security.observeEvent(e), start: () => { attachUsage(); if (liveBrowser) liveBrowser.start(); poller.start(); tasks.start(); quick.start(); if (bridge) bridge.start(); }, stop: () => { detachUsage(); if (liveBrowser) liveBrowser.stop(); poller.stop(); tasks.stop(); quick.stop(); if (btw) btw.stop(); if (bridge) bridge.stop(); }, tasks, quick, push, bridge, move: (id, to, opts) => { if (!bridge) throw new Error("terminals are not available"); return bridge.move(id, to, opts); }, _store: store, _poller: poller };
}

module.exports = { createV2 };
