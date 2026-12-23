"use strict";
// GitHub Copilot CLI writes <COPILOT_HOME>/session-state/<session id>/events.jsonl while it runs. This turns those lines into the same
// hook-style events a Claude terminal gets from terminal-hook.js (SessionStart, UserPromptSubmit, Stop, Notification ...), so terminals.js and
// v2/terminal-bridge.js drive status, "needs you" and the finished-turn reply the same way for both CLIs.
//
//   const tr = createTranslator(); tr.push(rawLine) -> [hookEvent, ...]
//
// Copilot has no single "turn finished" event: assistant.turn_start/turn_end wrap every model call, and a prompt with tool use is several of them.
// The turn is over at an assistant.turn_end whose assistant.message asked for no tools. Observed with copilot 1.0.114.
const MODE_OF = { interactive: "default", plan: "plan", autopilot: "acceptEdits" };        // Copilot's session modes, named as the chat's mode chip names them

const clip = (s, n) => String(s == null ? "" : s).slice(0, n);

function permissionText(r) {
  if (!r || typeof r !== "object") return "a permission prompt";
  const what = r.fullCommandText || r.intention || r.path || r.fileName || r.url || r.toolName || r.serverName || "";
  return clip((r.kind ? r.kind + ": " : "") + what, 280) || "a permission prompt";
}

function createTranslator() {
  let sid = null, text = "", tools = false, mode = null;
  const out = (ev, at) => ({ ...ev, t: at, ...(mode ? { permission_mode: mode } : {}) });

  function push(raw) {
    let j; try { j = JSON.parse(raw); } catch { return []; }
    if (!j || typeof j.type !== "string") return [];
    const d = j.data && typeof j.data === "object" ? j.data : {}, at = Date.parse(j.timestamp || "") || Date.now(), ev = [];
    switch (j.type) {
      case "session.start": sid = d.sessionId || sid; ev.push(out({ hook_event_name: "SessionStart", session_id: sid }, at)); break;
      case "session.resume": ev.push(out({ hook_event_name: "SessionStart", ...(d.selectedModel ? { model: String(d.selectedModel) } : {}) }, at)); break;
      case "session.model_change": if (d.newModel) ev.push(out({ hook_event_name: "ModelChange", model: String(d.newModel) }, at)); break;
      case "session.mode_changed": mode = MODE_OF[d.newMode] || mode; ev.push(out({ hook_event_name: "ModeChange" }, at)); break;
      case "session.permissions_changed": mode = d.allowAllPermissions ? "bypassPermissions" : mode === "bypassPermissions" ? "default" : mode; ev.push(out({ hook_event_name: "ModeChange" }, at)); break;
      case "user.message": text = ""; tools = false; ev.push(out({ hook_event_name: "UserPromptSubmit", prompt: clip(d.content, 100000), prompt_id: d.messageId || null }, at)); break;
      case "assistant.message": {
        if (d.model && !d.parentToolCallId) ev.push(out({ hook_event_name: "ModelRunning", model: String(d.model) }, at));      // the model on a main-thread answer
        const calls = Array.isArray(d.toolRequests) ? d.toolRequests.length : 0;
        tools = calls > 0; if (typeof d.content === "string" && d.content.trim()) text = d.content; break;
      }
      case "assistant.turn_end": if (!tools) ev.push(out({ hook_event_name: "Stop", last_assistant_message: text }, at)); break;
      case "abort": ev.push(out({ hook_event_name: "Abort" }, at)); break;
      case "permission.requested": ev.push(out({ hook_event_name: "Notification", notification_type: "permission_prompt", message: permissionText(d.permissionRequest), request_id: d.requestId || null }, at)); break;
      case "permission.completed": ev.push(out({ hook_event_name: "PermissionResolved", request_id: d.requestId || null }, at)); break;
      case "session.shutdown": ev.push(out({ hook_event_name: "SessionEnd" }, at)); break;
      default: break;
    }
    return ev;
  }
  return { push };
}

module.exports = { createTranslator, MODE_OF, permissionText };
