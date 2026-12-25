// Permission prompts answered from the chat, through Claude Code's PermissionRequest hook (verified in Claude Code 2.1.329: the hook runs just before a permission
// dialog would show, gets { tool_name, tool_input, permission_suggestions } on stdin and may print
// { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "allow" | "deny", message?, updatedPermissions? } } }; printing nothing leaves the dialog to Claude Code).
//
// How the two sides talk (plain files in <dataDir>/<terminal id>.perm/, nothing on the network):
//   alive            the server touches it (every ALIVE_MS / 4 at most 2 s from the timer, src/terminals/status.ts); a hook that finds it stale (the server is gone) answers nothing at once, so the terminal's own dialog shows
//   <rid>.req.json   written by the hook: what is being asked (tool, a trimmed preview, whether "allow for this session" is on offer, the hook's pid)
//   <rid>.res.json   written by the server when the person answers: { behavior: "allow" | "deny" | "defer", message?, always? }
// Fail-closed in the sense that matters: the hook never answers "allow" by itself. No answer, a dead server, a timeout, a question or plan tool: nothing is printed and
// Claude Code shows its own dialog, which the screen-reading path (v2/screen-needs.js) still handles.
const fs = require("fs"), path = require("path");
const { dirChangeCount, rewatch, SLOW_MS } = require("../src/lib/file-changes.ts");

// Claude's own questions and plan approval go through the same permission step. Answering them here would answer FOR the person, so they are never held.
const NEVER_HOLD = new Set(["AskUserQuestion", "ExitPlanMode"]);
const ALIVE_MS = Number(process.env.BYX_PERM_ALIVE_MS) || 8000;          // (tests shorten it) the server's heartbeat must be this fresh when the hook starts, and stay under 2x this while it waits
const PREVIEW_MAX = 4000;
const TOUCH_MS = Math.max(25, Math.min(2000, ALIVE_MS / 4));               // a lazy touch (the timer's) is skipped when the last one is younger than this: well inside ALIVE_MS
const RID = /^[0-9a-z]{6,24}$/;

const trim = (s, n) => (typeof s === "string" ? s : String(s == null ? "" : s)).slice(0, n);
const pretty = (v) => { try { return typeof v === "string" ? v : JSON.stringify(v, null, 2); } catch { return ""; } };

/** The permission_suggestions Claude Code offered that last only for this session (never one that would be written to a settings file). */
function sessionSuggestions(list) {
  return (Array.isArray(list) ? list : []).filter((s) => s && typeof s === "object" && s.destination === "session").slice(0, 5);
}
// The structured copy of the input the card draws from: always valid JSON data, whatever was asked.
const STR_MAX = 4000, ITEMS_MAX = 40, DEPTH_MAX = 4, JSON_MAX = 16000, KEY_MAX = 200;
const KEY_FIELDS = ["command", "file_path", "path", "url"];      // they get their room first, so a long field cannot push them out
/** -> { input, cut }: cut is true when anything was shortened or dropped. */
function limitInput(value) {
  let left = JSON_MAX, cut = false;
  const size = (v) => JSON.stringify(v).length;
  function walk(v, depth) {      // -> the copy, or undefined when nothing of it fits
    if (typeof v === "string") {
      let s = v.length > STR_MAX ? v.slice(0, STR_MAX) : v;
      while (s && size(s) > left) s = s.slice(0, Math.floor((s.length * Math.max(0, left - 2)) / size(s)));
      if (s.length < v.length) cut = true;
      if (size(s) > left) return undefined;
      left -= size(s); return s;
    }
    if (v === null || typeof v === "boolean" || typeof v === "number") { const n = size(v); if (n > left) { cut = true; return undefined; } left -= n; return v; }
    if (typeof v !== "object" || depth > DEPTH_MAX || left < 2) { cut = true; return undefined; }
    left -= 2;
    const list = Array.isArray(v);
    let keys = list ? v.map((_, i) => i) : Object.keys(v).filter((k) => k !== "__proto__");
    if (!list && keys.length < Object.keys(v).length) cut = true;
    if (!list) keys = [...KEY_FIELDS.filter((k) => keys.includes(k)), ...keys.filter((k) => !KEY_FIELDS.includes(k))];
    if (keys.length > ITEMS_MAX) { keys = keys.slice(0, ITEMS_MAX); cut = true; }
    const out = list ? [] : {};
    for (const k of keys) {
      const name = list ? "" : String(k).slice(0, KEY_MAX), cost = list ? 1 : size(name) + 2;      // the comma, and the key with its colon
      if (name.length < String(list ? "" : k).length) cut = true;
      if (cost >= left) { cut = true; break; }
      left -= cost;
      const x = walk(v[k], depth + 1);
      if (x === undefined) { left += cost; continue; }
      if (list) out.push(x); else out[name] = x;
    }
    if (list) return out;
    // in the order the call has them: the dialog lists them so, and v2/about-request.js compares the two
    const back = {}; for (const k of Object.keys(v)) { const name = k.slice(0, KEY_MAX); if (Object.hasOwn(out, name)) back[name] = out[name]; }
    return back;
  }
  const input = walk(value, 1);
  return { input: input === undefined ? {} : input, cut };
}
const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
/** The optional fields a request file may carry, only when present and well-shaped, with the limits applied again. */
function inputFields(r) {
  const out = {};
  if (plain(r.input)) { const l = limitInput(r.input); out.input = l.input; if (l.cut || r.inputCut === true) out.inputCut = true; }
  if (typeof r.cwd === "string" && r.cwd) out.cwd = r.cwd.slice(0, 400);
  return out;
}

