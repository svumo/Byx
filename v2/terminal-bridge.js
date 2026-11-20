"use strict";
// v2 terminal bridge: a structured view of the real Claude Code terminals that terminals.js already owns, over the existing /ws.
// Contract (stream items, status, ws and HTTP shapes, push): v2/terminal-bridge.README.md. terminals.js only adds a headless screen emulator (t.screen, terms.screenLines) so dialogs can be read exactly; this talks to
// it through terms.get/list/info/write/submit/create/resume/kill/copyTranscript/waitReady, the same object server.js uses.
//   - transcript: the session file Claude writes, tailed and normalised by v2/transcript.js (only while someone has the terminal open)
//   - status: from terminals.js (process, busy, needsInput) plus StopFailure, read from the same hook events file
//   - answers: the permission dialog is a numbered menu on the screen; the bridge reads the numbers there and presses the digit
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { execFile } = require("child_process");
const { createRoutes } = require("../http-kit");
const { createTail } = require("../jsonl-tail");
const { failureOf } = require("../turn-failure");
const TR = require("./transcript");
const ACC = require("../accounts");
const { norm, isInside: inside } = require("../paths");        // the one "is this path inside that folder" rule
const { checkImages } = require("../images");
const A = require("./attachments");
const { createTold } = require("./term-attach");
const OPS = require("./term-ops");
const { createAttachNotes } = require("./attach-notes");      // what each chat has been told about its attachments, and the notes it is owed
const { createRestarts } = require("./term-restarts");          // the model and mode chips
const { spendOf } = require("./term-spend");                 // tokens used and the API-equivalent cost, from the chat's items
const { loadPrices } = require("../workflow/prices");
const { createScreenNeeds } = require("./screen-needs");      // what a terminal is waiting for, read off its screen
const { answerForm, FormError } = require("./form-answer");

const ID = /^t\d{1,8}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const GUARD_HOLDS = ["pausing", "compacting", "moving"];      // usage-guard phases in which nothing may be typed into the terminal (the guard is typing /compact or moving it); "choose" waits for the person and may be chatted through
const { createMover, piHandoffText } = require("../terminal-move");
const HANDOFF_TURNS = 8, HANDOFF_READ = 120;                    // an earlier pi chat's hand-off carries its last 8 turns (read from its last 120 messages, tool steps included)
const CODES = ["no_such_terminal", "not_running", "bad_request", "busy", "no_prompt", "not_offered", "not_git", "unknown_account", "not_logged_in", "over_limit", "failed"];
class BridgeError extends Error { constructor(code, msg) { super(msg || code); this.code = code; } }
const bad = (msg, code = "bad_request") => new BridgeError(code, msg);
const HTTP = { no_such_terminal: 404, bad_request: 400, unknown_account: 400, not_git: 400, busy: 409, not_running: 409, no_prompt: 409, not_offered: 409, not_logged_in: 409, over_limit: 409 };
const IMAGE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const MAX_INITIAL_BYTES = 12 << 20, READ_CHUNK = 8 << 20, HOT_MS = 60000;

const PERM = require("../terminal-perm");
const { screenText, classify, parseDialog, pickOption } = require("./raw-dialog");     // reading a numbered menu out of the raw bytes (the "Switch model?" question)

const failBody = (f) => ({ rate_limit: "Hit its usage limit", auth: "Needs to sign in again", billing: "Has a billing problem" }[f.kind] || "The last turn failed");

const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 16);
const gitRun = (args, cwd) => new Promise((resolve, reject) => execFile("git", args, { cwd, timeout: 30000, windowsHide: true, encoding: "utf8" }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(String(stdout || "")))));

// The one rule for where a terminal may be started from a client-supplied path: the home folder, or a path inside a project pi-web itself lists. Never any other
// folder. Returns the folder to use, or null. (The new-chat screen, Continue in Claude Code and the host's POST /api/new all go through it.)
function allowedFolder({ cwd, home = "", projScan = () => [] }) {
  if (typeof cwd !== "string" || !cwd.trim()) return null;
  if (home && norm(cwd) === norm(home)) return cwd;
  if (projScan().some((p) => inside(cwd, p.path))) return path.resolve(cwd);
  return null;
}

