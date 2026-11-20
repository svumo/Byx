// Loaders for the real APIs that Fleet, Library and the attach picker use. Each one returns plain data (or null when the
// server did not answer), never throws, and uses only endpoints that exist today:
//   GET /api/v2/skills, GET/POST /api/v2/attachments, GET /api/terminals (+ POST actions), GET /api/servers (+ POST check),
//   GET /api/library, GET /api/library/item, and the ws messages wf_overview, wf_mem_list, wf_mem_get.
import { getJson, postJson } from "./socket.js";

export const loadSkills = async () => { const j = await getJson("/api/v2/skills"); return j && j.ok ? j.skills || [] : null; };
export const loadAttach = async () => { const j = await getJson("/api/v2/attachments"); return j && j.ok ? j.data || {} : null; };
export const setAttach = (scope, type, id, mode) => postJson("/api/v2/attachments", { scope, type, id, mode });
export const loadTerminals = async () => { const j = await getJson("/api/terminals"); return j && j.ok ? j : null; };
export const loadPrompts = async () => { const j = await getJson("/api/v2/prompts"); return j && j.ok ? j.prompts || [] : null; };
export const savePrompt = (id, title, body) => postJson("/api/v2/prompts", id ? { op: "update", id, title, body } : { op: "create", title, body });
export const deletePrompt = (id) => postJson("/api/v2/prompts", { op: "delete", id });
export const loadLibrary = async () => { const j = await getJson("/api/library"); return j && j.ok ? j : null; };
export const loadLibraryItem = async (type, id) => getJson("/api/library/item?type=" + encodeURIComponent(type) + "&id=" + encodeURIComponent(id));
export const terminalAction = (action, id) => postJson("/api/terminals/" + action, { id });
// Take over a conversation open in a Claude Code terminal outside pi-web: the server closes that process and resumes the conversation here. A row of ours goes by its terminal id, an outside session with no row by its conversation id.
export const takeOverTerminal = (a) => postJson("/api/terminals/takeover", a && a.terminal ? { id: a.id } : { sid: a && a.id });
// Re-auth: pi-web starts a throwaway sign-in terminal for the account (the server drives it: the link appears in terminal.login.url), then the code from the sign-in page goes back through login-code.
export const startLogin = (account) => postJson("/api/terminals/login", { account });
export const sendLoginCode = (id, code) => postJson("/api/terminals/login-code", { id, code });
export const checkServer = (alias) => postJson("/api/servers/check", { alias });
export const addServer = (fields) => postJson("/api/servers/add", fields);      // appends one Host block to ~/.ssh/config (the server validates every field)
export const loadServerDetail = (alias) => getJson("/api/servers/detail?alias=" + encodeURIComponent(alias));

export async function loadWorkflows(ws) {
  const r = await ws.call({ type: "wf_overview" });
  return r && r.ok ? { workflows: r.workflows || [], projects: r.projects || [], mcp: r.mcp || [] } : null;
}
export async function loadMemory(ws) {
  const r = await ws.call({ type: "wf_mem_list" });
  return r && r.ok ? r.memory || [] : null;
}
export async function loadMemoryText(ws, scope) {
  const r = await ws.call({ type: "wf_mem_get", scope });
  return r && r.ok && r.memory ? r.memory : null;
}
