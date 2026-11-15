"use strict";
// v2 terminal bridge: a structured view of the real Claude Code terminals that terminals.js already owns, over the existing /ws.
// Contract (stream items, status, ws and HTTP shapes, push): v2/terminal-bridge.README.md. terminals.js is not changed; this talks to
// it through terms.get/list/info/write/submit/create/resume/kill/copyTranscript/waitReady, the same object server.js uses.
//   - transcript: the session file Claude writes, tailed and normalised by v2/transcript.js (only while someone has the terminal open)
//   - status: from terminals.js (process, busy, needsInput) plus StopFailure, read from the same hook events file
//   - answers: the permission dialog is a numbered menu on the screen; the bridge reads the numbers there and presses the digit
const fs = require("fs"), path = require("path"), crypto = require("crypto"), { execFile } = require("child_process");
const TR = require("./transcript");
const ACC = require("../accounts");
const { checkImages } = require("../images");

const ID = /^t\d{1,8}$/;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const { createMover } = require("../terminal-move");
const CODES = ["no_such_terminal", "not_running", "bad_request", "busy", "no_prompt", "not_offered", "not_git", "unknown_account", "not_logged_in", "over_limit", "failed"];
class BridgeError extends Error { constructor(code, msg) { super(msg || code); this.code = code; } }
const bad = (msg, code = "bad_request") => new BridgeError(code, msg);
const HTTP = { no_such_terminal: 404, bad_request: 400, unknown_account: 400, not_git: 400, busy: 409, not_running: 409, no_prompt: 409, not_offered: 409, not_logged_in: 409, over_limit: 409 };
const IMAGE_TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp", "image/gif": "gif" };
const MAX_INITIAL_BYTES = 12 << 20, READ_CHUNK = 8 << 20, HOT_MS = 60000;