function createBridge(o) {
  const { terms, dataDir, projScan = () => [], bcast = () => {}, push = null, log = () => {}, home = "", defaultAccount = () => "", guard = null, attachments = null, piHistory = null } = o;     // guard: terminal-guard.js, which answers a swap with reason "guard"; attachments: the v2 attach store (a new chat's ticks and what applies to it go in front of its first message)
  const PRICES = loadPrices(path.join(dataDir, "prices.json"));      // the same override file the workflow ledger reads
  const accounts = o.accounts || ACC.claudeIds(), creatable = o.createAccounts || accounts, now = o.now || Date.now, pollMs = o.pollMs || 500, interruptMs = o.interruptMs != null ? o.interruptMs : 2000, forceWaitMs = o.forceWaitMs != null ? o.forceWaitMs : interruptMs + 1500;
  const noteDelayMs = o.noteDelayMs != null ? o.noteDelayMs : 1500, noteHoldMs = o.noteHoldMs != null ? o.noteHoldMs : 6000;   // a note for a chat that just went idle waits this long, so a message the person queued goes first and carries it
  const formOpts = o.formOpts || {}, formHoldMs = o.formHoldMs != null ? o.formHoldMs : 1500;      // formOpts: pollMs / timeoutMs / typeMs of v2/form-answer.js (a test makes them tiny)
  const sn = createScreenNeeds({ terms, now, formOpts, formHoldMs, sleep, log });                  // reads Claude's question forms, plan approval and permission menus off the screen (v2/screen-needs.js)
  const modelSettleMs = o.modelSettleMs != null ? o.modelSettleMs : 1000, modelDialogMs = o.modelDialogMs != null ? o.modelDialogMs : 6000, restartStopMs = o.restartStopMs || 8000, restartReadyMs = o.restartReadyMs || 30000;
  const git = o.git || gitRun, wtRoot = o.worktreeRoot || process.env.PI_WT_ROOT || (process.platform === "win32" ? "C:\\wt" : path.join(home || process.env.HOME || ".", "wt"));
  const dirExists = o.dirExists || ((p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } });     // a test can say which folders exist
  const projectOf = (cwd) => { for (const p of projScan()) if (inside(cwd, p.path)) return p.name; return null; };

  const W = new Map();                  // terminal id -> watcher
  const told = o.told || createTold({ file: dataDir ? path.join(dataDir, "term-attach.json") : null, log });   // what each chat has been told about its attachments (v2/term-attach.js)
  let timer = null;

  // ---- watchers: one per terminal terminals.js knows about
  function watcherFor(id) {
    let w = W.get(id); if (w) return w;
    const t = terms.get(id); if (!t) return null;
    w = { id, cop: ACC.isCopilot(t.account), subs: new Set(), events: null, failure: null, permMode: null, model: "", norm: null, trFile: null, trOff: 0, partialRead: false, hotUntil: 0,
      markers: [], title: null, titleAt: 0, titleKey: "", last: null, lastStatus: undefined, lastPushKey: "", lastNeedsOpts: null, needsKey: "",
      scr: sn.newState() };                                                                                                            // scr: what the screen shows (v2/screen-needs.js)
    w.hook = (m) => { if (!m || m.type === "out") return; if (m.type === "gone") return dropWatcher(id); setImmediate(() => update(w)); };
    try { t.subs.add(w.hook); } catch {}
    W.set(id, w); return w;
  }
  function dropWatcher(id) { const w = W.get(id); if (!w) return; try { const t = terms.get(id); if (t) t.subs.delete(w.hook); } catch {} W.delete(id); }
  const send = (w, fn, msg) => { if (fn(msg) === false) w.subs.delete(fn); };
  const toSubs = (w, msg) => { for (const fn of [...w.subs]) send(w, fn, msg); };

  // hook events -> failure, permission mode, model (our own read of the events file: terminals.js keeps no failure kind)
  function readEvents(w, t) {
    if (!w.events || w.events.file !== t.eventsFile) w.events = createTail(t.eventsFile);
    const { lines, reset } = w.events.read(); if (reset) w.failure = null;
    for (const l of lines) {
      let ev; try { ev = JSON.parse(l); } catch { continue; }
      const k = ev.hook_event_name;
      if (ev.permission_mode) w.permMode = String(ev.permission_mode);
      if (k === "ModelChange") { if (ev.model) w.model = String(ev.model); }
      else if (k === "SessionStart") { w.failure = null; if (ev.model) w.model = String(ev.model); }
      else if (k === "UserPromptSubmit" || k === "Stop") w.failure = null;
      else if (k === "StopFailure") w.failure = failureOf(ev);
    }
  }

  // ---- transcript tailing (only for terminals someone has open, or asked for in the last minute)
  const hot = (w) => w.subs.size > 0 || now() < w.hotUntil;
  function readTail(w, file) {
    let st; try { st = fs.statSync(file); } catch { return null; }
    let reset = false;
    const mk = () => (w.cop ? require("./copilot-transcript") : TR).createNormalizer();
    if (w.trFile !== file || st.size < w.trOff) { w.norm = mk(); w.trFile = file; w.trOff = 0; w.partialRead = false; reset = true; }
    if (!w.norm) { w.norm = mk(); w.trOff = 0; reset = true; }
    let changed = [];
    let fd; try { fd = fs.openSync(file, "r"); } catch { return null; }
    try {
      if (w.trOff === 0 && st.size > MAX_INITIAL_BYTES) {          // a huge session: keep the newest part, from a whole line
        w.trOff = st.size - MAX_INITIAL_BYTES; w.partialRead = true;
        const b = Buffer.alloc(Math.min(1 << 20, st.size - w.trOff)); const n = fs.readSync(fd, b, 0, b.length, w.trOff); const nl = b.slice(0, n).indexOf(10);
        w.trOff += nl >= 0 ? nl + 1 : n;
      }
      for (let guard = 0; guard < 4 && w.trOff < st.size; guard++) {
        const b = Buffer.alloc(Math.min(st.size - w.trOff, READ_CHUNK)); const n = fs.readSync(fd, b, 0, b.length, w.trOff); if (!n) break;
        w.trOff += n; changed = changed.concat(w.norm.push(b.slice(0, n)));
      }
    } finally { fs.closeSync(fd); }
    return { reset, changed };
  }
  function syncTranscript(w, t) {
    if (!t.transcript) return null;
    const r = readTail(w, t.transcript); if (!r) return null;
    if (w.norm && w.norm.title) w.title = w.norm.title;
    return r;
  }
  // The title of a terminal nobody has open: look only at the start and the end of the file (ai-title lines are small).
  function scanTitle(w, t) {
    const file = t.transcript; if (!file || now() - w.titleAt < 10000) return;
    w.titleAt = now(); let st; try { st = fs.statSync(file); } catch { return; }
    const key = file + ":" + st.size; if (key === w.titleKey) return; w.titleKey = key;
    let fd; try { fd = fs.openSync(file, "r"); } catch { return; }
    try {
      const parts = [], size = st.size, span = 96 * 1024;
      const rd = (pos, len) => { const b = Buffer.alloc(len); const n = fs.readSync(fd, b, 0, len, pos); return b.slice(0, n).toString("utf8"); };
      parts.push(rd(0, Math.min(size, span))); if (size > span * 2) parts.push(rd(size - span, span));
      for (const part of parts) for (const l of part.split("\n")) if (l.includes('"ai-title"')) { try { const j = JSON.parse(l); if (j.type === "ai-title" && typeof j.aiTitle === "string" && j.aiTitle) w.title = j.aiTitle.slice(0, 120); } catch {} }
    } finally { fs.closeSync(fd); }
  }

  // ---- status and summary
  function statusOf(w, t) {
    if (!t.p) return "stopped";
    if (t.needsInput) return "needs_you";
    if (t.status === "busy") return "running";
    if (t.status === "starting") return "starting";
    return w.failure ? "failed" : "idle";
  }
  // ---- the screen: Claude's question forms, plan approval and permission menus are read off the emulator's rows by v2/screen-needs.js (`sn`, created above)
  function summaryOf(w, t) {
    const i = terms.info(t), status = statusOf(w, t);
    const rec = told.get(t.id);                                               // the project a chat was made in is kept with it: a worktree's folder is not inside the project
    return { id: t.id, name: i.name, cwd: i.cwd, project: rec ? rec.project : projectOf(i.cwd), account: i.account || "", model: i.model || w.model || "", permissionMode: w.permMode || i.permissionMode, source: i.source, workflow: i.wf || null, status,
      needs: status === "needs_you" ? sn.needsOf(w, t) : null, failure: status === "failed" ? w.failure : null, live: !!i.live, pid: i.pid || null, turns: i.turns || 0, sid: i.sid || null,
      title: w.title || null, createdAt: i.createdAt, lastActiveAt: i.lastActiveAt || null, exitCode: i.exitCode == null ? null : i.exitCode, outside: i.outside || null };
  }

  // Recompute one terminal; tell whoever needs to know (subscribers, everyone for the compact state, web push).
  function update(w) {
    const t = terms.get(w.id); if (!t) return dropWatcher(w.id);
    readEvents(w, t);
    try { sn.scan(w, t); } catch (e) { log("terminal bridge: " + w.id + ": screen: " + e.message); }
    let items = [];
    if (hot(w)) {
      const r = syncTranscript(w, t);
      if (r && w.subs.size) { if (r.reset) { const snap = snapshotOf(w, 300); toSubs(w, { type: "v2_term_snapshot", id: w.id, summary: summaryOf(w, t), ...snap }); } else items = r.changed; }
    } else { if (w.norm) { w.norm = null; w.trFile = null; w.trOff = 0; } scanTitle(w, t); }
    if (items.length && w.subs.size) toSubs(w, { type: "v2_term_items", id: w.id, upserts: items, stats: statsOf(w) });
    const s = summaryOf(w, t), json = JSON.stringify(s);
    if (notes.owes(w.id)) {
      try { notes.deliver(t, s.status, { send: (text) => serial(t.id, () => terms.submit(t.id, text)), onSent: () => { w.quiet = { turn: (t.turns || 0) + 1, until: now() + notes.QUIET_MS }; setImmediate(() => update(w)); } }); }
      catch (e) { log("terminal bridge: " + w.id + ": attachment note: " + e.message); }
    }
    if (json === w.last) return;
    const prev = w.last ? JSON.parse(w.last) : null; w.last = json;
    toSubs(w, { type: "v2_term_status", id: w.id, summary: s });
    if (!prev || prev.status !== s.status || prev.name !== s.name || prev.project !== s.project || (prev.needs && prev.needs.at) !== (s.needs && s.needs.at) || (prev.failure && prev.failure.at) !== (s.failure && s.failure.at))
      bcast({ type: "v2_term_state", id: s.id, status: s.status, needs: s.needs, failure: s.failure, name: s.name, project: s.project });
    if (prev) pushFor(w, prev, s);
  }
  function pushFor(w, prev, s) {                  // the first look at a terminal (server start) never notifies
    if (w.quiet && (now() > w.quiet.until || s.turns > w.quiet.turn)) w.quiet = null;     // the note's turn did not happen as expected: the silence ends, a real "finished" is never dropped later
    if (!push) return;
    const name = s.name || s.project || s.id, acct = s.account ? " (" + s.account + ")" : "";
    const go = (n) => { try { Promise.resolve(push.notify(n)).catch((e) => log("terminal bridge: push failed: " + e.message)); } catch (e) { log("terminal bridge: push failed: " + e.message); } };
    if (s.status === "needs_you" && (prev.status !== "needs_you" || (prev.needs && prev.needs.at) !== s.needs.at))
      go({ kind: "needs_you", title: name + acct, body: s.needs.kind === "question" ? "Has a question for you" : "Needs your approval", tag: s.id + ":needs:" + s.needs.at });
    else if (s.status === "failed" && (prev.status !== "failed" || (prev.failure && prev.failure.at) !== s.failure.at))
      go({ kind: "failed", title: name + acct, body: failBody(s.failure), tag: s.id + ":failed:" + s.failure.at });
    else if (s.status === "idle" && prev.status === "running") {
      // The turn that only answered an attachment note: nothing to tell the person. Only when that really was the turn that just ended (its prompt is the note).
      if (w.quiet && s.turns === w.quiet.turn) { const t = terms.get(w.id), mine = !!t && /^\[pi-web note\]/.test(String(t.lastPrompt || "")); w.quiet = null; if (mine) return; }
      go({ kind: "finished", title: name + acct, body: "Finished its turn", tag: s.id + ":finished:" + s.turns });
    }
  }
  function tick() {
    const ids = new Set(); for (const i of terms.list()) { ids.add(i.id); watcherFor(i.id); }
    for (const id of [...W.keys()]) if (!ids.has(id)) dropWatcher(id);
    if (ids.size) notes.forget(ids);                                    // a removed terminal takes its record with it
    for (const w of W.values()) { try { update(w); } catch (e) { log("terminal bridge: " + w.id + ": " + e.message); } }
  }
  function start() { if (timer) return; notes.seed(); tick(); timer = setInterval(tick, pollMs); if (timer.unref) timer.unref(); }
  function stop() { if (timer) clearInterval(timer); timer = null; for (const id of [...W.keys()]) dropWatcher(id); }

  // ---- snapshots
  // What the header and the Context tab show about a chat: the context window, and what the whole session has used and would cost at API prices.
  function statsOf(w) {
    const all = TR.mergeMarkers(w.norm ? w.norm.items() : [], w.markers);
    const ctx = w.cop && w.norm && w.norm.usage ? w.norm.usage() : TR.contextStats(all);
    return { ...ctx, ...(w.cop ? {} : { spend: spendOf(all, PRICES) }), title: w.title || null, partial: w.partialRead };
  }
  function snapshotOf(w, limit) {
    const t = terms.get(w.id); if (t) syncTranscript(w, t);
    const all = TR.mergeMarkers(w.norm ? w.norm.items() : [], w.markers), snap = TR.snapshot(all, limit);
    return { items: snap.items, truncatedBefore: snap.truncatedBefore, stats: statsOf(w) };
  }
  function snapshot(id, limit) {
    const w = watcherFor(id); if (!w) throw bad("no such terminal", "no_such_terminal");
    w.hotUntil = now() + HOT_MS; update(w);
    const t = terms.get(id), snap = snapshotOf(w, limit);
    return { summary: summaryOf(w, t), ...snap };
  }
  function summaries() { tick(); return [...W.values()].map((w) => w.last && JSON.parse(w.last)).filter(Boolean); }
  async function accountRows() { try { return await terms.accounts(); } catch { return accounts.map((name) => ({ name })); } }

  // ---- operations. Each returns the ws reply (without rid) or throws a BridgeError.
  const need = (id, { running = false } = {}) => {
    if (typeof id !== "string" || !ID.test(id)) throw bad("a terminal id is required");
    const t = terms.get(id); if (!t) throw bad("no such terminal", "no_such_terminal");
    if (running && !t.p) throw bad("terminal is not running", "not_running");
    return { t, w: watcherFor(id) };
  };
  function checkedImages(images) { try { return checkImages(images); } catch (e) { throw bad(e.message); } }       // the one image rule (images.js)
  function saveImages(id, images, already) {
    const checked = already || checkedImages(images);
    const dir = path.join(dataDir, "term-images"), out = [];
    try {
      for (const im of checked) {
        fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, id + "-" + now() + "-" + crypto.randomBytes(3).toString("hex") + "." + IMAGE_TYPES[im.mimeType]); fs.writeFileSync(f, im.buf); out.push(f);
      }
    } catch (e) { for (const f of out) { try { fs.unlinkSync(f); } catch { /* already gone */ } } throw bad("could not save the images: " + String((e && e.message) || e).slice(0, 200), "failed"); }
    return out;
  }
  const withImages = (files, text) => (files.map((f) => "[image: " + f + "]").join("\n") + (files.length && text ? "\n" : "") + text).trim();   // Claude reads the files from disk: the prompt names them

  // ---- attachments for a running chat: v2/attach-notes.js owns what each chat has been told and the notes it is owed. The bridge keeps what every writer into a terminal
  // shares: one paste at a time per terminal, in the order they were asked for (notes, messages and first messages all go through serial()).
  const typingQuietMs = o.typingQuietMs != null ? o.typingQuietMs : 8000;        // after the person's last keystroke in the raw Terminal tab (terminals.js write({ person }) stamps t.lastInputAt)
  const lockTail = new Map();           // terminal id -> the last queued submit
  const serial = (id, fn) => { const run = (lockTail.get(id) || Promise.resolve()).catch(() => {}).then(fn); const tail = run.catch(() => {}); lockTail.set(id, tail); tail.then(() => { if (lockTail.get(id) === tail) lockTail.delete(id); }); return run; };
  const hasConversation = (t) => (t.turns || 0) > 0 || hasTranscript(t);
  const notes = createAttachNotes({ terms, attachments, told, bcast, log, now, projectOf, hasConversation, typingQuietMs, noteDelayMs,
    blocked: (t) => { const gp = t.guard && t.guard.phase; return restarts.busy(t.id) || mover.busy(t.id) || lockTail.has(t.id) || GUARD_HOLDS.includes(gp) || gp === "choose"; } });     // something else is typing into the terminal, or the usage guard is working on it
  const { isChat, chats, attachmentsChanged, pendingNotes } = notes;

  async function opSend(m) {
    const { t, w } = need(m.id, { running: true });
    if (restarts.busy(t.id)) throw bad("the terminal is changing its model or mode; try again in a moment", "busy");
    if (mover.busy(t.id)) throw bad("the terminal is being moved to another account; try again in a moment", "busy");
    const gp = t.guard && t.guard.phase; if (GUARD_HOLDS.includes(gp)) throw bad("the usage guard is " + (gp === "moving" ? "moving this terminal to another account" : gp === "pausing" ? "waiting for the current turn to end" : "compacting the conversation") + "; try again in a moment", "busy");
    if (t.needsInput) throw bad("answer the open question first", "busy");
    const text = typeof m.text === "string" ? m.text : "";
    if (text.length > 100000) throw bad("message too large");
    const files = saveImages(t.id, m.images);
    const body = withImages(files, text);
    if (!body) throw bad("empty message");
    w.quiet = null;                                                      // a message of the person's own: the next finished turn is theirs to hear about
    const out = notes.forSend(t, text, body);                            // what the chat is owed goes in front (v2/attach-notes.js)
    let interrupted = false;
    try {
      await serial(t.id, async () => {
        // force ("Send now"): the message must reach Claude now, so a turn in progress is interrupted first. One Escape, only while the terminal is working (a second Escape
        // opens Claude Code's rewind menu), inside serial() so it cannot land in the middle of another writer's paste. An open prompt was refused above: Escape would answer it with a denial.
        if (m.force === true && t.status === "busy") {
          interrupted = true;
          terms.interrupt(t.id, { person: true, settleMs: interruptMs, onSettled: () => update(w) });
          for (const end = now() + forceWaitMs; t.status === "busy" && now() < end;) await sleep(40);       // Esc fires no Stop hook: terminals.js marks the turn finished after settleMs
          if (t.status === "busy") throw bad("Claude did not stop in time (a long tool may still be running); the message was not sent", "busy");
        }
        if (terms.takeInterrupted(t.id)) { terms.write(t.id, "\x15"); await sleep(150); }   // Claude Code puts a prompt that was stopped before it answered back into the input box: clear it (Ctrl+U) or the new message is glued onto the old one
        await terms.submit(t.id, out.full);
      });
    } catch (e) { out.failed(); throw e; }
    out.sent();
    setImmediate(() => update(w)); return { op: "send", ...(out.noted ? { noted: true } : {}), ...(interrupted ? { interrupted: true } : {}) };
  }
  // A picture pasted into the raw Terminal tab: save it and hand back the paths. The PAGE then types "[image: <path>] " into the terminal (no Enter), so it stays a
  // draft the person sends themselves. Not a message: nothing is submitted, no change notes are delivered, and it works while a prompt is open (it is the person typing).
  function opAttachImage(m) {
    const { t } = need(m.id, { running: true });
    const checked = checkedImages(m.images); if (!checked.length) throw bad("no image");
    return { op: "attach_image", paths: saveImages(t.id, null, checked) };
  }
  function opInterrupt(m) {
    const { t, w } = need(m.id, { running: true });
    if (restarts.busy(t.id)) throw bad("the terminal is changing its model or mode; try again in a moment", "busy");
    w.quiet = null;
    terms.interrupt(t.id, { person: true, settleMs: interruptMs, onSettled: () => update(w) });          // Esc fires no Stop hook: terminals.js marks the turn finished, then we look again
    return { op: "interrupt" };
  }
  // The "form" answer: Claude's AskUserQuestion, filled in key by key (v2/form-answer.js). The questions are the server's own (the transcript's, or the one page on the
  // screen), never the page's: the page only says which options it picked.
  async function answerFormOp(t, w, m) {
    const s = w.scr; if (s.busy) throw bad("this form is already being filled in", "busy");
    const sd = sn.page(t);
    if (!sd || sd.kind !== "question") throw bad("the question is not on the screen (answer it in the terminal)", "no_prompt");
    let questions, submit = true;
    if (m.page === true) { questions = [{ question: sd.question, multiSelect: sd.multi, options: sd.options.filter((o) => !o.other && !o.chat).map((o) => ({ label: o.label })) }]; submit = false; }
    else { questions = sn.questionsOf(w) || s.form; if (!questions) throw bad("Claude's questions are not known yet; answer in the Terminal tab", "no_prompt"); }
    const answers = (Array.isArray(m.answers) ? m.answers : []).slice(0, 4).map((a) => ({ picks: Array.isArray(a && a.picks) ? a.picks.map(Number) : [], other: typeof (a && a.other) === "string" ? a.other : "" }));
    const io = sn.ioFor(t);
    s.busy = true;
    try { const r = await answerForm(io, { questions, answers, submit }, formOpts); sn.answered(w, t); terms.clearNeeds(t.id); setImmediate(() => update(w)); return { op: "answer", submitted: r.submitted }; }
    catch (e) { if (e instanceof FormError) throw bad(e.message, e.code === "bad_answer" ? "bad_request" : "no_prompt"); throw e; }
    finally { s.busy = false; }
  }
  async function opAnswer(m) {
    const { t, w } = need(m.id, { running: true });
    if (restarts.busy(t.id)) throw bad("the terminal is changing its model or mode; try again in a moment", "busy");
    if (!t.needsInput) throw bad("nothing is waiting for an answer", "no_prompt");
    const choice = String(m.choice || ""); if (!["allow_once", "allow_task", "deny", "option", "form"].includes(choice)) throw bad("choice must be allow_once, allow_task, deny, option or form");
    if (choice === "form") return answerFormOp(t, w, m);
    const held = typeof terms.permRequest === "function" ? terms.permRequest(t.id) : null;
    if (held) {                                                         // held by the PermissionRequest hook: the answer goes back through the hook, not the keyboard
      const opts = PERM.optionsOf(held), opt = choice === "option" ? opts.find((o) => o.n === (m.n | 0)) : opts.find((o) => o.choice === choice);
      if (!opt) throw bad(choice === "option" ? "that option is not offered" : "this prompt does not offer " + choice, "not_offered");
      if (!terms.answerPermission(t.id, { via: opt.via, message: typeof m.note === "string" ? m.note.slice(0, 2000) : undefined })) throw bad("that prompt is no longer waiting", "no_prompt");
      sn.answered(w, t); setImmediate(() => update(w)); return { op: "answer", n: opt.n };
    }
    const dialog = sn.dialogOf(w, t);
    if (!dialog) throw bad("the question is not on the screen (answer it in the terminal)", "no_prompt");
    const opt = pickOption(dialog, choice, m.n | 0); if (!opt) throw bad(choice === "option" ? "that option is not on the screen" : "this prompt does not offer " + choice, "not_offered");
    // Copilot: a digit on an accept row answers at once; on a "No, and tell Copilot..." row it only moves the cursor and Enter opens a feedback box, so a refusal is Esc (research #113, not yet exercised end to end).
    terms.write(t.id, w.cop && choice === "deny" ? "\x1b" : String(opt.n)); sn.answered(w, t); setImmediate(() => update(w)); return { op: "answer", n: opt.n };
  }
  function cwdFor(m) {
    if (m.project != null && m.project !== "") { if (m.project === "~") return home; const p = projScan().find((x) => x.name === m.project); if (!p) throw bad("unknown project"); return p.path; }
    if (typeof m.cwd === "string" && m.cwd) {                         // never an arbitrary path: the home folder or inside a project pi-web itself lists
      const ok = allowedFolder({ cwd: m.cwd, home, projScan });
      if (!ok) throw bad("that folder is not a registered project");
      return ok;
    }
    throw bad("a project or folder is required");
  }
  async function makeWorktree(cwd, spec) {
    let top; try { top = (await git(["rev-parse", "--show-toplevel"], cwd)).trim(); } catch { throw bad("that folder is not a git repository", "not_git"); }
    const want = spec && typeof spec === "object" ? spec.name : "", base = slug(want) || crypto.randomBytes(3).toString("hex");
    let short = base, n = 1; while (fs.existsSync(path.join(wtRoot, short))) short = base + "-" + ++n;
    const dest = path.join(wtRoot, short);
    try { fs.mkdirSync(wtRoot, { recursive: true }); await git(["worktree", "add", "-b", "pi/" + short, dest], top); } catch (e) { throw bad("could not make the worktree: " + String((e && (e.stderr || e.message)) || e).trim().slice(0, 200), "failed"); }
    const rel = path.relative(top, cwd); return { cwd: rel && !rel.startsWith("..") ? path.join(dest, rel) : dest, branch: "pi/" + short, dir: dest, top };
  }
  // A create that fails part-way leaves nothing behind: the image files, the terminal (removed, not just killed), its attachment ticks and the worktree with its branch.
  async function undoCreate({ t, wt, files }) {
    for (const f of files || []) { try { fs.unlinkSync(f); } catch { /* already gone */ } }
    if (t) { try { if (typeof terms.remove === "function") terms.remove(t.id); else terms.kill(t.id); } catch (e) { log("terminal bridge: could not remove " + t.id + ": " + e.message); } if (attachments) { try { attachments.replaceScope("chat:" + t.id, []); } catch { /* nothing to undo */ } } }
    if (wt) { try { await git(["worktree", "remove", "--force", wt.dir], wt.top); } catch (e) { log("terminal bridge: could not remove the worktree " + wt.dir + ": " + String((e && (e.stderr || e.message)) || e).trim().slice(0, 150)); } try { await git(["branch", "-D", wt.branch], wt.top); } catch { /* the branch may not exist */ } }
  }
  async function opCreate(m) {
    const account = m.account ? String(m.account) : defaultAccount() || ""; if (account && !creatable.includes(account)) throw bad("unknown account", "unknown_account");
    const text = typeof m.text === "string" ? m.text.slice(0, 100000) : "";
    const checked = checkedImages(m.images);                         // refused before anything (a worktree, a terminal) exists
    const attach = Array.isArray(m.attach) ? m.attach.filter(A.validItem).slice(0, 200).map((i) => ({ type: i.type, id: i.id, mode: i.mode })) : [];
    let cwd = cwdFor(m), wt = null, t = null, files = []; const project = projectOf(cwd);
    // The images go to disk first (named "new-..." as the terminal has no id yet): a disk failure then costs nothing but the files.
    files = saveImages("new", null, checked);
    try {
      if (m.worktree) { wt = await makeWorktree(cwd, m.worktree); cwd = wt.cwd; }
      try { t = terms.create({ cwd, name: m.name ? String(m.name).slice(0, 60) : m.project && m.project !== "~" ? String(m.project) : undefined, model: m.model, permissionMode: m.permissionMode || "default", account, source: "ui" }); }
      catch (e) { throw bad(String((e && e.message) || e).slice(0, 300), e && e.noRetry ? "bad_request" : "failed"); }
      log("terminal bridge: new " + t.id + " " + cwd + (wt ? " (worktree " + wt.branch + ")" : ""));
      // This chat's own ticks, always written (an empty list too): a terminal id that is reused after a removal must not inherit the old chat's ticks.
      if (attachments) { try { attachments.replaceScope("chat:" + t.id, attach); } catch (e) { throw bad("could not save the attachments: " + String((e && e.message) || e).slice(0, 200), "failed"); } }
    } catch (e) { await undoCreate({ t, wt, files }); throw e; }
    // The first message: what is attached in front, then the image paths, then the text (v2/attach-notes.js decides what goes in front and what the chat is recorded as told).
    const nc = notes.forNewChat(t, { project, text, files }), pre = nc.pre;
    const body = withImages(files, text), first = body && pre ? pre + "\n\n" + body : body;
    if (first.trim()) serial(t.id, () => terms.waitReady(t).then(() => terms.submit(t.id, first))).catch((e) => { nc.failed(); log("terminal bridge: " + t.id + ": first message not sent: " + String((e && e.message) || e).slice(0, 200)); });
    const w = watcherFor(t.id); update(w);
    return { type: "v2_term_created", terminal: JSON.parse(w.last), worktree: wt ? { branch: wt.branch, dir: wt.dir } : null };
  }
  // "Continue in Claude Code" on an earlier pi chat (pi-history.js): a NEW terminal that starts with a hand-off note built from the last turns of the old chat.
  // The folder is the chat's own only when cwdFor accepts it (home, or inside a project pi-web lists, and it still exists); otherwise the home folder, and the note says so.
  // The account is the one asked for, else the chat's last account when it is creatable and signed in, else the usual default. Answers like a create (v2_term_created).
  async function opContinue(m) {
    if (!piHistory) throw bad("earlier chats are not available on this server");
    const r = await piHistory.read(String(m.piId == null ? "" : m.piId), { messages: HANDOFF_READ });
    if (!r.ok) throw bad(r.error || "no such earlier chat", r.code === "bad_id" ? "bad_request" : "failed");
    const chat = r.chat;
    let cwd = "", fellBack = false;
    try { cwd = cwdFor({ cwd: chat.cwd }); if (!dirExists(cwd)) throw new Error("gone"); } catch { cwd = home; fellBack = true; }
    if (!cwd) throw bad("there is no folder to start the terminal in", "failed");
    let account = m.account ? String(m.account) : "";
    if (!account && chat.account && creatable.includes(chat.account)) { const rows = await accountRows(); const row = rows.find((x) => x && x.name === chat.account); if (!row || row.loggedIn !== false) account = chat.account; }
    const text = piHandoffText(chat, { n: HANDOFF_TURNS, fellBack });
    const out = await opCreate({ cwd, account, name: String(chat.name || "Earlier chat").slice(0, 60), text, permissionMode: "default" });
    return { ...out, handoff: { from: chat.id, turns: HANDOFF_TURNS, folderFellBack: fellBack, cwd: chat.cwd || "" } };
  }
  // A new chat from an existing terminal (a /btw side answer, v2/btw.js): the same folder when cwdFor accepts it (else home) and the same account when it is creatable.
  async function startFrom(id, { name, text } = {}) {
    const t = terms.get(String(id)); if (!t) throw bad("no such terminal");
    let cwd; try { cwd = cwdFor({ cwd: t.cwd }); if (!dirExists(cwd)) throw new Error("gone"); } catch { cwd = home; }
    const account = t.account && creatable.includes(t.account) ? t.account : "";
    return opCreate({ cwd, account, name: String(name || "Side chat").slice(0, 60), text: String(text || ""), permissionMode: "default" });
  }
  // The same request id for the same earlier chat starts ONE terminal: a retry (a lost answer, a second click, a reconnect) gets the first answer back.
  // A request that failed is forgotten at once, so trying again works. Entries live five minutes.
  const continuing = new Map();                                     // "<earlier chat id>|<request id>" -> { at, p }
  function continueOnce(m) {
    if (m.rid == null || m.rid === "") return opContinue(m);
    const k = String(m.piId) + "|" + String(m.rid).slice(0, 80), t = now();
    for (const [kk, v] of continuing) if (t - v.at > 300000) continuing.delete(kk);
    const hit = continuing.get(k); if (hit) return hit.p;
    const p = opContinue(m); continuing.set(k, { at: t, p }); p.catch(() => continuing.delete(k));
    return p;
  }
  function opResume(m) { const { t } = need(m.id); try { terms.resume(t.id); } catch (e) { throw bad(String((e && e.message) || e).slice(0, 300), "failed"); } return { op: "resume" }; }
  function opStop(m) { const { t } = need(m.id); terms.kill(t.id); return { op: "stop" }; }

  // ---- the model and mode chips: v2/term-restarts.js. A model is typed into the idle TUI as /model, a mode restarts the terminal with a new launch flag.
  const hasTranscript = (t) => { try { return !!t.transcript && fs.existsSync(t.transcript); } catch { return false; } };
  const restarts = createRestarts({ terms, bad, sleep, log, moving: (id) => mover.busy(id), guardHolds: GUARD_HOLDS, hasTranscript, update: (w) => update(w), modelSettleMs, modelDialogMs, restartStopMs, restartReadyMs });
  async function opModel(m) { const { t, w } = need(m.id, { running: true }); return restarts.model(t, w, m, statusOf(w, t)); }
  async function opMode(m) { const { t, w } = need(m.id); return restarts.mode(t, w, m, statusOf(w, t)); }

  // ---- account swap: the work is terminal-move.js; this adds the transcript view (marker, hand-off text) and the HTTP error codes
  const mover = createMover({ terms, accounts, usage: o.usage, limitPct: o.limitPct, bcast, log, now, hooks: {
    beforeCopy(id) { const t = terms.get(id), w = watcherFor(id); if (t && w && !hot(w)) { w.hotUntil = now() + HOT_MS; syncTranscript(w, t); } },
    handoffSource(id) {                                                 // the first request, the last turns and the files touched (a Claude/Copilot swap writes its hand-off from these)
      const w = W.get(id), items = w && w.norm ? w.norm.items().filter((i) => i.type === "message" && !i.sidechain) : [];
      const text = (it) => it.blocks.filter((b) => b.type === "text").map((b) => b.text).join(" ").replace(/\s+/g, " ").trim();
      const turns = items.map((it) => ({ who: it.role === "user" ? "You asked" : "Assistant replied", text: text(it) })).filter((x) => x.text);
      const first = (items.find((i) => i.role === "user") || null), files = [];
      for (const it of items) for (const b of it.blocks) if (b.type === "tool_use" && /^(write|edit|multiedit|notebookedit|create|apply_patch|str_replace\w*)$/i.test(String(b.name || "")) && b.input) { const f = b.input.file_path || b.input.path || b.input.filePath; if (typeof f === "string" && f) files.push(f); }
      return { first: first ? text(first) : "", recent: turns.slice(-6), files };
    },
    handoffInfo(id) {                                                   // the last request and the last reply, from the transcript this bridge already tails
      const w = W.get(id), items = w && w.norm ? w.norm.items().filter((i) => i.type === "message" && !i.sidechain) : [];
      const last = (role) => { for (let i = items.length - 1; i >= 0; i--) if (items[i].role === role) { const x = items[i].blocks.find((b) => b.type === "text"); if (x) return x.text; } return ""; };
      return { ask: last("user"), said: last("assistant") };
    },
    marker(tid, mk) { const mw = watcherFor(tid); if (!mw) return; mw.markers.push(mk); if (mw.subs.size) toSubs(mw, { type: "v2_term_items", id: tid, upserts: [mk] }); },
    changed(id) { const w = watcherFor(id); if (w) update(w); },
    handedOff(from, to) { notes.handedOff(from, to); },                 // the hand-off made a NEW terminal id: its chat keeps the ticks of the old one (v2/attach-notes.js)
  } });
  const MOVE_CODE = { same_account: "bad_request", resume_failed: "failed" };
  const asBridge = (e) => { if (e instanceof BridgeError) return e; const c = MOVE_CODE[e && e.code] || (e && e.code); return new BridgeError(CODES.includes(c) ? c : "failed", String((e && e.message) || e)); };
  async function swap(id, to, { reason = "user", ...rest } = {}) {
    need(id);
    try { const r = await mover.move(id, to, { reason, ...rest }); notes.hold(r && r.id ? r.id : id, noteHoldMs); return r; }   // the carry-on prompt goes in right after the move: no attachment note types into the terminal meanwhile
    catch (e) { throw asBridge(e); }
  }

  // ---- ws. ctx = { reply, login, ws? }; a request's rid is echoed on every direct reply.
  const sockets = new WeakSet();
  function dropReply(reply) { for (const w of W.values()) w.subs.delete(reply); }
  // Synchronous answer to "is this mine?" (server.js needs it at once); the work itself is async.
  function handleWs(m, ctx) {
    if (!m || typeof m.type !== "string" || !m.type.startsWith("v2_term_")) return false;
    runWs(m, ctx).catch((e) => log("terminal bridge: " + String((e && e.message) || e)));
    return true;
  }
  async function runWs(m, ctx) {
    const { reply } = ctx, rid = m.rid !== undefined ? { rid: m.rid } : {}, out = (o) => reply({ ...o, ...rid });
    const op = m.type.slice(8);
    if (ctx.ws && typeof ctx.ws.on === "function" && !sockets.has(ctx.ws)) { sockets.add(ctx.ws); ctx.ws.on("close", () => dropReply(reply)); }
    const status = (id) => { const w = W.get(id); if (w) { update(w); const t = terms.get(id); if (t) out({ type: "v2_term_status", id, summary: summaryOf(w, t) }); } };
    try {
      switch (op) {
        case "list": out({ type: "v2_term_list", terminals: summaries(), accounts: await accountRows() }); break;
        case "open": {
          const { w } = need(m.id), snap = snapshot(m.id, m.limit); w.subs.add(reply);
          out({ type: "v2_term_snapshot", id: m.id, ...snap }); break;
        }
        case "close": { const w = W.get(m.id); if (w) { w.subs.delete(reply); w.hotUntil = now() + HOT_MS; } break; }
        case "send": { const r = await opSend(m); out({ type: "v2_term_ack", id: m.id, ...r }); break; }
        case "attach_image": { const r = opAttachImage(m); out({ type: "v2_term_ack", id: m.id, ...r }); break; }
        case "interrupt": { const r = opInterrupt(m); out({ type: "v2_term_ack", id: m.id, ...r }); break; }
        case "answer": { const r = await opAnswer(m); out({ type: "v2_term_ack", id: m.id, ...r }); break; }
        case "create": out({ ...(await opCreate(m)) }); break;
        case "continue": out({ ...(await continueOnce(m)) }); break;
        case "resume": { const r = opResume(m); out({ type: "v2_term_ack", id: m.id, ...r }); status(m.id); break; }
        case "stop": { const r = opStop(m); out({ type: "v2_term_ack", id: m.id, ...r }); status(m.id); break; }
        case "model": { const r = await opModel(m); out({ type: "v2_term_ack", id: m.id, ...r }); status(m.id); break; }
        case "mode": { const r = await opMode(m); out({ type: "v2_term_ack", id: m.id, ...r }); status(m.id); break; }
        default: throw bad("unknown message " + m.type);
      }
    } catch (e) {
      const code = e instanceof BridgeError && CODES.includes(e.code) ? e.code : "failed";
      out({ type: "v2_term_error", id: typeof m.id === "string" ? m.id : undefined, op, error: String((e && e.message) || e).slice(0, 300), code });
    }
  }

  // ---- HTTP (mounted by v2/index.js under /api/v2/term*, after the gates; the POST needs writeAllowed)
  const api = createRoutes();                                    // the helpers (sendJson, needPost, readJson) arrive with each call, as ctx
  api.get("/api/v2/term", async (req, res, url, m, { sendJson }) => sendJson(res, 200, { ok: true, terminals: summaries(), accounts: await accountRows() }));
  // A chat image the person attached: only a name saveImages could have made (the id, a time, six hex digits, an image extension), read from the one term-images folder.
  api.get(/^\/api\/v2\/term-images\/([A-Za-z0-9]+-\d+-[0-9a-f]{6}\.(png|jpg|webp|gif))$/, (req, res, url, m, { sendJson }) => {
    const f = path.join(dataDir, "term-images", m[1]), type = Object.keys(IMAGE_TYPES).find((k) => IMAGE_TYPES[k] === m[2]);
    let buf; try { buf = fs.readFileSync(f); } catch { return sendJson(res, 404, { ok: false, error: "no such image" }); }
    res.statusCode = 200; res.setHeader("Content-Type", type); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Content-Security-Policy", "sandbox"); res.setHeader("Cache-Control", "private, max-age=3600");
    return res.end(buf);
  });
  api.get(/^\/api\/v2\/term\/(t\d{1,8})\/transcript$/,(req, res, url, m, { sendJson }) => {
    const r = snapshot(m[1], parseInt(url.searchParams.get("limit"), 10) || 300);
    return sendJson(res, 200, { ok: true, ...r });
  });
  api.post(/^\/api\/v2\/term\/(t\d{1,8})\/swap$/,async (req, res, url, m, { readJson, sendJson }) => {
    const body = await readJson(req, 4096);
    // reason "user" (the Move sheet) or "guard" (the usage guard's question, answered through terminal-guard.js; an empty `to` means stay)
    const reason = body.reason == null ? "user" : String(body.reason);
    if (reason !== "user" && reason !== "guard") throw bad("reason must be user or guard");
    if (reason === "guard") {
      if (!guard) throw bad("the usage guard is off", "no_prompt");
      try { return sendJson(res, 200, await guard.choose(m[1], String(body.to || ""))); } catch (e) { throw asBridge(e); }
    }
    // carryOn: true = "continue my last message": the new account is told to carry on with the last request (a turn cut off by a limit carries on at once)
    const { carryOn, ...r } = await swap(m[1], String(body.to || ""), { carryOn: body.carryOn === true });      // the prompt text is for in-process callers, not the browser
    return sendJson(res, 200, r);
  });
  async function handleApi(req, res, url, ctx) {
    try {
      if (await api.handle(req, res, url, ctx)) return;
    } catch (e) {
      if (e instanceof BridgeError) return ctx.sendJson(res, HTTP[e.code] || 500, { ok: false, error: e.message, code: e.code });
      throw e;
    }
    return ctx.sendJson(res, 404, { ok: false, error: "not found" });
  }

  return { start, stop, tick, chats, startFrom, attachmentsChanged, pendingNotes, handleWs, handleApi, snapshot, swap, move: (id, to, opts) => swap(id, to, opts), summaries, _W: W, _told: told, _parseDialog: parseDialog };
}

module.exports = { createBridge, allowedFolder, parseDialog, pickOption, screenText, failureOf, classify };
