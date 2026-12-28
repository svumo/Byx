"use strict";
// v2 terminal bridge: a structured view of the real Claude Code terminals that terminals.js already owns, over the existing /ws.
// Contract (stream items, status, ws and HTTP shapes, push): v2/terminal-bridge.README.md. terminals.js only adds a headless screen emulator (t.screen, terms.screenLines) so dialogs can be read exactly; this talks to
// it through terms.get/list/info/write/submit/create/resume/kill/waitReady, the same object server.js uses.
//   - transcript: the session file Claude writes, tailed and normalised by src/terminals/transcript/ (only while someone has the terminal open)
//   - status: from terminals.js (process, busy, needsInput) plus StopFailure, read from the same hook events file
//   - answers: the permission dialog is a numbered menu on the screen; the bridge reads the numbers there and presses the digit
// This file is the watchers and their update loop; the parts live in src/terminals/bridge/ (transcript-tail.ts, status.ts, ops.ts, create.ts, images.ts, http.ts),
// and the v2_term_* messages in v2/term-ws.js.
const fs = require("fs"), path = require("path"), { execFile } = require("child_process");
const { scrubEnv } = require("../server/child-env");
const PLAT = require("../src/platform/index.ts");
const { isDesktop } = require("../src/profile.ts");      // the desktop profile's worktrees sit under its data folder (src/platform/dirs.ts)
const { createTail } = require("../server/jsonl-tail");
const { changeCount, SLOW_MS } = require("../src/lib/file-changes.ts");      // a lazy (timer) update skips the files the OS reported no change to
const { createScheduler, slotOf } = require("../src/terminals/scheduler.ts");      // the per-terminal work spread over the period, on one timer with the terminals'
const { failureOf } = require("../server/turn-failure");
const TR = require("./transcript");
const MASK = require("../server/credential-mask");
const ACC = require("../server/accounts");
const { isInside: inside } = require("../server/paths");        // the one "is this path inside that folder" rule
const { createTold } = require("./term-attach");
const OPS = require("./term-ops");
const { cliFor } = require("../src/terminals/agents/index.ts");      // the adapter of an account's CLI
const LISTS = require("./model-lists");
const { applyModel, claudeModelReader } = require("../src/terminals/bridge/model.ts");      // the picked and the running model of each chat
const { createAttachNotes } = require("./attach-notes");      // what each chat has been told about its attachments, and the notes it is owed
const { createRestarts } = require("./term-restarts");          // the model and mode chips
const { spendOf } = require("./term-spend");                 // tokens used and the API-equivalent cost, from the chat's items
const { loadPrices } = require("../server/prices");
const { createScreenNeeds } = require("./screen-needs");      // what a terminal is waiting for, read off its screen
const { readingOf, createTwice } = require("./screen-reading");      // what the screen shows (here: the permission mode of Claude Code's footer line)
const { createTermWs } = require("./term-ws");                // the v2_term_* ws messages: a handler per type
const { readTail, scanTitle, movedOnAt, interruptedAt } = require("../src/terminals/bridge/transcript-tail.ts");     // the session file, tailed into the chat's items
const { followActivity, total: workTotal } = require("../src/terminals/bridge/activity.ts");     // sub-agents, background jobs and monitors still running (every running chat, open in a page or not)
const { createAgentViews, scanAgents, buildWork } = require("../src/terminals/bridge/agents.ts");     // sub-agents by name, and one agent's conversation
const { statusOf, createSummaries } = require("../src/terminals/bridge/status.ts");         // the status and summary the page shows, and web push
const { createOps } = require("../src/terminals/bridge/ops.ts");                            // send, attach a picture, stop a turn, answer, resume, stop
const { createCreate, allowedFolder } = require("../src/terminals/bridge/create.ts");       // a new chat, Continue in Claude Code, Carry on in a new chat
const { createImages } = require("../src/terminals/bridge/images.ts");                      // chat images
const { createFiles } = require("../src/terminals/bridge/files.ts");                        // files attached to a message (any type), uploaded first
const { createQueueStore } = require("../src/terminals/bridge/queue-store.ts");            // messages waiting in Claude Code's own queue, kept on disk
const { LOST_NOTE, inBox } = require("../src/terminals/bridge/claude-queue.ts");
const { notStarted } = require("../src/terminals/input.ts");
const { createHttp } = require("../src/terminals/bridge/http.ts");                          // /api/v2/term*
const { readCall } = require("../src/terminals/bridge/call-text.ts");                        // Show all: one call in full

const ID = /^t\d{1,8}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CODES = ["no_such_terminal", "not_running", "bad_request", "busy", "no_prompt", "not_offered", "not_git", "unknown_account", "failed", "no_such_agent"];
class BridgeError extends Error { constructor(code, msg) { super(msg || code); this.code = code; } }
const bad = (msg, code = "bad_request") => new BridgeError(code, msg);
const HOT_MS = 60000;
const { screenText, classify, parseDialog, pickOption } = require("./raw-dialog");     // reading a numbered menu out of the raw bytes (the "Switch model?" question)

