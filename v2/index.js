"use strict";
// Wires the v2 pieces (attach model, skill discovery, usage poller, settings) into server.js with as little touching of it as possible.
// server.js calls:   const V2 = require("./v2").createV2({...});   V2.handleApi(req, res, url)   V2.handleWs(m, ctx)
//                    V2.beforeSend(s, text)   V2.onCreate(s, init)   V2.start()   V2.stop()
// `sessions` is the chat registry (sessions.js; anything with values() and an optional on() works): v2 lists the live chats from it and
// subscribes to its "settled" event itself, so server.js no longer calls V2.onSettled.
// The HTTP routes sit AFTER server.js's identity and step-up gates, and every POST also needs writeAllowed(req).
const path = require("path");
const { readBody, statusOf } = require("../http-kit");
const A = require("./attachments");
const ACC = require("../accounts");
const { discoverSkills } = require("./skills");
const { createUsagePoller, suggestSwap } = require("./usage");
const { createSettings } = require("./settings");
const { createTasks, makeWorkflowsAdapter } = require("./tasks");
const { createPush } = require("./push");
const { createBridge } = require("./terminal-bridge");
const { createQuick } = require("./quick");                    // G2: Quick change, contract in v2/quick.README.md
const { createSecurity } = require("./security");              // Security screen: audit log, lock now, panic switch