/** What the hook stores for the server: enough to draw the card, never the whole input (a Write call can carry megabytes). */
function describe(input) {
  const j = input && typeof input === "object" ? input : {}, ti = j.tool_input && typeof j.tool_input === "object" ? j.tool_input : {};
  const first = ti.command || ti.file_path || ti.url || ti.path || ti.pattern || ti.query || "";
  const l = limitInput(ti);
  return { input: l.input, inputCut: l.cut, ...(typeof j.cwd === "string" ? { cwd: j.cwd.slice(0, 400) } : {}), tool: trim(j.tool_name, 80), label: trim(first, 300), preview: trim(pretty(ti), PREVIEW_MAX), canAlways: sessionSuggestions(j.permission_suggestions).length > 0, agent: trim(j.agent_id, 80) };
}
/** The hook's stdout for an answer, or null when nothing should be printed (defer, or an answer that does not make sense). */
function decisionOutput(res, suggestions) {
  if (!res || typeof res !== "object") return null;
  if (res.behavior === "deny") return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision: { behavior: "deny", message: trim(res.message, 2000) || "The person denied this in the Byx chat." } } };
  if (res.behavior === "allow") {
    const decision = { behavior: "allow" }, ups = res.always ? sessionSuggestions(suggestions) : [];
    if (ups.length) decision.updatedPermissions = ups;
    return { hookSpecificOutput: { hookEventName: "PermissionRequest", decision } };
  }
  return null;
}
// The ask rule (server/terminals.js) has this tool asked every time, so "don't ask again this session" would do nothing.
const ALWAYS_ASKED = "mcp__byx-browser__open_my_chrome";
/** The numbered choices the chat card draws for a held request. Same shape as a dialog read off the screen, so the card needs no special case. */
function optionsOf(req) {
  const out = [{ n: 1, label: "Yes", choice: "allow_once", via: "allow" }];
  if (req && req.canAlways && req.tool !== ALWAYS_ASKED) out.push({ n: out.length + 1, label: "Yes, and don't ask again this session", choice: "allow_task", via: "always" });
  out.push({ n: out.length + 1, label: "No", choice: "deny", via: "deny" });
  out.push({ n: out.length + 1, label: "Answer in the terminal instead", choice: null, via: "defer" });
  return out;
}

const writeAtomic = (file, text) => { const tmp = file + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, text); fs.renameSync(tmp, file); };
const isAlive = (pid) => { if (!(pid > 0)) return false; try { process.kill(pid, 0); return true; } catch (e) { return e.code === "EPERM"; } };