const gitRun = (args, cwd) => new Promise((resolve, reject) => execFile("git", args, { cwd, timeout: 30000, windowsHide: true, encoding: "utf8", env: scrubEnv(process.env) }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(String(stdout || "")))));

function createBridge(o) {
  const { terms, dataDir, projScan = () => [], bcast = () => {}, push = null, log = () => {}, home = "", defaultAccount = () => "", attachments = null, earlierHistory = null, synced = null } = o;     // synced: { read(deviceId, cli, sid, o) } for "Continue here in a new chat" on a synced record (v2/synced.js); attachments: the v2 attach store (a new chat's ticks and what applies to it go in front of its first message)
  const PRICES = loadPrices(path.join(dataDir, "prices.json"));      // price overrides (prices.js): only a local estimate from the transcript
  // o.accounts / o.createAccounts: a list, or a function read each time (server.js passes accounts.js's, so a change in Settings is seen at once)
  const listOf = (v, dflt) => (typeof v === "function" ? v : v ? () => v : dflt);
  const accounts = listOf(o.accounts, () => ACC.claudeIds()), creatable = listOf(o.createAccounts, accounts), now = o.now || Date.now, pollMs = o.pollMs || 500, interruptMs = o.interruptMs != null ? o.interruptMs : 2000, forceWaitMs = o.forceWaitMs != null ? o.forceWaitMs : interruptMs + 1500;
  const noteDelayMs = o.noteDelayMs != null ? o.noteDelayMs : 1500, noteHoldMs = o.noteHoldMs != null ? o.noteHoldMs : 6000;   // a note for a chat that just went idle waits this long, so a message the person queued goes first and carries it
  const formOpts = o.formOpts || {}, formHoldMs = o.formHoldMs != null ? o.formHoldMs : 1500;      // formOpts: pollMs / timeoutMs / typeMs of v2/form-answer.js (a test makes them tiny)
  const sn = createScreenNeeds({ terms, now, formOpts, formHoldMs, sleep, log, onChange: (w) => setImmediate(() => update(w)), configDirOf: (t) => ACC.configDir(t.account || ACC.defaultId(), home || PLAT.homeDir(process.env) || ""),
    signedInOf: (t) => { try { return ACC.identity(t.account || ACC.defaultId(), home || PLAT.homeDir(process.env) || "").signedIn === true; } catch { return false; } } });                  // reads Claude's question forms, plan approval and permission menus off the screen (v2/screen-needs.js)
  const modelSettleMs = o.modelSettleMs != null ? o.modelSettleMs : 1000, modelDialogMs = o.modelDialogMs != null ? o.modelDialogMs : 6000, restartStopMs = o.restartStopMs || 8000, restartReadyMs = o.restartReadyMs || 30000;
  const git = o.git || gitRun, wtRoot = o.worktreeRoot || process.env.BYX_WT_ROOT || (isDesktop(process.env) ? PLAT.defaultDirs(process.env).own.worktrees : path.join(home || PLAT.homeDir(process.env) || ".", "byx-worktrees"));
  const dirExists = o.dirExists || ((p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } });     // a test can say which folders exist
  const projectOf = (cwd) => { for (const p of projScan()) if (inside(cwd, p.path)) return p.name; return null; };

  const W = new Map();                  // terminal id -> watcher
  const told = o.told || createTold({ file: dataDir ? path.join(dataDir, "term-attach.json") : null, log });   // what each chat has been told about its attachments (v2/term-attach.js)
  let timer = null;

  const { summaryOf, pushFor, settleFinish } = createSummaries({ terms, told, sn, projectOf, push, now, log });      // the summary every list shows, and when a change is worth a notification
  const images = createImages({ dataDir, now, bad });
  const files = createFiles({ dataDir: dataDir || "", now, bad, log });
  const queues = createQueueStore({ dataDir: dataDir || "", now, log });
  const lostMs = o.lostMs != null ? o.lostMs : 5000, stopReturnMs = o.stopReturnMs != null ? o.stopReturnMs : 8000;      // stopReturnMs: how long a Stop looks for proof before it says it cannot tell
  const queueOf = (w) => { const t = terms.get(w.id); return t && !w.cli ? MASK.maskDeep(queues.view(t)) : { waiting: [], returned: 0 }; };
  // Claude's queue of one chat, from its session file. A terminal that ended took its queue with it: what Claude had not taken is returned.
  function followQueue(w, t) {
    if (w.cli || restarts.busy(t.id)) return;
    if (!t.p) { if (queues.open(t.id)) queues.returnAll(t); queues.endStop(t); return; }
    queues.watch(t);
    queues.read(t, w.norm && w.trFile === t.transcript ? w.trOff : undefined);
    followStop(w, t);
    // A Stop before the answer also puts back what Claude had taken already (the chat shows it): Byx's own to clear, like a single prompt that Stop put back
    if (t.interruptedAt && !t.typing && typeof terms.boxText === "function") {
      const box = terms.boxText(t.id), made = box && box !== w.madeBox ? queues.madeOf(t, box) : null; w.madeBox = box;
      if (made) terms.restored?.(t.id, made.join("\n"));
    }
    // no queue lines (another Claude Code version): idle, an empty input box and nothing shown as queued for a while means it will never be said
    const rows = queues.waiting(t.id) && t.status === "idle" && !t.needsInput && !lockTail.has(t.id) && typeof terms.screenLines === "function" ? terms.screenLines(t.id) : null;
    if (!rows || notStarted(t) || rows.some((r) => /queued message/i.test(r)) || (typeof terms.blocked === "function" && terms.blocked(t.id))) { w.lostAt = 0; return; }
    w.lostAt = w.lostAt || now();
    if (now() - w.lostAt >= lostMs) { queues.read(t); queues.returnAll(t, LOST_NOTE); w.lostAt = 0; }
  }
  const BOX_MS = 3000;
  // A Stop with messages in Claude Code's queue. One comes back only on proof that it left the queue: the session file says the queue was put into the input box
  // ("popAll"), or the box shows the texts. What Claude takes is dropped by its lines as ever. With no proof, once Claude is idle and the screen shows no queue for a
  // while, it comes back saying that Byx cannot tell. The note is on disk (queue-store.ts), so a restart finishes it, and finds the box's text to be Byx's own again.
  function followStop(w, t) {
    const stop = queues.stopOf(t); if (!stop) return;
    const box = typeof terms.boxText === "function" ? terms.boxText(t.id) : null;
    if (stop.box) {      // returned; what is left is Claude Code's copy in the input box (it may be drawn a moment after the line that says so)
      if (box && !w.recalled && inBox(box, [{ typed: stop.box }])) { w.recalled = true; terms.restored?.(t.id, stop.box); }
      else if (box === "" && now() - stop.at >= BOX_MS) queues.endStop(t);
      return;
    }
    w.recalled = false;
    const mine = queues.pending(t, new Set(stop.keys));
    if (!mine.length) { if (!stop.keys.some((k) => queues.view(t).waiting.some((x) => x.key === k))) queues.endStop(t); return; }
    // all of them when the box shows them all: a line may be missing for one. Some said to be put back: the box, drawn a moment later, may still show the rest.
    const popped = mine.filter((i) => i.state === "inbox"), proven = inBox(box, mine) ? mine : popped;
    if (popped.length && popped.length < mine.length && proven === popped && box !== null && now() - stop.at < BOX_MS) return;
    let out = proven, note = "";
    if (!out.length) {
      const rows = typeof terms.screenLines === "function" ? terms.screenLines(t.id) : null;
      if (now() - stop.at < stopReturnMs || t.status === "busy" || t.needsInput || (rows && rows.some((r) => /queued message/i.test(r)))) return;
      out = mine; note = LOST_NOTE;
    }
    const typed = out.map((i) => i.typed).join("\n");
    queues.returnAll(t, note, new Set(out.map((i) => i.key)));
    if (box === null) return;      // no box is read here
    queues.stopBox(t, typed);
    if (box) { w.recalled = true; terms.restored?.(t.id, typed); }      // (input.ts clears it only when the box holds just that; a "[Pasted text]" stand-in too)
  }
  const agents = createAgentViews({ bad, snapshot: TR.snapshot, image: (id) => (buf, type) => images.saveToolImage(id, buf, type),
    look: (id) => { const t = terms.get(id), w = t && watcherFor(id); if (!w) throw bad("no such terminal", "no_such_terminal"); return { t, w }; } });
  // ---- watchers: one per terminal terminals.js knows about
  function watcherFor(id) {
    let w = W.get(id); if (w) return w;
    const t = terms.get(id); if (!t) return null;
    const agent = cliFor(t.account), cli = agent.kind === "claude" ? null : agent.kind;      // agent: the CLI's adapter. cli and cop (not Claude Code) are what the screen code still reads
    w = { id, agent, cop: !!cli, cli, subs: new Set(), events: null, failure: null, permMode: null, model: "", norm: null, trFile: null, trOff: 0, partialRead: false, hotUntil: 0,
      markers: [], title: null, titleAt: 0, titleKey: "", last: null, lastStatus: undefined, lastPushKey: "", lastNeedsOpts: null, needsKey: "", modeSeen: createTwice(),
      scr: sn.newState() };                                                                                                            // scr: what the screen shows (v2/screen-needs.js)
    w.image = (buf, type) => images.saveToolImage(id, buf, type);      // a tool's pictures in its transcript: saved next to the pasted ones, served by name (bridge/images.ts)
    w.hook = (m) => { if (!m || m.type === "out") return; if (m.type === "gone") { queues.remove_chat(id); agents.remove(id); return dropWatcher(id); } setImmediate(() => update(w)); };
    try { t.subs.add(w.hook); } catch {}
    W.set(id, w); return w;
  }
  function dropWatcher(id) { const w = W.get(id); if (!w) return; try { const t = terms.get(id); if (t) t.subs.delete(w.hook); } catch {} W.delete(id); }
  const send = (w, fn, msg) => { if (fn(msg) === false) w.subs.delete(fn); };
  const toSubs = (w, msg) => { for (const fn of [...w.subs]) send(w, fn, msg); };

  // hook events -> failure, permission mode, model (our own read of the events file: terminals.js keeps no failure kind)
  function readEvents(w, t, lazy = false) {
    if (!w.events || w.events.file !== t.eventsFile) w.events = createTail(t.eventsFile);
    const { lines, reset } = w.events.read({ lazy }); if (reset) w.failure = null;
    for (const l of lines) {
      let ev; try { ev = JSON.parse(l); } catch { continue; }
      const k = ev.hook_event_name;
      if (ev.permission_mode) w.permMode = String(ev.permission_mode);
      if (w.cli && ev.model && (k === "ModelChange" || k === "ModelRunning")) noteModel(t, k === "ModelChange" && !autoAnswer(t) ? { type: "pick", id: String(ev.model), at: ev.t } : { type: "answer", model: String(ev.model), at: ev.t });
      if (k === "ModelChange") { if (ev.model) w.model = String(ev.model); }
      else if (k === "SessionStart") { w.failure = null; if (ev.model) w.model = String(ev.model); }
      else if (k === "UserPromptSubmit" || k === "Stop") { w.failure = null; if (k === "UserPromptSubmit" && Number(ev.t)) w.turnStart = Number(ev.t); }
      else if (k === "StopFailure") w.failure = failureOf(ev);
    }
  }

  // Codex names no change of its own: a new model in its turn_context counts as a pick, except right after the person picked Auto, where it is what Auto gave
  const autoAnswer = (t) => !!t.pickNewer && t.model === "auto" && OPS.kindOf(t.account) === "codex";
  const noteModel = (t, ev) => { if (typeof terms.noteModel === "function") terms.noteModel(t.id, ev); else applyModel(t, ev); };
  // a /model typed in the terminal and the model of each answer, from the same bytes the background work is read from
  const readModel = (w, t, text, start) => {
    if (start || !w.modelReader) w.modelReader = claudeModelReader(() => LISTS.lists().peek(t.account));
    for (const ev of w.modelReader.push(text)) noteModel(t, ev);
  };

  // The mode shown follows the mode Claude Code is really in: answering a plan with "accept edits" / "bypass permissions" or Shift+Tab in the raw tab changes it without
  // a restart, and the launch mode in terminals.js would stay behind. The footer line is the truth while it is on the screen (two reads in a row, so a half-painted frame
  // changes nothing); a hook's permission_mode says the same when there is no emulator. Never while the bridge itself is restarting the terminal for a mode change.
  function followMode(w, t) {
    if (w.cop || !t.p || restarts.busy(t.id)) { w.modeSeen.forget(); return; }
    const r = readingOf(typeof terms.screenLines === "function" ? terms.screenLines(t.id) : null), seen = r ? r.mode : null;      // (an unchanged screen is the same reading: the footer is not read again)
    w.modeRows = r ? r.rows : null;      // the rows the footer was read from: the background work under it is read from the same ones (bridge/activity.ts)
    let m = null;
    if (seen) { if (w.modeSeen.see(seen)) m = seen; } else { w.modeSeen.forget(); m = w.permMode; }       // no footer on the screen (a dialog is open, or no emulator): the hook's value
    if (!m) return;
    w.permMode = m;
    if (m !== t.permissionMode && typeof terms.noteMode === "function") {
      const was = t.permissionMode;
      if (terms.noteMode(t.id, m) && was === "auto" && m !== "auto") restarts.leftAuto(w, t, m);      // Claude Code dropped out of Auto after it started (no access for the plan, the model, fast mode, settings): said once
    }
  }

  // ---- transcript tailing (only for terminals someone has open, or asked for in the last minute)
  const hot = (w) => w.subs.size > 0 || now() < w.hotUntil;
  function syncTranscript(w, t, lazy = false) {
    if (!t.transcript) return null;
    const c = changeCount(t.transcript), at = now();
    if (lazy && c !== null && c === w.trSeen && w.trFile === t.transcript && w.norm && at - w.trFullAt < SLOW_MS) return { reset: false, changed: [] };
    w.trSeen = c; w.trFullAt = at;
    const r = readTail(w, t.transcript); if (!r) return null;
    if (w.norm && w.norm.title) w.title = w.norm.title;
    return r;
  }
  // A "needs you" card the transcript has gone past (Claude wrote more after it was asked, a prompt went in, the turn ended) is over: the person answered in the
  // terminal, or the CLI moved on by itself. terminals.js hands a held request back and drops the flag (status.ts settleNeeds), so every client agrees.
  function settleFromTranscript(w, t) {
    // stopped with a key in the Terminal tab (Esc, or "No" on a prompt): no Stop hook comes, so the chat would say "Thinking" and hold the queue for ever
    if (t.status === "busy" && w.norm && typeof terms.settleInterrupted === "function") { const stopped = interruptedAt(w.norm.items()); if (stopped) terms.settleInterrupted(t.id, stopped); }
    if (!t.needsInput || !w.norm || typeof terms.settleNeeds !== "function") return;
    const held = typeof terms.permRequest === "function" ? terms.permRequest(t.id) : null;
    const since = Number(held ? held.at : t.needsInput.at) || 0, at = movedOnAt(w.norm.items(), since, held ? String(held.tool || "") : "");
    if (at) terms.settleNeeds(t.id, at);
  }
  // Recompute one terminal; tell whoever needs to know (subscribers, everyone for the compact state, web push).
  function update(w, lazy = false) {
    const t = terms.get(w.id); if (!t) return dropWatcher(w.id);
    readEvents(w, t, lazy);
    try { sn.scan(w, t); } catch (e) { log("terminal bridge: " + w.id + ": screen: " + e.message); }
    try { followMode(w, t); } catch (e) { log("terminal bridge: " + w.id + ": mode: " + e.message); }
    // background work: read for every chat (not only the open ones), so the lists can say "Running · 1 monitor" after the main turn ended; terminals.js keeps such a chat open
    // calm: the footer is trusted only for an idle chat with nothing asked, and never during a restart (followMode keeps no fresh rows then)
    try { w.activity = w.cli ? null : followActivity(w, t.transcript || null, { now: now(), since: t.launchedAt || 0, live: !!t.p, calm: t.status === "idle" && !t.needsInput && !restarts.busy(t.id), rows: w.modeRows || null, onText: (text, start) => readModel(w, t, text, start) }); if (typeof terms.noteWork === "function") terms.noteWork(t.id, workTotal(w.activity) || (w.actBack && t.p ? 1 : 0)); }      // still reading the older part of the file: not known to be idle yet, so not closed
    catch (e) { w.activity = null; log("terminal bridge: " + w.id + ": activity: " + e.message); }
    // the same work by name (bridge/agents.ts): an array for a Claude Code chat, empty when nothing runs; no field for another CLI
    try {
      if (w.cli) w.work = null;
      else if (!t.p || !t.transcript) w.work = [];
      else { w.agentScan = scanAgents(w.agentScan || null, t.transcript); w.work = buildWork(w.act || null, w.agentScan.list, { now: now(), since: t.launchedAt || 0, turnStart: w.turnStart || t.launchedAt || 0, mainRunning: t.status === "busy" || !!t.needsInput }); }
    } catch (e) { w.work = []; log("terminal bridge: " + w.id + ": sub-agents: " + e.message); }
    try { agents.update(w.id); } catch (e) { log("terminal bridge: " + w.id + ": sub-agent view: " + e.message); }
    let items = [];
    if (hot(w)) {
      const r = syncTranscript(w, t, lazy);
      settleFromTranscript(w, t);
      if (r && w.subs.size) { if (r.reset) { const snap = snapshotOf(w, 300); toSubs(w, { type: "v2_term_snapshot", id: w.id, summary: summaryOf(w, t), ...snap }); } else items = r.changed; }
    } else { if (w.norm) { w.norm = null; w.trFile = null; w.trOff = 0; } scanTitle(w, t.transcript, now()); }
    try { followQueue(w, t); } catch (e) { log("terminal bridge: " + w.id + ": queue: " + e.message); }
    // the queue goes in the same message as the items, so a taken message neither disappears nor shows twice
    const queue = w.subs.size ? queueOf(w) : null, qkey = queue ? JSON.stringify(queue) : "", moved = !!queue && qkey !== (w.queueKey || '{"waiting":[],"returned":0}');
    if (queue) w.queueKey = qkey;
    if ((items.length || moved) && w.subs.size) toSubs(w, { type: "v2_term_items", id: w.id, upserts: items, stats: statsOf(w), ...(moved ? { queue } : {}) });
    const s = summaryOf(w, t), json = JSON.stringify(s);
    try { settleFinish(w, s); } catch (e) { log("terminal bridge: " + w.id + ": finish: " + e.message); }      // a held "Finished" (bridge/status.ts), checked on every update
    if (notes.owes(w.id)) {
      try { notes.deliver(t, s.status, { send: (text) => serial(t.id, () => terms.submit(t.id, text, { mid: "note:" + text, again: true })), onSent: () => { w.quiet = { turn: (t.turns || 0) + 1, until: now() + notes.QUIET_MS }; setImmediate(() => update(w)); } }); }
      catch (e) { log("terminal bridge: " + w.id + ": attachment note: " + e.message); }
    }
    if (json === w.last) return;
    const prev = w.last ? JSON.parse(w.last) : null; w.last = json;
    toSubs(w, { type: "v2_term_status", id: w.id, summary: s });
    if (!prev || prev.status !== s.status || prev.name !== s.name || prev.project !== s.project || JSON.stringify(prev.activity || null) !== JSON.stringify(s.activity || null) || JSON.stringify(prev.work || null) !== JSON.stringify(s.work || null) || (prev.needs && prev.needs.at) !== (s.needs && s.needs.at) || (prev.needs && prev.needs.sig) !== (s.needs && s.needs.sig) || (prev.failure && prev.failure.at) !== (s.failure && s.failure.at))
      bcast({ type: "v2_term_state", id: s.id, status: s.status, needs: s.needs, failure: s.failure, turns: s.turns, name: s.name, project: s.project, activity: s.activity || null, ...(s.work ? { work: s.work } : {}) });
    if (prev) pushFor(w, prev, s);
  }
  // slice / slices: the scheduler's tick (src/terminals/scheduler.ts) updates only the watchers in its slot, and syncs the watcher list on slot 0; a direct tick() does everything
  function tick(lazy = false, slice = 0, slices = 1) {
    if (slice === 0) {
      const ids = new Set(); for (const i of terms.list()) { ids.add(i.id); watcherFor(i.id); }
      for (const id of [...W.keys()]) if (!ids.has(id)) dropWatcher(id);
      if (ids.size) { notes.forget(ids); queues.forget(ids); }          // a removed terminal takes its records with it
    }
    for (const w of W.values()) { if (slices > 1 && slotOf(w.id, slices) !== slice) continue; try { if (w.subs.size && typeof terms.viewed === "function") terms.viewed(w.id); update(w, lazy); } catch (e) { log("terminal bridge: " + w.id + ": " + e.message); } }      // (viewed: a chat open in a browser is not closed for being idle)
  }
  // The terminals' own scheduler when there is one fine enough for pollMs (one timer for both), else one of its own (a test's fake terminals, a very short pollMs)
  function start() {
    if (timer) return; notes.seed(); tick();
    const sched = terms.scheduler && terms.scheduler.sliceMs <= pollMs ? terms.scheduler : createScheduler({ sliceMs: Math.min(100, pollMs), log });
    timer = sched.add(pollMs, (slice, slices) => tick(true, slice, slices));
  }
  function stop() { if (timer) timer(); timer = null; for (const id of [...W.keys()]) dropWatcher(id); }

  // ---- snapshots
  // What the header and the Context tab show about a chat: the context window, and what the whole session has used and would cost at API prices.
  function statsOf(w) {
    const all = TR.mergeMarkers(w.norm ? w.norm.items() : [], w.markers);
    const ctx = w.cop && w.norm && w.norm.usage ? w.norm.usage() : TR.contextStats(all);
    return { ...ctx, ...(w.cop ? {} : { spend: spendOf(all, PRICES) }), title: w.title || null, partial: w.partialRead };
  }
  function snapshotOf(w, limit) {
    const t = terms.get(w.id); if (t) { syncTranscript(w, t); try { followQueue(w, t); } catch (e) { log("terminal bridge: " + w.id + ": queue: " + e.message); } }
    const queue = queueOf(w); if (queue.waiting.length || queue.returned) w.queueKey = "?";      // the next update says how it stands, also when that is "nothing"
    const all = TR.mergeMarkers(w.norm ? w.norm.items() : [], w.markers), snap = TR.snapshot(all, limit);
    return { items: snap.items, truncatedBefore: snap.truncatedBefore, stats: statsOf(w), queue };
  }
  function snapshot(id, limit) {
    const w = watcherFor(id); if (!w) throw bad("no such terminal", "no_such_terminal");
    w.hotUntil = now() + HOT_MS; update(w);
    const t = terms.get(id), snap = snapshotOf(w, limit);
    return { summary: summaryOf(w, t), ...snap };
  }
  function summaries() { tick(); return [...W.values()].map((w) => w.last && JSON.parse(w.last)).filter(Boolean); }
  const bypassOn = () => (o.allowBypass != null ? !!o.allowBypass : terms.allowBypass === true);      // BYX_ALLOW_BYPASS=1 on the terminals (terminals.js); off by default
  const modeList = () => OPS.modesFor(bypassOn());                                                  // the permission modes the page may offer
  // The names of the accounts a terminal can be started on (accounts.js), each with the permission modes that account may be given (a Linked Server's chat is offered only these; this
  // computer's own account table knows nothing about another Server's accounts). Nothing here asks anyone's login status. Worked out once and kept until the account list, the table's
  // version or the Bypass switch changes (v2_term_list asks for it often, and a mode check reads the account's folder), and at most a minute: a hand edit of a folder's routing shows up then.
  let rowsKey = "", rowsAt = 0, rowsVal = [];
  const accountRows = () => {
    const names = accounts(), bypass = bypassOn(), key = (ACC.snapshot().version || 0) + "|" + bypass + "|" + names.join("\n"), at = now();
    if (key !== rowsKey || at - rowsAt > 60000) { rowsKey = key; rowsAt = at; rowsVal = names.map((name) => ({ name, modes: OPS.modesFor(bypass).filter((m) => OPS.checkMode(m, bypass, name).ok) })); }
    return rowsVal.map((r) => ({ name: r.name, modes: [...r.modes] }));
  };

  // ---- operations. Each returns the ws reply (without rid) or throws a BridgeError.
  const need = (id, { running = false } = {}) => {
    if (typeof id !== "string" || !ID.test(id)) throw bad("a terminal id is required");
    const t = terms.get(id); if (!t) throw bad("no such terminal", "no_such_terminal");
    if (running && !t.p) throw bad("terminal is not running", "not_running");
    return { t, w: watcherFor(id) };
  };
  // ---- attachments for a running chat: v2/attach-notes.js owns what each chat has been told and the notes it is owed. The bridge keeps what every writer into a terminal
  // shares: one paste at a time per terminal, in the order they were asked for (notes, messages and first messages all go through serial()).
  const typingQuietMs = o.typingQuietMs != null ? o.typingQuietMs : 8000;        // after the person's last keystroke in the raw Terminal tab (terminals.js write({ person }) stamps t.lastInputAt)
  const lockTail = new Map();           // terminal id -> the last queued submit
  const serial = (id, fn) => { const run = (lockTail.get(id) || Promise.resolve()).catch(() => {}).then(fn); const tail = run.catch(() => {}); lockTail.set(id, tail); tail.then(() => { if (lockTail.get(id) === tail) lockTail.delete(id); }); return run; };
  const hasConversation = (t) => (t.turns || 0) > 0 || hasTranscript(t);
  const notes = createAttachNotes({ terms, attachments, told, bcast, log, now, projectOf, hasConversation, typingQuietMs, noteDelayMs, credentialNote: o.credentialNote || null,      // credentialNote(names): Library > Credentials' note (credentials.js chatNote over this machine's list)
    blocked: (t) => restarts.busy(t.id) || lockTail.has(t.id) });     // something else is typing into the terminal
  const { isChat, chats, attachmentsChanged, pendingNotes } = notes;

  // ---- the model and mode chips: v2/term-restarts.js. A model is typed into the idle TUI as /model, a mode restarts the terminal with a new launch flag.
  const hasTranscript = (t) => { try { return !!t.transcript && fs.existsSync(t.transcript); } catch { return false; } };
  const restarts = createRestarts({ queuedInClaude: (id) => queues.waiting(id) > 0, terms, bad, sleep, log, allowBypass: bypassOn, hasTranscript, update: (w) => update(w), modelSettleMs, modelDialogMs, restartStopMs, restartReadyMs,
    notify: (w, msg) => toSubs(w, msg), statusNow: (w, t) => statusOf(w, t), watcher: (id) => watcherFor(id), footerMode: (t) => { const r = readingOf(typeof terms.screenLines === "function" ? terms.screenLines(t.id) : null); return r ? r.mode : null; },
    ...(o.pendTickMs != null ? { pendTickMs: o.pendTickMs } : {}), ...(o.liveStepMs != null ? { liveStepMs: o.liveStepMs } : {}) });
  // the cap and idle closing (src/terminals/capacity.ts) never close a terminal something here is about to type into
  if (typeof terms.setQueued === "function") terms.setQueued((id) => lockTail.has(id) || notes.owes(id) || restarts.busy(id) || queues.waiting(id) > 0);
  const capacity = () => (typeof terms.capacity === "function" ? terms.capacity() : undefined);      // "N of 4 running"
  async function opModel(m) { const { t, w } = need(m.id, { running: true }); return restarts.model(t, w, m, statusOf(w, t)); }
  // Bypass picked while Claude waits on a permission request: the request is allowed first (that is what bypass would have done), then the mode goes in live.
  async function opMode(m) {
    const { t, w } = need(m.id); let answered = false;
    if (m.mode === "bypassPermissions" && t.p && statusOf(w, t) === "needs_you" && OPS.checkMode(m.mode, bypassOn(), t.account).ok) {
      try { await opAnswer({ id: m.id, choice: "allow_once" }); answered = true; } catch (e) { log("terminal bridge: bypass on " + t.id + " left the question open: " + String((e && e.message) || e).slice(0, 120)); }
    }
    return restarts.mode(t, w, { ...m, answered }, statusOf(w, t));
  }
  // Put a chat in another project (the sidebar's right-click). The project is kept in the chat's attachment record (v2/term-attach.js), as when it was made, so the
  // lists, the panel and the project's attachments all follow it; what was already told stays, and the next turn hears about the new project's attachments.
  function opProject(m) {
    const { t } = need(m.id), name = typeof m.project === "string" ? m.project.trim() : "";
    const p = name ? projScan().find((x) => x.name === name) : null;
    if (name && !p) throw bad("unknown project");
    const project = p ? p.name : projectOf(terms.info(t).cwd);      // "" puts it back in the project its folder is in
    const cur = told.get(t.id);
    told.set(t.id, cur ? { ...cur, project } : { project, keys: [], fresh: true });
    return { ok: true, project };
  }

  // A page takes over returned messages: the first call claims them, `done` confirms they are in its box and only then are they deleted.
  function opReturned(m) {
    const { t, w } = need(m.id);
    if (Array.isArray(m.done)) { queues.confirm(t, m.done.filter((k) => typeof k === "string")); setImmediate(() => update(w)); return { op: "returned" }; }
    const room = m.room || {}, n = (v, max) => (Number.isInteger(v) && v >= 0 && v <= max ? v : max);
    const returned = queues.claim(t, { images: n(room.images, 4), files: n(room.files, 10) }).map((i) => {
      const missing = [], pictures = [], uploaded = [];
      for (const f of i.images) { try { pictures.push({ data: fs.readFileSync(f).toString("base64"), mimeType: "image/" + path.extname(f).slice(1).replace("jpg", "jpeg") }); } catch { missing.push("a picture"); } }
      for (const fid of i.files) { try { const [p] = files.resolve(t.id, [fid]); uploaded.push({ id: fid, name: path.basename(p), size: fs.statSync(p).size }); } catch { missing.push("a file"); } }
      return { key: i.key, text: i.text, images: pictures, files: uploaded, note: [i.note, missing.length ? "Could not bring back " + missing.join(" and ") + "." : ""].filter(Boolean).join(" ") };
    });
    return { op: "returned", returned };
  }

  // ---- the operations on a running chat (src/terminals/bridge/ops.ts) and starting one (create.ts). Each returns the ws reply (without rid) or throws a BridgeError.
  const { opSend, opAttachImage, opInterrupt, opAnswer, opResume, opStop } = createOps({ terms, sn, notes, restarts, formOpts, now, sleep, interruptMs, forceWaitMs, bad, need, update, serial, images, files, queues });
  const { opCreate, continueOnce, carryOnce, syncedOnce } = createCreate({ afterStart: (t, w, mode) => restarts.started(t, w, mode), terms, home, projScan, projectOf, attachments, notes, earlierHistory, synced, log, now, bad, git, wtRoot, dirExists, creatable, defaultAccount, accountRows, images, files, serial, watcherFor, update, need, snapshotOf });

  // ---- ws: the v2_term_* messages, one handler per type (v2/term-ws.js, typed against src/protocol.ts). ctx = { reply, login, ws? }; a request's rid is echoed on every direct reply.
  const { handleWs } = createTermWs({ W, terms, need, snapshot, summaries, capacity, accountRows, modeList, summaryOf, update, now, HOT_MS, opSend, opAttachImage, opInterrupt, opAnswer, opCreate, continueOnce, carryOnce, opResume, opStop, opReturned, opModel, opMode, opProject, agents, bad, BridgeError, CODES, log });

  // ---- HTTP (mounted by v2/index.js under /api/v2/term*, after the gates; the POST needs writeAllowed): src/terminals/bridge/http.ts
  async function callText(id, callId, agent) {
    const t = terms.get(id), w = t && watcherFor(id); if (!w) throw bad("no such terminal", "no_such_terminal");
    const file = agent !== undefined ? agents.fileOf(id, agent) : t.transcript;
    return file ? readCall(w.agent, file, callId).catch((e) => { throw bad("could not read the call: " + e.message, "failed"); }) : null;
  }
  const { routes } = createHttp({ dataDir, files, hasChat: (id) => !!terms.get(id), callText, summaries, capacity, accountRows, modeList, snapshot, agents, BridgeError });

  return { start, stop, tick, agents, chats, attachmentsChanged, credentialsChanged: notes.credentialsChanged, projectFor: notes.projectFor, pendingNotes, handleWs, routes, snapshot, summaries, continueSynced: syncedOnce, _W: W, _told: told, _queues: queues, _parseDialog: parseDialog };
}

module.exports = { createBridge, allowedFolder, parseDialog, pickOption, screenText, failureOf, classify };