function createV2({ dataDir, home, projScan, sessions, bcast: bcastRaw, write, sendJson, writeAllowed, loadUsage, log = () => {}, usageIntervalMs = 60000, terminals = null, wf = null, pool = null, servers = null, tasksOpts = null, termAccounts, defaultAccount, pushSender = null, stepUp = null, quickOpts = null, panic = null, termGuard = null, termUsage = undefined, termLimitPct = undefined }) {
  let security = null;                                            // the Security screen's audit tap (v2/security.js), created below once readJson exists
  const bcast = (m) => { bcastRaw(m); if (security) { try { security.observe(m); } catch (e) { log("audit: " + e.message); } } };
  const store = A.createStore({ file: path.join(dataDir, "attachments.json"), log });
  const settings = createSettings({ file: path.join(dataDir, "settings.json"), log });
  let lastUsageLog = "";
  const poller = createUsagePoller({
    load: loadUsage, intervalMs: usageIntervalMs,
    onUpdate: (u) => { lastUsageLog = ""; bcast({ type: "usage_all", accounts: u.accounts, at: u.at, stale: u.stale }); },
    log: (m) => { if (m !== lastUsageLog) { lastUsageLog = m; log(m); } },          // a broken usage source is reported once, not every minute
  });
  // ---- terminal bridge and web push (lane D2, contract in v2/terminal-bridge.README.md)
  const push = createPush({ dataDir, getPrefs: (login) => settings.notifyPrefs(login), sender: pushSender, log });
  const bridge = terminals ? createBridge({ terms: terminals, dataDir, projScan, bcast, push, log, home, accounts: termAccounts, defaultAccount, guard: termGuard, usage: termUsage, limitPct: termLimitPct }) : null;
  let skillCache = { at: 0, v: [] };
  const skills = () => { if (Date.now() - skillCache.at > 10000) skillCache = { at: Date.now(), v: discoverSkills({ home, projects: projScan() }) }; return skillCache.v; };

  const win = process.platform === "win32", norm = (p) => { const r = path.resolve(String(p || "")); return win ? r.toLowerCase() : r; };
  const projectOf = (s) => {
    const c = norm(s.cwd);
    for (const p of projScan()) { const pp = norm(p.path); if (c === pp || c.startsWith(pp + path.sep)) return p.name; }
    return null;
  };
  // A chat is known by its session file once it has one, else by its live id (ids restart with the server, so the id scope moves to the file).
  const chatKeys = (s) => { if (s.file && store.get()["chat:" + s.id]) store.renameScope("chat:" + s.id, "chat:" + s.file); return [s.file, s.id].filter(Boolean); };
  const viewOf = (s) => ({ project: projectOf(s), chats: chatKeys(s) });
  const live = () => [...sessions.values()].filter((s) => s.alive && !s.term && !s.wf);   // workflow sessions get their instructions from the workflow, not from chat notes
  const sessionFor = (key) => live().find((s) => s.id === key || s.file === key) || null;
  // Accept "chat:<live id>" from the browser and store it under the session file when there is one.
  const canonScope = (scope) => { if (typeof scope === "string" && scope.startsWith("chat:")) { const s = sessionFor(scope.slice(5)); if (s && s.file) return "chat:" + s.file; } return scope; };

  // ---- change notes: running chats are told at their next pause, idle chats with the next message they send
  const pending = new Map();                       // session id -> { base: Set of what was on when the first change arrived }
  const note = (s, extra) => bcast({ type: "attach_note", chat: s.id, file: s.file || null, at: Date.now(), ...extra });
  function onAttachmentsChanged(before, after) {
    let queued = 0;
    for (const s of live()) {
      const view = viewOf(s), b = A.effectiveSet(before, view), a = A.effectiveSet(after, view);
      if (!pending.has(s.id)) { if (b.size === a.size && [...b].every((k) => a.has(k))) continue; pending.set(s.id, { base: b }); }
      const d = A.diffNotes(pending.get(s.id).base, a);
      if (!d.text) { pending.delete(s.id); note(s, { text: "", changes: [], pending: false, cancelled: true }); continue; }
      queued++; note(s, { text: d.text, changes: d.changes, pending: true });
    }
    return queued;
  }
  function takeNote(s) {
    const p = pending.get(s.id); if (!p) return null;
    pending.delete(s.id);
    const d = A.diffNotes(p.base, A.effectiveSet(store.get(), viewOf(s)));
    if (!d.text) { note(s, { text: "", changes: [], pending: false, cancelled: true }); return null; }
    note(s, { text: d.text, changes: d.changes, pending: false, delivered: true });
    return d;
  }
  const noteMessage = (d) => "[pi-web note] " + d.text + ". Treat this as current from now on; no reply needed.";
  function onSettled(s) {                          // the agent just paused: tell it now
    if (!s || s.term || s.wf || !s.alive || !pending.has(s.id)) return;
    const d = takeNote(s); if (d) write(s, { type: "prompt", message: noteMessage(d) });
  }
  function beforeSend(s, text) {                   // an idle chat hears about it together with the user's next message
    if (!text || s.running || s.term || s.wf || text.startsWith("/") || !pending.has(s.id)) return text;
    const d = takeNote(s); return d ? noteMessage(d) + "\n\n" + text : text;
  }
  // New chat: save any attachments chosen in the composer, and put what applies in front of the first prompt.
  function onCreate(s, init) {
    const text = init && init.text;
    if (!init || s.wf || init.wf) return text;
    if (Array.isArray(init.attach)) { const items = init.attach.filter(A.validItem).slice(0, 200).map((i) => ({ type: i.type, id: i.id, mode: i.mode })); if (items.length) { try { store.replaceScope("chat:" + s.id, items); } catch (e) { log("attach: " + e.message); } } }
    if (!text) return text;
    const pre = A.preamble(A.resolve(store.get(), viewOf(s)));
    return pre ? pre + "\n\n" + text : text;
  }

  // ---- HTTP
  const readJson = (req, max = 65536) => readBody(req, { limit: max });                  // rejects with code too_large (413) or bad_json (400); see http-kit.js
  const loginOf = (req) => String(req.headers["tailscale-user-login"] || "").toLowerCase();
  const needPost = (req, res) => { if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return false; } if (!writeAllowed(req)) { sendJson(res, 403, { ok: false, error: "forbidden" }); return false; } return true; };

  // ---- tasks (v2/tasks/): the server owns the work. Its own routes, ws messages and timers; see v2/tasks/README.md.
  const tasks = createTasks({ dataDir, projScan, readJson, sendJson, needPost, loginOf, bcast, terminals, workflows: wf ? makeWorkflowsAdapter(wf) : null, pool, servers, log, ...(tasksOpts || {}) });

  // ---- quick change (v2/quick.js): throwaway worktree + preview, then a PR pipeline that stops at merge-ready. Ship needs step-up (`stepUp` = server.js's STEP).
  const quick = createQuick({ dataDir, home, projects: tasks._projects, bcast, readJson, sendJson, needPost, loginOf, stepUp, defaultAccount, log, ...(quickOpts || {}) });

  security = createSecurity({ dataDir, stepUp, sendJson, needPost, readJson, loginOf, panic, log });

  async function handleApi(req, res, url) {
    const p = url.pathname, q = url.searchParams;
    if (security.matches(p)) return security.handleApi(req, res, url);
    if (tasks.matches(p)) return tasks.handleApi(req, res, url);
    if (quick.matches(p)) return quick.handleApi(req, res, url);
    try {
      if (p === "/api/v2/skills") { if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "GET only" }); return sendJson(res, 200, { ok: true, skills: skills() }); }

      // The account table (accounts.js) for the web client: id, kind, colour and which one is the default. No folders or profile names.
      if (p === "/api/v2/accounts") { if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "GET only" }); return sendJson(res, 200, { ok: true, accounts: ACC.publicList() }); }

      if (p === "/api/v2/attachments") {
        if (req.method === "GET") {
          const project = q.get("project") || null, chat = q.get("chat") || null;
          const s = chat ? sessionFor(chat) : null;
          if (s) chatKeys(s);                                  // moves chat:<live id> to chat:<file> once the file is known, before we read
          const data = store.get(), out = { ok: true, data };
          if (project || chat) {
            const chats = chat ? [...new Set([chat, ...(s ? [s.file, s.id] : [])].filter(Boolean))] : [];
            out.resolved = A.resolve(data, { project: project || (s && projectOf(s)) || null, chats });
          }
          return sendJson(res, 200, out);
        }
        if (!needPost(req, res)) return;
        const m = await readJson(req), scope = canonScope(m.scope);
        let r;
        if (Array.isArray(m.items)) r = store.replaceScope(scope, m.items);
        else r = store.setItem(scope, m.type, m.id, m.mode === undefined ? null : m.mode);
        const notified = onAttachmentsChanged(r.before, r.after);
        return sendJson(res, 200, { ok: true, scope, items: r.after[scope] || [], notified });
      }

      if (p === "/api/v2/usage") {
        if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "GET only" });
        const u = poller.get(), cur = q.get("current");
        return sendJson(res, 200, { ok: true, accounts: u.accounts, at: u.at, stale: u.stale, suggestion: cur ? suggestSwap(u.accounts, { current: cur }) : null });
      }

      if (p === "/api/v2/settings") {
        if (req.method === "GET") return sendJson(res, 200, { ok: true, settings: settings.get(loginOf(req)) });
        if (!needPost(req, res)) return;
        const r = settings.set(loginOf(req), await readJson(req, 4096));
        return sendJson(res, r.ok ? 200 : 400, r);
      }
      if (p.startsWith("/api/v2/push/")) return await push.handleApi(req, res, url, { readJson, needPost, loginOf, sendJson });   // D2
      if (bridge && (p === "/api/v2/term" || p.startsWith("/api/v2/term/"))) return await bridge.handleApi(req, res, url, { readJson, needPost, sendJson });   // D2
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
    if (bridge && bridge.handleWs(m, { reply, login, ws })) return true;      // D2: v2_term_*
    if (m.type !== "v2_sync") return false;
    const u = poller.get();
    reply({ type: "usage_all", accounts: u.accounts, at: u.at, stale: u.stale });
    reply({ type: "v2_settings", settings: settings.get(login) });
    const waiting = [];
    for (const s of live()) { const p = pending.get(s.id); if (!p) continue; const d = A.diffNotes(p.base, A.effectiveSet(store.get(), viewOf(s))); if (d.text) waiting.push({ chat: s.id, file: s.file || null, text: d.text, changes: d.changes }); }
    reply({ type: "attach_pending", pending: waiting });
    return true;
  }

  if (sessions && typeof sessions.on === "function") sessions.on("settled", "*", onSettled);   // the agent in any chat just paused

  return { handleApi, handleWs, observeEvent: (e) => security.observeEvent(e), onSettled, beforeSend, onCreate, start: () => { poller.start(); tasks.start(); quick.start(); if (bridge) bridge.start(); }, stop: () => { poller.stop(); tasks.stop(); quick.stop(); if (bridge) bridge.stop(); }, tasks, quick, push, bridge, move: (id, to, opts) => { if (!bridge) throw new Error("terminals are not available"); return bridge.move(id, to, opts); }, _store: store, _poller: poller, _pending: pending };
}

module.exports = { createV2 };