// ---- the screen. Claude's TUI draws with cursor moves (a space is "ESC[1C", a new row is "ESC[r;cH"), so the raw bytes are turned back into text lines.
function screenText(raw) {
  return String(raw)
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, "")
    .replace(/\x1b\[(\d*)C/g, (m, n) => " ".repeat(Math.min(+n || 1, 200)))
    .replace(/\x1b\[\d*(?:;\d*)?[Hf]/g, "\n").replace(/\x1b\[\d*[BEF]/g, "\n")
    .replace(/\x1b\[[0-9;?<>=]*[ -\/]*[@-~]/g, "").replace(/\x1b[()][A-Za-z0-9]|\x1b[=>MNOP78c]/g, "")
    .replace(/\r\n?/g, "\n");
}
const OPTION = /^[│┃|\s]*(?:[❯›>]\s*)?([1-9])\.?\s+(\S.*?)[│┃|\s]*$/;
// What a "Yes" means: once, or "for this session / don't ask again / accept edits" (allow_task).
function classify(label) {
  if (/^no\b/i.test(label)) return "deny";
  if (/^yes\b/i.test(label)) return /don'?t ask again|do not ask again|allow all|this session|for the session|always|accept edits|auto-?accept|and remember/i.test(label) ? "allow_task" : "allow_once";
  return null;
}
// The newest numbered menu on the screen -> { question, options:[{ n, label, choice }], choices } | null
function parseDialog(raw) {
  const lines = screenText(raw).split("\n").map((l) => l.replace(/\s+$/g, "")).filter((l) => l.trim());
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) { const m = OPTION.exec(lines[i]); if (m && m[1] === "1") { start = i; break; } }
  if (start < 0) return null;
  const options = []; let next = 1;
  for (let i = start; i < lines.length; i++) {
    const m = OPTION.exec(lines[i]); if (!m || +m[1] !== next) break;
    const label = m[2].replace(/\s+/g, " ").trim(); options.push({ n: next, label, choice: classify(label) }); next++;
  }
  let question = "";
  for (let i = start - 1; i >= 0; i--) { const l = lines[i].replace(/[│┃|]/g, "").trim(); if (l && !/^[─━═\-\s╌]+$/.test(l)) { question = l.slice(0, 300); break; } }
  if (options.length < 2 && !/\?$/.test(question)) return null;
  const choices = [];
  for (const c of ["allow_once", "allow_task", "deny"]) if (options.some((o) => o.choice === c)) choices.push(c);
  return { question, options, choices };
}
// A key the dialog assigns to one choice: allow_once -> first plain "Yes", allow_task -> first "Yes ... session", deny -> the last "No".
function pickOption(dialog, choice, n) {
  if (!dialog) return null;
  if (choice === "option") return dialog.options.find((o) => o.n === n) || null;
  const hits = dialog.options.filter((o) => o.choice === choice);
  return hits.length ? (choice === "deny" ? hits[hits.length - 1] : hits[0]) : null;
}

// StopFailure hook event -> { kind, message, at }
function failureOf(ev) {
  const msg = String(ev.error_details || ev.error || ev.message || "the turn failed").slice(0, 300), code = String(ev.error || "");
  let kind = "error";
  if (/authentication|not logged in|unauthorized|invalid.*(token|credential)/i.test(msg) || /auth/i.test(code)) kind = "auth";
  else if (code === "billing_error" || /billing|credit balance|insufficient/i.test(msg)) kind = "billing";
  else if (code === "rate_limit" || /rate.?limit|usage.?limit|limit reached|hit your limit|quota/i.test(msg)) kind = "rate_limit";
  return { kind, message: msg, at: ev.t || Date.now() };
}
const failBody = (f) => ({ rate_limit: "Hit its usage limit", auth: "Needs to sign in again", billing: "Has a billing problem" }[f.kind] || "The last turn failed");

const slug = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 16);
const gitRun = (args, cwd) => new Promise((resolve, reject) => execFile("git", args, { cwd, timeout: 30000, windowsHide: true, encoding: "utf8" }, (err, stdout, stderr) => (err ? reject(Object.assign(err, { stderr })) : resolve(String(stdout || "")))));

function createBridge(o) {
  const { terms, dataDir, projScan = () => [], bcast = () => {}, push = null, log = () => {}, home = "", defaultAccount = () => "", guard = null } = o;     // guard: terminal-guard.js, which answers a swap with reason "guard"
  const accounts = o.accounts || ACC.claudeIds(), now = o.now || Date.now, pollMs = o.pollMs || 500, interruptMs = o.interruptMs != null ? o.interruptMs : 2000;
  const git = o.git || gitRun, wtRoot = o.worktreeRoot || process.env.PI_WT_ROOT || (process.platform === "win32" ? "C:\\wt" : path.join(home || process.env.HOME || ".", "wt"));
  const win = process.platform === "win32", norm = (p) => { const r = path.resolve(String(p || "")); return win ? r.toLowerCase() : r; };
  const inside = (child, parent) => { const c = norm(child), p = norm(parent); return c === p || c.startsWith(p + path.sep); };
  const projectOf = (cwd) => { for (const p of projScan()) if (inside(cwd, p.path)) return p.name; return null; };

  const W = new Map();                  // terminal id -> watcher
  let timer = null;

  // ---- watchers: one per terminal terminals.js knows about
  function watcherFor(id) {
    let w = W.get(id); if (w) return w;
    const t = terms.get(id); if (!t) return null;
    w = { id, subs: new Set(), evFile: t.eventsFile, evOff: 0, evPartial: "", failure: null, permMode: null, model: "", norm: null, trFile: null, trOff: 0, partialRead: false, hotUntil: 0,
      markers: [], title: null, titleAt: 0, titleKey: "", last: null, lastStatus: undefined, lastPushKey: "", lastNeedsOpts: null, needsKey: "" };
    w.hook = (m) => { if (!m || m.type === "out") return; if (m.type === "gone") return dropWatcher(id); setImmediate(() => update(w)); };
    try { t.subs.add(w.hook); } catch {}
    W.set(id, w); return w;
  }
  function dropWatcher(id) { const w = W.get(id); if (!w) return; try { const t = terms.get(id); if (t) t.subs.delete(w.hook); } catch {} W.delete(id); }
  const send = (w, fn, msg) => { if (fn(msg) === false) w.subs.delete(fn); };
  const toSubs = (w, msg) => { for (const fn of [...w.subs]) send(w, fn, msg); };

  // hook events -> failure, permission mode, model (our own read of the events file: terminals.js keeps no failure kind)
  function readEvents(w, t) {
    const file = t.eventsFile || w.evFile; let st; try { st = fs.statSync(file); } catch { return; }
    if (file !== w.evFile) { w.evFile = file; w.evOff = 0; w.evPartial = ""; }
    if (st.size < w.evOff) { w.evOff = 0; w.evPartial = ""; w.failure = null; }
    if (st.size === w.evOff) return;
    let chunk = ""; try { const fd = fs.openSync(file, "r"); try { const b = Buffer.alloc(Math.min(st.size - w.evOff, 4 << 20)); const n = fs.readSync(fd, b, 0, b.length, w.evOff); chunk = b.slice(0, n).toString("utf8"); w.evOff += n; } finally { fs.closeSync(fd); } } catch { return; }
    const lines = (w.evPartial + chunk).split("\n"); w.evPartial = lines.pop();
    for (const l of lines) {
      if (!l) continue; let ev; try { ev = JSON.parse(l); } catch { continue; }
      const k = ev.hook_event_name;
      if (ev.permission_mode) w.permMode = String(ev.permission_mode);
      if (k === "SessionStart") { w.failure = null; if (ev.model) w.model = String(ev.model); }
      else if (k === "UserPromptSubmit" || k === "Stop") w.failure = null;
      else if (k === "StopFailure") w.failure = failureOf(ev);
    }
  }

  // ---- transcript tailing (only for terminals someone has open, or asked for in the last minute)
  const hot = (w) => w.subs.size > 0 || now() < w.hotUntil;
  function readTail(w, file) {
    let st; try { st = fs.statSync(file); } catch { return null; }
    let reset = false;
    if (w.trFile !== file || st.size < w.trOff) { w.norm = TR.createNormalizer(); w.trFile = file; w.trOff = 0; w.partialRead = false; reset = true; }
    if (!w.norm) { w.norm = TR.createNormalizer(); w.trOff = 0; reset = true; }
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
  function needsOf(w, t) {
    if (!t.needsInput) return null;
    const key = (t.outTotal || 0) + ":" + t.needsInput.at;
    if (w.needsKey !== key) { w.needsKey = key; w.dialog = parseDialog(String(t.buf || "").slice(-8000)); }
    const d = w.dialog;
    return { kind: /elicit|question/i.test(String(t.needsInput.type)) ? "question" : "permission", message: String(t.needsInput.message || ""), at: t.needsInput.at, question: d ? d.question : "", options: d ? d.options : [], choices: d ? d.choices : [] };
  }
  function summaryOf(w, t) {
    const i = terms.info(t), status = statusOf(w, t);
    return { id: t.id, name: i.name, cwd: i.cwd, project: projectOf(i.cwd), account: i.account || "", model: i.model || w.model || "", permissionMode: w.permMode || i.permissionMode, source: i.source, status,
      needs: status === "needs_you" ? needsOf(w, t) : null, failure: status === "failed" ? w.failure : null, live: !!i.live, pid: i.pid || null, turns: i.turns || 0, sid: i.sid || null,
      title: w.title || null, createdAt: i.createdAt, lastActiveAt: i.lastActiveAt || null, exitCode: i.exitCode == null ? null : i.exitCode };
  }

  // Recompute one terminal; tell whoever needs to know (subscribers, everyone for the compact state, web push).
  function update(w) {
    const t = terms.get(w.id); if (!t) return dropWatcher(w.id);
    readEvents(w, t);
    let items = [];
    if (hot(w)) {
      const r = syncTranscript(w, t);
      if (r && w.subs.size) { if (r.reset) { const snap = snapshotOf(w, 300); toSubs(w, { type: "v2_term_snapshot", id: w.id, summary: summaryOf(w, t), ...snap }); } else items = r.changed; }
    } else { if (w.norm) { w.norm = null; w.trFile = null; w.trOff = 0; } scanTitle(w, t); }
    if (items.length && w.subs.size) toSubs(w, { type: "v2_term_items", id: w.id, upserts: items });
    const s = summaryOf(w, t), json = JSON.stringify(s);
    if (json === w.last) return;
    const prev = w.last ? JSON.parse(w.last) : null; w.last = json;
    toSubs(w, { type: "v2_term_status", id: w.id, summary: s });
    if (!prev || prev.status !== s.status || prev.name !== s.name || prev.project !== s.project || (prev.needs && prev.needs.at) !== (s.needs && s.needs.at) || (prev.failure && prev.failure.at) !== (s.failure && s.failure.at))
      bcast({ type: "v2_term_state", id: s.id, status: s.status, needs: s.needs, failure: s.failure, name: s.name, project: s.project });
    if (prev) pushFor(w, prev, s);
  }
  function pushFor(w, prev, s) {                  // the first look at a terminal (server start) never notifies
    if (!push) return;
    const name = s.name || s.project || s.id, acct = s.account ? " (" + s.account + ")" : "";
    const go = (n) => { try { Promise.resolve(push.notify(n)).catch((e) => log("terminal bridge: push failed: " + e.message)); } catch (e) { log("terminal bridge: push failed: " + e.message); } };
    if (s.status === "needs_you" && (prev.status !== "needs_you" || (prev.needs && prev.needs.at) !== s.needs.at))
      go({ kind: "needs_you", title: name + acct, body: s.needs.kind === "question" ? "Has a question for you" : "Needs your approval", tag: s.id + ":needs:" + s.needs.at });
    else if (s.status === "failed" && (prev.status !== "failed" || (prev.failure && prev.failure.at) !== s.failure.at))
      go({ kind: "failed", title: name + acct, body: failBody(s.failure), tag: s.id + ":failed:" + s.failure.at });
    else if (s.status === "idle" && prev.status === "running")
      go({ kind: "finished", title: name + acct, body: "Finished its turn", tag: s.id + ":finished:" + s.turns });
  }
  function tick() {
    const ids = new Set(); for (const i of terms.list()) { ids.add(i.id); watcherFor(i.id); }
    for (const id of [...W.keys()]) if (!ids.has(id)) dropWatcher(id);
    for (const w of W.values()) { try { update(w); } catch (e) { log("terminal bridge: " + w.id + ": " + e.message); } }
  }
  function start() { if (timer) return; tick(); timer = setInterval(tick, pollMs); if (timer.unref) timer.unref(); }
  function stop() { if (timer) clearInterval(timer); timer = null; for (const id of [...W.keys()]) dropWatcher(id); }

  // ---- snapshots
  function snapshotOf(w, limit) {
    const t = terms.get(w.id); if (t) syncTranscript(w, t);
    const all = TR.mergeMarkers(w.norm ? w.norm.items() : [], w.markers), snap = TR.snapshot(all, limit);
    return { items: snap.items, truncatedBefore: snap.truncatedBefore, stats: { ...TR.contextStats(all), title: w.title || null, partial: w.partialRead } };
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
  function saveImages(id, images) {
    let checked; try { checked = checkImages(images); } catch (e) { throw bad(e.message); }       // the one image rule (images.js)
    const dir = path.join(dataDir, "term-images"), out = [];
    for (const im of checked) {
      fs.mkdirSync(dir, { recursive: true }); const f = path.join(dir, id + "-" + now() + "-" + crypto.randomBytes(3).toString("hex") + "." + IMAGE_TYPES[im.mimeType]); fs.writeFileSync(f, im.buf); out.push(f);
    }
    return out;
  }
  async function opSend(m) {
    const { t, w } = need(m.id, { running: true });
    if (t.needsInput) throw bad("answer the open question first", "busy");
    const text = typeof m.text === "string" ? m.text : "";
    if (text.length > 100000) throw bad("message too large");
    const files = saveImages(t.id, m.images);
    const full = (files.map((f) => "[image: " + f + "]").join("\n") + (files.length && text ? "\n" : "") + text).trim();
    if (!full) throw bad("empty message");
    await terms.submit(t.id, full); setImmediate(() => update(w)); return { op: "send" };
  }
  function opInterrupt(m) {
    const { t, w } = need(m.id, { running: true });
    const ts = t.turnStart; terms.write(t.id, "\x1b");
    const tm = setTimeout(() => { if (t.p && t.status === "busy" && t.turnStart === ts) { t.status = "idle"; t.idleSince = now(); t.needsInput = null; } update(w); }, interruptMs); if (tm.unref) tm.unref();   // Esc fires no Stop hook, so the turn is marked finished here (as terminals.js does)
    return { op: "interrupt" };
  }
  function opAnswer(m) {
    const { t, w } = need(m.id, { running: true });
    if (!t.needsInput) throw bad("nothing is waiting for an answer", "no_prompt");
    const choice = String(m.choice || ""); if (!["allow_once", "allow_task", "deny", "option"].includes(choice)) throw bad("choice must be allow_once, allow_task, deny or option");
    const dialog = parseDialog(String(t.buf || "").slice(-8000));
    if (!dialog) throw bad("the question is not on the screen (answer it in the terminal)", "no_prompt");
    const opt = pickOption(dialog, choice, m.n | 0); if (!opt) throw bad(choice === "option" ? "that option is not on the screen" : "this prompt does not offer " + choice, "not_offered");
    terms.write(t.id, String(opt.n)); setImmediate(() => update(w)); return { op: "answer", n: opt.n };
  }
  function cwdFor(m) {
    if (m.project != null && m.project !== "") { if (m.project === "~") return home; const p = projScan().find((x) => x.name === m.project); if (!p) throw bad("unknown project"); return p.path; }
    if (typeof m.cwd === "string" && m.cwd) {                         // never an arbitrary path: the home folder or inside a project pi-web itself lists
      if (home && norm(m.cwd) === norm(home)) return m.cwd;
      if (projScan().some((p) => inside(m.cwd, p.path))) return path.resolve(m.cwd);
      throw bad("that folder is not a registered project");
    }
    throw bad("a project or folder is required");
  }
  async function makeWorktree(cwd, spec) {
    let top; try { top = (await git(["rev-parse", "--show-toplevel"], cwd)).trim(); } catch { throw bad("that folder is not a git repository", "not_git"); }
    const want = spec && typeof spec === "object" ? spec.name : "", base = slug(want) || crypto.randomBytes(3).toString("hex");
    let short = base, n = 1; while (fs.existsSync(path.join(wtRoot, short))) short = base + "-" + ++n;
    const dest = path.join(wtRoot, short);
    try { fs.mkdirSync(wtRoot, { recursive: true }); await git(["worktree", "add", "-b", "pi/" + short, dest], top); } catch (e) { throw bad("could not make the worktree: " + String((e && (e.stderr || e.message)) || e).trim().slice(0, 200), "failed"); }
    const rel = path.relative(top, cwd); return { cwd: rel && !rel.startsWith("..") ? path.join(dest, rel) : dest, branch: "pi/" + short, dir: dest };
  }
  async function opCreate(m) {
    const account = m.account ? String(m.account) : defaultAccount() || ""; if (account && !accounts.includes(account)) throw bad("unknown account", "unknown_account");
    let cwd = cwdFor(m), wt = null; if (m.worktree) { wt = await makeWorktree(cwd, m.worktree); cwd = wt.cwd; }
    let t;
    try { t = terms.create({ cwd, name: m.name ? String(m.name).slice(0, 60) : m.project && m.project !== "~" ? String(m.project) : undefined, model: m.model, permissionMode: m.permissionMode || "default", account, source: "ui" }); }
    catch (e) { throw bad(String((e && e.message) || e).slice(0, 300), e && e.noRetry ? "bad_request" : "failed"); }
    log("terminal bridge: new " + t.id + " " + cwd + (wt ? " (worktree " + wt.branch + ")" : ""));
    const first = typeof m.text === "string" ? m.text.slice(0, 100000) : "";
    if (first.trim()) terms.waitReady(t).then(() => terms.submit(t.id, first)).catch((e) => log("terminal bridge: " + t.id + ": first message not sent: " + String((e && e.message) || e).slice(0, 200)));
    const w = watcherFor(t.id); update(w);
    return { type: "v2_term_created", terminal: JSON.parse(w.last), worktree: wt ? { branch: wt.branch, dir: wt.dir } : null };
  }
  function opResume(m) { const { t } = need(m.id); try { terms.resume(t.id); } catch (e) { throw bad(String((e && e.message) || e).slice(0, 300), "failed"); } return { op: "resume" }; }
  function opStop(m) { const { t } = need(m.id); terms.kill(t.id); return { op: "stop" }; }

  // ---- account swap: the work is terminal-move.js; this adds the transcript view (marker, hand-off text) and the HTTP error codes
  const mover = createMover({ terms, accounts, usage: o.usage, limitPct: o.limitPct, bcast, log, now, hooks: {
    beforeCopy(id) { const t = terms.get(id), w = watcherFor(id); if (t && w && !hot(w)) { w.hotUntil = now() + HOT_MS; syncTranscript(w, t); } },
    handoffInfo(id) {                                                   // the last request and the last reply, from the transcript this bridge already tails
      const w = W.get(id), items = w && w.norm ? w.norm.items().filter((i) => i.type === "message" && !i.sidechain) : [];
      const last = (role) => { for (let i = items.length - 1; i >= 0; i--) if (items[i].role === role) { const x = items[i].blocks.find((b) => b.type === "text"); if (x) return x.text; } return ""; };
      return { ask: last("user"), said: last("assistant") };
    },
    marker(tid, mk) { const mw = watcherFor(tid); if (!mw) return; mw.markers.push(mk); if (mw.subs.size) toSubs(mw, { type: "v2_term_items", id: tid, upserts: [mk] }); },
    changed(id) { const w = watcherFor(id); if (w) update(w); },
  } });
  const MOVE_CODE = { same_account: "bad_request", resume_failed: "failed" };
  const asBridge = (e) => { if (e instanceof BridgeError) return e; const c = MOVE_CODE[e && e.code] || (e && e.code); return new BridgeError(CODES.includes(c) ? c : "failed", String((e && e.message) || e)); };
  async function swap(id, to, { reason = "user", ...rest } = {}) {
    need(id);
    try { return await mover.move(id, to, { reason, ...rest }); } catch (e) { throw asBridge(e); }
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
        case "interrupt": { const r = opInterrupt(m); out({ type: "v2_term_ack", id: m.id, ...r }); break; }
        case "answer": { const r = opAnswer(m); out({ type: "v2_term_ack", id: m.id, ...r }); break; }
        case "create": out({ ...(await opCreate(m)) }); break;
        case "resume": { const r = opResume(m); out({ type: "v2_term_ack", id: m.id, ...r }); status(m.id); break; }
        case "stop": { const r = opStop(m); out({ type: "v2_term_ack", id: m.id, ...r }); status(m.id); break; }
        default: throw bad("unknown message " + m.type);
      }
    } catch (e) {
      const code = e instanceof BridgeError && CODES.includes(e.code) ? e.code : "failed";
      out({ type: "v2_term_error", id: typeof m.id === "string" ? m.id : undefined, op, error: String((e && e.message) || e).slice(0, 300), code });
    }
  }

  // ---- HTTP (mounted by v2/index.js under /api/v2/term*, after the gates; the POST needs writeAllowed)
  async function handleApi(req, res, url, { readJson, needPost, sendJson }) {
    const p = url.pathname;
    if (p === "/api/v2/term") {
      if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "GET only" });
      return sendJson(res, 200, { ok: true, terminals: summaries(), accounts: await accountRows() });
    }
    const m = /^\/api\/v2\/term\/(t\d{1,8})\/(transcript|swap)$/.exec(p);
    if (!m) return sendJson(res, 404, { ok: false, error: "not found" });
    try {
      if (m[2] === "transcript") {
        if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "GET only" });
        const r = snapshot(m[1], parseInt(url.searchParams.get("limit"), 10) || 300);
        return sendJson(res, 200, { ok: true, ...r });
      }
      if (!needPost(req, res)) return;
      const body = await readJson(req, 4096);
      // reason "user" (the Move sheet) or "guard" (the usage guard's question, answered through terminal-guard.js; an empty `to` means stay)
      const reason = body.reason == null ? "user" : String(body.reason);
      if (reason !== "user" && reason !== "guard") throw bad("reason must be user or guard");
      if (reason === "guard") {
        if (!guard) throw bad("the usage guard is off", "no_prompt");
        try { return sendJson(res, 200, await guard.choose(m[1], String(body.to || ""))); } catch (e) { throw asBridge(e); }
      }
      const { carryOn, ...r } = await swap(m[1], String(body.to || ""));      // the prompt text is for in-process callers, not the browser
      return sendJson(res, 200, r);
    } catch (e) {
      if (e instanceof BridgeError) return sendJson(res, HTTP[e.code] || 500, { ok: false, error: e.message, code: e.code });
      throw e;
    }
  }

  return { start, stop, tick, handleWs, handleApi, snapshot, swap, move: (id, to, opts) => swap(id, to, opts), summaries, _W: W, _parseDialog: parseDialog };
}

module.exports = { createBridge, parseDialog, pickOption, screenText, failureOf, classify };