/** The server's side. One per terminal. `dir` is that terminal's .perm folder. */
function createPermBroker({ dir, now = Date.now, alive = isAlive, log = () => {} }) {
  const aliveFile = path.join(dir, "alive");
  const rm = (f) => { try { fs.unlinkSync(f); } catch { /* already gone */ } };
  const names = () => { try { return fs.readdirSync(dir); } catch { return []; } };
  function wipe() { for (const n of names()) if (n !== "alive") rm(path.join(dir, n)); }
  let touchedAt = 0, seen = null, fullAt = 0, held = true;
  /** The heartbeat. lazy (the timer): skipped when the last one is under TOUCH_MS old. The folder is made only when the file is not there. */
  // The timer's touch is asynchronous (on a busy Windows box a synchronous utimes was seen to block the event loop for over a second); a direct one is synchronous, as before.
  const touch = ({ lazy = false } = {}) => {
    const t = now(); if (lazy && t - touchedAt < TOUCH_MS) return; touchedAt = t;
    if (lazy) { const d = new Date(t); fs.utimes(aliveFile, d, d, (e) => { if (e) fs.mkdir(dir, { recursive: true }, () => fs.writeFile(aliveFile, "", (e2) => { if (e2) log("perm: cannot touch " + aliveFile + ": " + e2.message); })); }); return; }
    try { const d = new Date(t); try { fs.utimesSync(aliveFile, d, d); } catch { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(aliveFile, ""); } } catch (e) { log("perm: cannot touch " + aliveFile + ": " + e.message); }
  };
  /** Fresh start (the terminal is launching): stale requests from a previous run would show as questions nobody is waiting on. */
  function prepare() { try { fs.mkdirSync(dir, { recursive: true }); } catch { /* touch() reports */ } rewatch(dir); seen = null; held = true; wipe(); touch(); }
  /** The oldest request whose hook is still alive, or null. Requests whose hook died (Esc, the turn was cancelled) are cleaned up.
   *  lazy (the timer): when the last look found no request at all and the OS reported nothing new in the folder (src/lib/file-changes.ts; the heartbeat does not count),
   *  the folder is not read again until SLOW_MS has passed. While a request is there every look is a full one (its hook may die, or the answer may be picked up). */
  function poll({ lazy = false } = {}) {
    const c = dirChangeCount(dir, ["alive"]), t = now();
    if (lazy && !held && c !== null && c === seen && t - fullAt < SLOW_MS) return null;
    seen = c; fullAt = t; held = false;
    let best = null;
    for (const n of names()) {
      if (/\.req\.json$/.test(n)) held = true;
      const m = /^([0-9a-z]+)\.req\.json$/.exec(n); if (!m || !RID.test(m[1])) continue;
      const f = path.join(dir, n); let r; try { r = JSON.parse(fs.readFileSync(f, "utf8")); } catch { continue; }       // half-written: the next tick sees it whole
      if (!r || r.rid !== m[1]) { rm(f); continue; }
      if (!alive(r.pid)) { rm(f); rm(path.join(dir, m[1] + ".res.json")); continue; }
      if (fs.existsSync(path.join(dir, m[1] + ".res.json"))) continue;      // already answered: the hook is about to pick the answer up and remove both files
      if (!best || r.at < best.at) best = r;
    }
    return best ? { rid: best.rid, at: Number(best.at) || now(), tool: trim(best.tool, 80), label: trim(best.label, 300), preview: trim(best.preview, PREVIEW_MAX), canAlways: !!best.canAlways, agent: trim(best.agent, 80), ...inputFields(best) } : null;
  }
  /** Answer one request: behavior "allow" ("always": for this session), "deny" (with a message for Claude) or "defer" (let Claude Code ask). false when it is not pending. */
  function answer(rid, { behavior, message, always } = {}) {
    if (!RID.test(String(rid)) || !["allow", "deny", "defer"].includes(behavior)) return false;
    if (!fs.existsSync(path.join(dir, rid + ".req.json"))) return false;
    try { writeAtomic(path.join(dir, rid + ".res.json"), JSON.stringify({ behavior, ...(message ? { message: trim(message, 2000) } : {}), ...(always ? { always: true } : {}) })); return true; }
    catch (e) { log("perm: cannot answer " + rid + ": " + e.message); return false; }
  }
  /** Hand every waiting hook back to Claude Code (the terminal is being stopped, or the server is shutting down). */
  function releaseAll() { for (const n of names()) { const m = /^([0-9a-z]+)\.req\.json$/.exec(n); if (m && RID.test(m[1])) answer(m[1], { behavior: "defer" }); } }
  return { dir, prepare, touch, poll, answer, releaseAll, wipe };
}

module.exports = { createPermBroker, describe, decisionOutput, optionsOf, sessionSuggestions, NEVER_HOLD, ALIVE_MS };
