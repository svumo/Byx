// Loaders for the real APIs that Fleet, Library and the attach picker use. Each one returns plain data (or null when the
// server did not answer), never throws, and uses only endpoints that exist today:
//   GET /api/v2/skills, GET/POST /api/v2/attachments, GET /api/terminals (+ POST actions), GET /api/servers (+ POST check),
//   GET /api/v2/mcp (read-only), GET /api/library and GET /api/library/item.
import { getJson, postJson } from "./socket.js";
import { isReduced } from "./readOnlyView.js";

export const loadSkills = async () => { const j = await getJson("/api/v2/skills"); return j && j.ok ? j.skills || [] : null; };
export const loadAttach = async () => { const j = await getJson("/api/v2/attachments"); return j && j.ok ? j.data || {} : null; };
export const setAttach = (scope, type, id, mode) => postJson("/api/v2/attachments", { scope, type, id, mode });
export const loadTerminals = async () => { const j = await getJson("/api/terminals"); return j && j.ok ? j : null; };
export const loadMemoryHubs = async () => { const j = await getJson("/api/v2/claude-memory"); return j && j.ok ? { hubs: j.hubs || [], reduced: isReduced(j) } : null; };      // the Attach sheet's Memory row (one per memory folder); reduced: a Read only device gets no list
export const loadPrompts = async () => { const j = await getJson("/api/v2/prompts"); return j && j.ok ? j.prompts || [] : null; };
export const savePrompt = (id, title, body) => postJson("/api/v2/prompts", id ? { op: "update", id, title, body } : { op: "create", title, body });
export const deletePrompt = (id) => postJson("/api/v2/prompts", { op: "delete", id });
export const loadMcp = async () => { const j = await getJson("/api/v2/mcp"); return j && j.ok ? { servers: j.servers || [], file: typeof j.file === "string" ? j.file : "", hidden: isReduced(j) && j.counts ? j.counts.servers || 0 : 0 } : null; };      // hidden: how many a Read only device is not shown; file: where the server reads the list (BYX_MCP, or the profile's own default)
export const loadLibrary = async () => { const j = await getJson("/api/library"); return j && j.ok ? j : null; };
export const loadLibraryItem = async (type, id) => getJson("/api/library/item?type=" + encodeURIComponent(type) + "&id=" + encodeURIComponent(id));
export const terminalAction = (action, id) => postJson("/api/terminals/" + action, { id });
// Take over a conversation open in a Claude Code terminal outside Byx: the server closes that process and resumes the conversation here. A row of ours goes by its terminal id, an outside session with no row by its conversation id.
export const takeOverTerminal = (a) => postJson("/api/terminals/takeover", a && a.terminal ? { id: a.id } : { sid: a && a.id });
// Stop a Claude Code process running outside Byx (by its conversation id; the server closes only the process it reports for that conversation), and Stop all live (outside: also close every session running outside Byx).
export const killOutsideTerminal = (sid) => postJson("/api/terminals/kill-outside", { sid });
/** Stop for a tmux session of Byx's that no terminal owns (an orphan): the server ends its whole session and process group. */
/** Byx Desktop: delete this Local chat's copy on every Linked Server it was synced to, and never sync it again (v2/sync-out.js). */
export const forgetSynced = (id) => postJson("/api/v2/sync-out", { op: "forget", id });
export const killOrphan = (name) => postJson("/api/terminals/kill-orphan", { name });
export const killAllLive = ({ outside = false } = {}) => postJson("/api/terminals/kill-all", { outside: !!outside });
export const checkServer = (alias) => postJson("/api/servers/check", { alias });
export const addServer = (fields) => postJson("/api/servers/add", fields);      // appends one Host block to ~/.ssh/config (the server validates every field)
export const loadServerDetail = (alias) => getJson("/api/servers/detail?alias=" + encodeURIComponent(alias));
