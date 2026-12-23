"use strict";
// OpenAI Codex CLI writes <CODEX_HOME>/sessions/YYYY/MM/DD/rollout-*.jsonl while it runs (see codex-session.js). This turns those lines into the same hook-style events a
// Claude terminal gets from terminal-hook.js (SessionStart, UserPromptSubmit, Stop, StopFailure ...), so terminals.js and v2/terminal-bridge.js drive status, the finished-turn
// reply and failures the same way for every CLI.
//
//   const tr = createTranslator(); tr.push(rawLine) -> [hookEvent, ...]
//
// Every line is { timestamp, type, payload }. What is used:
//   session_meta                     -> SessionStart
//   turn_context                     -> ModelChange / ModeChange (model, approval_policy and sandbox_policy of the turn)
//   event_msg task_started           -> UserPromptSubmit        (the turn began)
//   event_msg task_complete          -> Stop                    (payload.last_agent_message is the reply), or StopFailure when it carries an error
//   event_msg turn_aborted           -> Abort                   (Esc, or the turn was replaced)
// Codex does not write approval requests to the rollout (they only exist on its screen), so "needs you" for Codex comes from reading the screen (v2/dialog.js), not from here.
const clip = (s, n) => String(s == null ? "" : s).slice(0, n);
const kebab = (s) => String(s || "").replace(/_/g, "-").toLowerCase();

/** Byx's mode name for a turn's approval policy + sandbox. "plan" = read-only sandbox (a build choice: Codex has no launch flag for its own plan mode). */
function modeOf(approval, sandbox) {
  const sb = kebab(typeof sandbox === "string" ? sandbox : sandbox && sandbox.type), ap = kebab(typeof approval === "string" ? approval : approval && approval.type);
  if (!sb && !ap) return null;
  if (sb === "danger-full-access" && ap === "never") return "bypassPermissions";
  if (sb === "read-only") return "plan";
  return "default";
}
const errText = (e) => (!e ? "" : typeof e === "string" ? e : clip(e.message || e.error || JSON.stringify(e), 500));
const { SYNTHETIC } = require("../v2/codex-transcript");
const textOf = (content) => (Array.isArray(content) ? content.map((c) => (c && typeof c.text === "string" ? c.text : "")).join("") : "");

/** @param {{ model?: string | null }} [o] model: the model this run was started with (--model), so a first turn on another one is a /model typed before it. Nothing for Auto: then the first model is just what Codex uses. */
function createTranslator({ model: started = null } = {}) {
  let sid = null, text = "", mode = null, model = started || null;
  const out = (ev, at) => ({ ...ev, t: at, ...(mode ? { permission_mode: mode } : {}) });

  function push(raw) {
    let j; try { j = JSON.parse(raw); } catch { return []; }
    if (!j || typeof j.type !== "string") return [];
    const p = j.payload && typeof j.payload === "object" ? j.payload : {}, at = Date.parse(j.timestamp || "") || Date.now(), ev = [];
    switch (j.type) {
      case "session_meta": sid = p.id || sid; ev.push(out({ hook_event_name: "SessionStart", ...(sid ? { session_id: sid } : {}) }, at)); break;
      case "turn_context": {
        const m = modeOf(p.approval_policy, p.sandbox_policy);
        if (m && m !== mode) { mode = m; ev.push(out({ hook_event_name: "ModeChange" }, at)); }
        // every turn_context says what runs; only a CHANGED one is a pick (the first of a run started with no --model is just the person's own config)
        if (p.model && String(p.model) !== model) { if (model) ev.push(out({ hook_event_name: "ModelChange", model: String(p.model) }, at)); model = String(p.model); }
        if (p.model) ev.push(out({ hook_event_name: "ModelRunning", model }, at));
        break;
      }
      case "response_item":
        if (p.type === "message" && p.role === "assistant") { const t = textOf(p.content); if (t.trim()) text = t; }
        else if (p.type === "message" && p.role === "user") { const t = textOf(p.content); if (t.trim() && !SYNTHETIC.test(t)) ev.push(out({ hook_event_name: "PromptText", prompt: t }, at)); }      // task_started does not say it
        break;
      case "event_msg":
        switch (p.type) {
          case "task_started": text = ""; ev.push(out({ hook_event_name: "UserPromptSubmit", prompt: "", prompt_id: p.turn_id || null }, at)); break;
          case "agent_message": if (typeof p.message === "string" && p.message.trim()) text = p.message; break;
          case "task_complete": {
            const err = errText(p.error);
            if (err) ev.push(out({ hook_event_name: "StopFailure", error_details: err }, at));
            else ev.push(out({ hook_event_name: "Stop", last_assistant_message: typeof p.last_agent_message === "string" && p.last_agent_message ? p.last_agent_message : text }, at));
            break;
          }
          case "turn_aborted": ev.push(out({ hook_event_name: "Abort" }, at)); break;
          case "error": { const err = errText(p.message || p); if (err) ev.push(out({ hook_event_name: "StopFailure", error_details: err }, at)); break; }
          default: break;
        }
        break;
      default: break;
    }
    return ev;
  }
  return { push };
}

module.exports = { createTranslator, modeOf };
