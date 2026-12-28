// The WebSocket protocol: every message on /ws and /term-ws, in both directions, as discriminated unions on `type`.
// Taken from the code that sends and reads them: server.js (the two sockets), v2/index.js (v2_sync), v2/terminal-bridge.js and v2/term-ws.js
// (v2_term_*), v2/livebrowser.js (v2_web_*), v2/attach-notes.js (attach_note), terminals.js (the raw stream) and web/src (the page).
//
//   WS_CLIENT_TYPES           every message type the page may send on /ws (TERM_WS_CLIENT_TYPES: on /term-ws)
//   WS_READ_ONLY_TYPES        the ones that only read, so they go without the CSRF token and a Read only device may send them: gate.js reads this list, and
//                             every other client type needs the token (SG-3). test/ws-protocol.test.js names the approved types, so adding one is an edit there too
//   checkClient(m, kind)      a parsed message: a JSON object with a string type, and the fields a known type reads in their right kinds.
//                             An unknown type is reported as such and handled as it always was (the server passes it on).
//   refusal(m, check)         what the server answers a known type whose fields are of the wrong kind (null: nothing)
//   WS_MAX_PAYLOAD, TERM_WS_MAX_PAYLOAD   the frame size caps of the two sockets (server.js writes the same numbers out, as the release gate reads them there)
//   PROTOCOL_LEVEL, MIN_CLIENT_LEVEL      the protocol level this engine speaks, and the oldest client level it still serves (spec 11, "Protocol levels")
//   hello(o) / clientTooOld(level)        the hello both doors answer (GET /api/hello, and the first message on /ws), and whether a client's level is below the minimum
//   DEVICE_ROUTES                         the Server's device API (devices.js): a Byx Desktop pairs, proves its key and fetches 15-minute access tokens through these
//   SYNC_ROUTES, SYNC_VERSION             the Server's Sync API (sync-store.js): a Byx Desktop appends its Session records with a Sync token (scope "sync")
//
// Protocol levels: one integer, raised whenever anything in this file changes what goes over the wire (a type, a field, a device route). Changes are additive only and both
// sides ignore what they do not know, so a client at an older level keeps working down to MIN_CLIENT_LEVEL (about 6 months / 3 releases back). test/protocol-level.test.js
// keeps a snapshot of this file with its level: it fails when the protocol changed and the level did not.
//
// Loaded by server.js as require("./src/protocol.ts") (see src/platform/index.ts for how that works), by v2/term-ws.js for its types
// (JSDoc, @ts-check), and by web/src/lib/socket.js and bus.js for theirs (a type-only import: nothing of this file reaches the page).

export const WS_MAX_PAYLOAD = 12 << 20;            // /ws: pictures go over it (v2_term_send, v2_term_create, v2_term_attach_image)
export const TERM_WS_MAX_PAYLOAD = 128 << 10;      // /term-ws: keystrokes and resizes only
export const PROTOCOL_LEVEL = 16;                 // 1: the first level (hello, device pairing); 2: Sync (Sync tokens, the sync routes); 3: v2_term_create signIn (a sign-in terminal; an older engine ignores it and opens a plain chat) and files in chat messages (files on v2_term_send / v2_term_create; an older engine ignores them); 4: v2_sidebar_archived (an older engine sends none: a linked Byx Desktop reads the Archived list at each connection); 5: queued / answered on the v2_term_ack of a model or mode change (an older client ignores them); 6: credentialNotes on a chat's summary (Library > Credentials; an older client shows none); 7: answer on v2_term_answer with choice "trust" (the folder-trust card's two buttons; an older engine refuses the choice); 8: one field that was always null here left the chat summary (an older client or engine is unaffected); 9: notAvailable / wanted on the v2_term_ack of a mode change, v2_term_mode_note, and a `modes` list on each account of v2_term_list (an older client ignores them; an older engine sends none, so a linked chat is offered only its server's own list); 10: turns on v2_term_state (the done sound tells one finish of a chat from the next by it; an older client ignores it, an older engine sends none); 11: activity on a chat's summary and v2_term_state (sub-agents, background jobs and monitors still running; an older client shows the chat idle); 12: v2_models / v2_models_refresh and their v2_models answer (each account's own model list; an older engine is never sent them), and resumeNote and picked on a chat's summary (an older client shows neither; an older engine sends no picked, so the running model counts as the pick); also undelivered on the v2_term_ack of an answer with a note, and needs.notes on a permission card whose engine types the note itself (an older engine sends neither: the page queues a screen prompt's note as before); and label and sig on v2_term_answer with choice "option" (the answer's words and the signature of the dialog the page shows, checked before anything is pressed; an older client sends the number alone, which means the list it was last sent; an older engine ignores them); and hold on v2_term_error (an older client keeps the message queued without showing the reason), mid on v2_term_send (the message's own id; without it a held-back message the person sent themselves comes back as failed) and firstNote on a chat's summary; 13: v2_accounts_changed (the account table changed or an account signed in: an older client ignores it and keeps its table until it reconnects; an older engine sends none) and signedIn: false on an account of GET /api/accounts (a Claude account whose folder holds no login; an older client shows no hint); 14: v2_flow_changed (a workflow run changed: the page reads it again; an older client ignores it, an older engine sends none); 15: Claude Code's own queue: directSend on a chat's summary, queue on v2_term_snapshot and v2_term_items, and v2_term_returned (an older client ignores the field; a page keeps its own queue on an older engine); 16: work on a chat's summary and v2_term_state (running sub-agents, background jobs and monitors by name), v2_term_agent_open / v2_term_agent_close with their v2_term_agent_snapshot / v2_term_agent_items, GET /api/v2/term/<id>/agents and ?agent= on the transcript and call routes (an older client ignores the field; an older engine sends none and is never sent these)
export const MIN_CLIENT_LEVEL = 1;                // the oldest client level this engine serves

/** What GET /api/hello and the first /ws message carry. features: what this engine offers beyond the level ("pairing": the device routes below, Servers only; "sync": the sync routes, unless BYX_SYNC=0). */
export interface HelloInfo { level: number; minLevel: number; version: string; features: string[] }
export const hello = (o: { version: string; features?: readonly string[] }): HelloInfo => ({ level: PROTOCOL_LEVEL, minLevel: MIN_CLIENT_LEVEL, version: String(o.version || ""), features: [...(o.features || [])] });
/** A client that says its level and is below MIN_CLIENT_LEVEL. One that says nothing (or something that is not a whole number) is not refused here: the console sends no level. */
export const clientTooOld = (level: unknown): boolean => Number.isInteger(level) && (level as number) < MIN_CLIENT_LEVEL;

// ---------------------------------------------------------------------------------------------------- the device API (a Server only; devices.js)
/** Every device route. pair/start and pair/status are the only ones a tailnet machine that is not (yet) in BYX_DEVICES may reach; every one needs the allowed login (whois). */
export const DEVICE_ROUTES = Object.freeze({
  pairStart: "/api/devices/pair/start",      // POST { name, os, publicKey } -> { requestId, code, expiresAt }
  pairStatus: "/api/devices/pair/status",    // GET ?id=<requestId> -> { state, deviceId? }
  challenge: "/api/devices/challenge",       // POST { deviceId } -> { challenge, expiresAt }
  token: "/api/devices/token",               // POST { deviceId, challenge, signature, scope? } -> { token, expiresAt, reconfirmBy, scope? }; scope sync: a Sync token (the sync routes only)
  reconfirm: "/api/devices/reconfirm",       // POST { deviceId, challenge, signature, code } -> the same as token, and the 30 days start again
  wsTicket: "/api/devices/ws-ticket",        // POST, with the access token -> { ticket, expiresInMs }: one /ws or /term-ws upgrade, ?ticket=
} as const);
export type DeviceOs = "windows" | "macos" | "linux";
export interface PairStart { name: string; os: DeviceOs; publicKey: string }
export type PairState = "pending" | "approved" | "denied" | "expired";
/** What a device signs (Ed25519) to prove it holds its key: the purpose, its id and the Server's one-time challenge, one per line. */
export const deviceProof = (purpose: "token" | "reconfirm", deviceId: string, challenge: string): string => "byx-device-proof v1\n" + purpose + "\n" + deviceId + "\n" + challenge;
/** A device request refused: "token_expired" (fetch a new token), "device_removed" (revoked: drop everything from this Server), "reconfirm_required" (30 days: a fresh code). */
export type DeviceRefusal = "token_expired" | "device_removed" | "reconfirm_required" | "bad_proof" | "wrong_machine" | "device_limit" | "rate_limited" | "bad_request" | "wrong_scope";

// ---------------------------------------------------------------------------------------------------- Sync (a Server only; sync-store.js, spec 8)
/** Every request carries Byx-Sync: SYNC_VERSION (another one gets 426 with the versions served) and a Sync token; the device is the token's, never the URL's. */
export const SYNC_VERSION = 1;
export const SYNC_ROUTES = Object.freeze({
  state: "/api/v2/sync/state",               // GET -> { records: [{ cli, sid, metaRev, parts: [{ part, gen, committed }] }], tombstoned: [{ cli, sid, gen }], quota }
  records: "/api/v2/sync/records/",          // + {cli}/{sid}/meta (PUT SyncMeta), {cli}/{sid}/parts/{part} (POST SyncChunk -> { committed, gen, duplicate? }), {cli}/{sid} (DELETE, ?tombstone=clear: Sync again)
  images: "/api/v2/sync/images/",            // + {sha256}: GET -> { have }, PUT the bytes of the picture (image/png | jpeg | gif | webp, at most 8 MiB) -> { stored | duplicate }
} as const);
export type SyncCli = "claude" | "codex" | "copilot";
/** One chunk of a part: source byte offsets (before cleaning) and the cleaned lines; sha256 is over the lines joined by "\n". */
export interface SyncChunk { gen: number; from: number; to: number; sha256: string; lines: string[] }
export interface SyncMeta { metaRev: number; recordSchema?: 1; name?: string; title?: string; cwd?: string; project?: string; model?: string; account?: string; source?: string; createdAt?: number; lastActiveAt?: number; turns?: number; ended?: boolean; deviceName?: string; engineVersion?: string; redactRules?: number }
/** A Sync request refused: 409 offset / stale_gen carry { gen, committed } (move the cursor there); 410 tombstoned (deleted on the Server: stop); 413 record_full; 507 quota, quota_total, disk_low (pause and say why). */
export type SyncRefusal = "offset" | "stale_gen" | "stale_meta" | "tombstoned" | "quota" | "quota_total" | "disk_low" | "record_full" | "too_many_records" | "body_too_large" | "line_too_large" | "bad_line" | "bad_hash" | "bad_image" | "bad_request" | "rate_limited" | "sync_disabled" | "unsupported_version" | "storage" | "not_found";

/** The request id the page puts on a message; every direct answer echoes it. */
export type Rid = string | number;
interface Req { rid?: Rid; csrf?: string }

// ---------------------------------------------------------------------------------------------------- shapes inside messages
export type TermStatus = "stopped" | "needs_you" | "running" | "starting" | "failed" | "idle";
/** What a chat needs from the person (v2/screen-needs.js): a question, a permission, a plan to approve. */
export interface TermNeeds { kind: string; at: number; [k: string]: unknown }
export interface TermFailure { at: number; [k: string]: unknown }
/** One chat as the page lists it (terminal-bridge.js summaryOf). */
export interface TermSummary {
  id: string; name?: string; cwd: string; project: string | null; account: string; model: string; permissionMode?: string; source?: string;
  status: TermStatus; needs: TermNeeds | null; failure: TermFailure | null; live: boolean; pid: number | null; turns: number;
  sid: string | null; title: string | null; createdAt?: number; lastActiveAt: number | null; exitCode: number | null; outside: unknown; needsLogin: boolean;
  /** Claude Code: a message sent while it works goes straight into its own queue */
  directSend?: boolean;
  /** Byx closed it by itself (idle too long, to make room under the cap, or for memory): "closed (idle), resume to continue" */
  closedIdle?: { at: number; why: "idle" | "recycled" | "memory" } | null;
  /** a tmux chat started by a Byx from before the live browser's key file: restart it to use its browser (B13) */
  browserRestart?: boolean;
  /** The memory watchdog: it uses 80 % of its limit (BYX_WATCHDOG_RSS_MAX) or more, in bytes. Only while it runs. */
  memWarn?: { rss: number; max: number } | null;
  /** Library > Credentials: a credential that should have been loaded into its environment at its last start and was not, one line each ("Credential x was not loaded: why"). Never a value. */
  credentialNotes?: string[];
  /** Background work still running (src/terminals/bridge/activity.ts): sent only while there is some. The page shows the chat as running ("Running · 1 monitor"). */
  activity?: TermActivity;
  /** The same work by name, running only, oldest first (src/terminals/bridge/agents.ts). Always an array for a Claude Code chat; absent for Codex, Copilot and an older engine. */
  work?: TermWork[];
  /** The model the person chose (the version it is pinned to; "auto"; "" = none), beside `model`, the one that answers. Absent from an older engine. */
  picked?: string;
  /** The model version the chat was pinned to is no longer offered: one line saying what it resumed on. */
  resumeNote?: string;
  /** why the first message of a new chat waits, or was not sent (then text is that message) */
  firstNote?: { note: string; text?: string };
}
/** One model of an account's list (v2/model-sources.js). */
export interface ModelRow { id: string; label: string; group?: string; section?: "current" | "older" | "deprecated"; resolves?: string; disabled?: boolean; why?: string }
/** Sub-agents (foreground or background), background shell jobs and monitors of a Claude Code chat. */
export interface TermActivity { subagents: number; background: number; monitors: number }
export interface TermWork { id: string; use: string; kind: "agent" | "job" | "monitor"; name: string; state: "running"; startedAt: number; parent?: string; step?: string; canOpen: boolean }
export interface TermAgentInfo { name: string; state: "running" | "finished" | "failed" | "stopped"; startedAt: number; endedAt?: number }
/** How many terminals run now, of how many may (BYX_MAX_TERMINALS), whether they run under tmux, and whether new chats are refused for critical memory pressure. */
export interface TermCapacity { running: number; max: number; tmux?: boolean; memoryLow?: boolean }
/** A transcript item (v2/transcript.js): a message, a tool call, a marker. */
export interface TranscriptItem { type: string; [k: string]: unknown }
/** The context window and the spend (terminal-bridge.js statsOf). */
export interface TermQueue { waiting: { key: string; text: string; images: number; files: number }[]; returned: number }
export interface TermStats { title: string | null; partial?: unknown; spend?: unknown; [k: string]: unknown }
/** A picture the page sends (images.js checks it). */
export interface ImageIn { [k: string]: unknown }
/** An attachment tick (v2/attachments.js validItem). */
export interface AttachItem { type: string; id: string; mode?: string }
/** One answer of Claude's question form (v2/form-answer.js). */
export interface FormAnswer { picks?: number[]; other?: string }
/** The raw terminal's own view of a terminal (terminals.js info). */
export interface TermInfo { id: string; name?: string; cwd: string; status: string; [k: string]: unknown }
/** A line of the live browser's action log. */
export interface WebLogEntry { t: number; who: string; text: string }
/** A mouse, key or text event for the live browser (livebrowser.js userInput). */
export type WebInputEvent =
  | { t: "mouse"; type: "move" | "down" | "up" | "wheel"; x: number; y: number; button?: string; clicks?: number; dx?: number; dy?: number }
  | { t: "key"; key: string; code?: string; mods?: { Alt?: boolean; Control?: boolean; Meta?: boolean; Shift?: boolean }; vk?: number; text?: string; down?: boolean }
  | { t: "text"; text: string };
import type { Snapshot, MinutePoint } from "./sysstats/types.ts";
/** An attachment note's chip (v2/attach-notes.js). */
export interface AttachNote { chat: string; file: null; at: number; text?: string; changes?: unknown[]; pending?: boolean; delivered?: boolean; cancelled?: boolean; [k: string]: unknown }

// ---------------------------------------------------------------------------------------------------- /ws: the page to the server
export type TermOp = "list" | "open" | "close" | "send" | "attach_image" | "interrupt" | "answer" | "create" | "continue" | "carry_on" | "resume" | "stop" | "model" | "mode" | "returned" | "agent_open";
export type WsClientMessage =
  | ({ type: "v2_sync" } & Req)
  | ({ type: "v2_models"; account: string } & Req)
  | ({ type: "v2_models_refresh"; account: string } & Req)
  | ({ type: "v2_term_list" } & Req)
  | ({ type: "v2_term_open"; id: string; limit?: number } & Req)
  | ({ type: "v2_term_close"; id: string } & Req)
  /** one sub-agent's conversation, read only, until the close */
  | ({ type: "v2_term_agent_open"; id: string; agent: string; limit?: number } & Req)
  | ({ type: "v2_term_agent_close"; id: string; agent: string } & Req)
  | ({ type: "v2_term_create"; account?: string; model?: string | null; permissionMode?: string; name?: string; project?: string; cwd?: string; text?: string; images?: ImageIn[]; files?: string[]; attach?: AttachItem[]; worktree?: boolean | { name?: string }; signIn?: boolean } & Req)
  | ({ type: "v2_term_send"; id: string; /** the message's own id, the same when it is sent again after "busy" */ mid?: string; text?: string; images?: ImageIn[]; files?: string[]; force?: boolean } & Req)
  | ({ type: "v2_term_answer"; id: string; choice: "allow_once" | "allow_task" | "deny" | "option" | "form" | "trust"; answer?: "yes" | "no"; n?: number; label?: string; sig?: string; note?: string; answers?: FormAnswer[]; page?: boolean } & Req)
  | ({ type: "v2_term_attach_image"; id: string; images: ImageIn[] } & Req)
  | ({ type: "v2_term_carry_on"; id: string; account?: string } & Req)
  | ({ type: "v2_term_continue"; earlierId: string | number; account?: string } & Req)
  | ({ type: "v2_term_interrupt"; id: string } & Req)
  | ({ type: "v2_term_mode"; id: string; mode: string } & Req)
  | ({ type: "v2_term_project"; id: string; project: string } & Req)
  | ({ type: "v2_term_model"; id: string; model: string } & Req)
  | ({ type: "v2_term_resume"; id: string } & Req)
  /** takes over returned messages (as many as the box has room for), or with done confirms they are in it */
  | ({ type: "v2_term_returned"; id: string; done?: string[]; room?: { images?: number; files?: number } } & Req)
  | ({ type: "v2_term_stop"; id: string } & Req)
  | ({ type: "v2_web_open"; id: string; url?: string } & Req)
  | ({ type: "v2_web_sub"; id: string } & Req)
  | ({ type: "v2_web_unsub"; id: string } & Req)
  | ({ type: "v2_web_close"; id: string } & Req)
  | ({ type: "v2_web_pause"; id: string; paused: boolean } & Req)
  | ({ type: "v2_web_view"; id: string; width: number; dpr?: number } & Req)
  | ({ type: "v2_web_nav"; id: string; action?: "reload" | "back" | "forward"; url?: string } & Req)
  | ({ type: "v2_web_input"; id: string; ev: WebInputEvent } & Req)
  | ({ type: "v2_server_usage_sub"; on: boolean } & Req)
  /** The client's own level (optional): below MIN_CLIENT_LEVEL the server answers a hello with ok: false and closes the socket (4426). */
  | ({ type: "hello"; level: number } & Req);
export type WsClientType = WsClientMessage["type"];
export type ClientMessageOf<K extends WsClientType> = Extract<WsClientMessage, { type: K }>;
export type TermWsType = Extract<WsClientType, `v2_term_${string}`>;
/** The bridge's handler map (v2/term-ws.js): one handler per v2_term_* type, each given its own message. */
export type TermHandlers<X> = { [K in TermWsType]: (m: ClientMessageOf<K>, x: X) => void | Promise<void> };

// ---------------------------------------------------------------------------------------------------- /ws: the server to the page
type Answer = { rid?: Rid };
export type TermAck = { type: "v2_term_ack"; id: string; op: TermOp; noted?: boolean; interrupted?: boolean; paths?: string[]; submitted?: boolean; n?: number; model?: string; mode?: string; changed?: boolean; restarted?: boolean; queued?: boolean; answered?: boolean; notAvailable?: boolean; wanted?: string; undelivered?: string; returned?: { key: string; text: string; images: ImageIn[]; files: { id: string; name: string; size: number }[]; note: string }[] } & Answer;
/** A mode the chat was told it would be in is not the one Claude Code is really in (Auto on an account or version without it): sent to the chat's subscribers when no ack carries it (a change queued while it worked, a chat started in Auto, Auto dropped late). */
export type TermModeNote = { type: "v2_term_mode_note"; id: string; mode: string; wanted: string; notAvailable: true };
export type TermCreated = { type: "v2_term_created"; terminal: TermSummary; worktree: { branch: string; dir: string } | null; handoff?: { from: string; turns: number; folderFellBack: boolean; cwd: string; compacted?: boolean } } & Answer;
export type WsServerMessage =
  /** The first message on every /ws socket. ok: false (and the socket closes) answers a client hello whose level is too old. */
  | ({ type: "hello"; ok?: false; error?: string } & HelloInfo)
  | { type: "ver"; v: string }
  | { type: "csrf"; token: string | null }
  | ({ type: "v2_denied"; ok: false; error: string } & Answer)
  | { type: "v2_settings"; settings: { accent: string; theme: string; density: string; [k: string]: unknown } }
  /** This login's archived terminal chats ("t:<id>"), after its sidebar settings changed: to that login's sockets only (a linked Byx Desktop mirrors the Chats section). */
  | { type: "v2_sidebar_archived"; archived: string[] }
  /** The account table changed (Settings > Accounts, a provider) or an account signed in: the page reads GET /api/accounts again. A v2_term_list follows for a linked Byx Desktop. */
  | { type: "v2_accounts_changed" }
  /** A workflow run changed (v2/flows/): the page reads GET /api/v2/flows/run again. No content, only which run and its state. */
  | { type: "v2_flow_changed"; id: string; state: string }
  | { type: "attach_pending"; pending: AttachNote[] }
  | ({ type: "attach_note" } & AttachNote)
  | ({ type: "v2_term_list"; terminals: TermSummary[]; accounts: { name: string; modes?: string[] }[]; modes: string[]; capacity?: TermCapacity } & Answer)
  | ({ type: "v2_term_snapshot"; id: string; summary: TermSummary; items: TranscriptItem[]; truncatedBefore: number; stats: TermStats; queue?: TermQueue } & Answer)
  | ({ type: "v2_term_status"; id: string; summary: TermSummary } & Answer)
  | { type: "v2_term_state"; id: string; status: TermStatus; needs: TermNeeds | null; failure: TermFailure | null; turns: number; name?: string; project: string | null; activity?: TermActivity | null; work?: TermWork[] }
  | ({ type: "v2_term_agent_snapshot"; id: string; agent: string; items: TranscriptItem[]; truncatedBefore: number; partial: boolean; task: string; info: TermAgentInfo | null } & Answer)
  | { type: "v2_term_agent_items"; id: string; agent: string; upserts: TranscriptItem[]; info: TermAgentInfo | null }
  | { type: "v2_term_items"; id: string; upserts: TranscriptItem[]; stats: TermStats; queue?: TermQueue }
  | TermCreated
  | TermAck
  | TermModeNote
  /** An account's model list: the answer to v2_models / v2_models_refresh, and pushed when a newer one was read. error: not an account a chat may be started on. failed: this Refresh could not read the list, so it is the one from before. */
  | ({ type: "v2_models"; account: string; source?: "tool" | "settings" | "builtin"; fetchedAt?: number; bundled?: boolean; failed?: boolean; defaults?: ModelRow[]; models?: ModelRow[]; error?: string } & Answer)
  | ({ type: "v2_term_error"; id?: string; op: string; error: string; code: string; /** busy: the words are for the person, next to the message that waits */ hold?: boolean } & Answer)
  | ({ type: "v2_web_state"; id: string; open: boolean; starting?: boolean; reason?: string; error?: string; url?: string; title?: string; loading?: boolean; paused?: boolean; busy?: boolean; w?: number; h?: number; log?: WebLogEntry[] } & Answer)
  | { type: "v2_web_frame"; id: string; data: string; w: number; h: number }
  | { type: "v2_web_log"; id: string; entry: WebLogEntry }
  | ({ type: "v2_web_error"; id: string; error: string } & Answer)
  /** Server usage (v2/server-usage.js), only to a socket that sent v2_server_usage_sub on: a live snapshot every 5 s, and a minute point once a minute. */
  | { type: "v2_server_usage"; snapshot?: Snapshot; minute?: MinutePoint }
  /** Desktop profile only (v2/push.js local mode): a notification for the window to show natively, sent to every connected socket. Never transcript text. */
  | { type: "v2_notify"; kind: "needs_you" | "failed" | "review" | "finished"; title: string; body: string; url: string; tag: string };
export type WsServerType = WsServerMessage["type"];
export type ServerMessageOf<K extends WsServerType> = Extract<WsServerMessage, { type: K }>;

// ---------------------------------------------------------------------------------------------------- /term-ws (one terminal per socket)
export type TermWsClientMessage = { type: "in"; data: string; csrf?: string } | { type: "resize"; cols: number; rows: number };
/** "out" is the raw stream: the PTY's output as it comes, the first one being the buffer so far. */
export type TermWsServerMessage =
  | { type: "csrf"; token: string | null }
  | { type: "hello"; info: TermInfo }
  | { type: "out"; data: string }
  | { type: "state"; info: TermInfo }
  | { type: "exit"; info: TermInfo }
  | { type: "gone" };

// ---------------------------------------------------------------------------------------------------- the validator
/** The kinds a field may be: "scalar" is a string or a number. A field that is absent (or null) is never checked: the handlers decide what is required. */
export type FieldKind = "string" | "number" | "boolean" | "array" | "object" | "scalar";
interface Spec { readOnly: boolean; fields: Readonly<Record<string, FieldKind>> }
const ID = { id: "string" } as const;
/** Every client type, whether it only reads (no CSRF token needed), and the fields its handler reads. */
const WS_CLIENT = {
  v2_sync: { readOnly: true, fields: {} },
  v2_models: { readOnly: true, fields: { account: "string" } },
  v2_models_refresh: { readOnly: false, fields: { account: "string" } },
  v2_term_list: { readOnly: true, fields: {} },
  v2_term_open: { readOnly: true, fields: { ...ID, limit: "number" } },
  v2_term_close: { readOnly: true, fields: ID },
  v2_term_agent_open: { readOnly: true, fields: { ...ID, agent: "string", limit: "number" } },
  v2_term_agent_close: { readOnly: true, fields: { ...ID, agent: "string" } },
  v2_term_create: { readOnly: false, fields: { account: "string", model: "string", permissionMode: "string", name: "string", project: "string", cwd: "string", text: "string", images: "array", files: "array", attach: "array", signIn: "boolean" } },
  v2_term_send: { readOnly: false, fields: { ...ID, mid: "string", text: "string", images: "array", files: "array", force: "boolean" } },
  v2_term_answer: { readOnly: false, fields: { ...ID, choice: "string", n: "number", label: "string", sig: "string", note: "string", answer: "string", answers: "array", page: "boolean" } },
  v2_term_attach_image: { readOnly: false, fields: { ...ID, images: "array" } },
  v2_term_carry_on: { readOnly: false, fields: { ...ID, account: "string" } },
  v2_term_continue: { readOnly: false, fields: { earlierId: "scalar", account: "string" } },
  v2_term_interrupt: { readOnly: false, fields: ID },
  v2_term_mode: { readOnly: false, fields: { ...ID, mode: "string" } },
  v2_term_project: { readOnly: false, fields: { ...ID, project: "string" } },
  v2_term_model: { readOnly: false, fields: { ...ID, model: "string" } },
  v2_term_resume: { readOnly: false, fields: ID },
  v2_term_returned: { readOnly: false, fields: { ...ID, done: "array", room: "object" } },
  v2_term_stop: { readOnly: false, fields: ID },
  v2_web_open: { readOnly: false, fields: { ...ID, url: "string" } },
  v2_web_sub: { readOnly: true, fields: ID },
  v2_web_unsub: { readOnly: false, fields: ID },
  v2_web_close: { readOnly: false, fields: ID },
  v2_web_pause: { readOnly: false, fields: { ...ID, paused: "boolean" } },
  v2_web_view: { readOnly: false, fields: { ...ID, width: "number", dpr: "number" } },
  v2_web_nav: { readOnly: false, fields: { ...ID, action: "string", url: "string" } },
  v2_web_input: { readOnly: false, fields: { ...ID, ev: "object" } },
  v2_server_usage_sub: { readOnly: true, fields: { on: "boolean" } },
  hello: { readOnly: true, fields: { level: "number" } },
} as const satisfies Record<WsClientType, Spec>;
const TERM_WS_CLIENT = {
  in: { readOnly: false, fields: { data: "string" } },
  resize: { readOnly: true, fields: { cols: "number", rows: "number" } },
} as const satisfies Record<TermWsClientMessage["type"], Spec>;

// The unions above and the tables must name the same types (a type error here when one is added to only one side).
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const sameWs: Same<keyof typeof WS_CLIENT, WsClientType> = true;
const sameTermWs: Same<keyof typeof TERM_WS_CLIENT, TermWsClientMessage["type"]> = true;
void sameWs; void sameTermWs;

export const WS_CLIENT_TYPES = Object.freeze(Object.keys(WS_CLIENT) as WsClientType[]);
export const WS_READ_ONLY_TYPES = Object.freeze(WS_CLIENT_TYPES.filter((t) => WS_CLIENT[t].readOnly));
export const TERM_WS_CLIENT_TYPES = Object.freeze(Object.keys(TERM_WS_CLIENT) as TermWsClientMessage["type"][]);

export type SocketKind = "ws" | "term-ws";
export type Check =
  | { ok: true; known: true; type: string }
  | { ok: false; known: false; type: string; why: "unknown_type" }
  | { ok: false; known: boolean; type?: string; why: "not_object" | "no_type" | "bad_field"; field?: string; want?: FieldKind };

const kindOk = (v: unknown, k: FieldKind): boolean =>
  k === "array" ? Array.isArray(v) : k === "object" ? typeof v === "object" && !Array.isArray(v) : k === "scalar" ? typeof v === "string" || typeof v === "number" : typeof v === k;

/** Type and basic shape of a parsed client message. Nothing is changed or dropped from `m`. */
export function checkClient(m: unknown, kind: SocketKind): Check {
  if (!m || typeof m !== "object" || Array.isArray(m)) return { ok: false, known: false, why: "not_object" };
  const o = m as Record<string, unknown>;
  if (typeof o.type !== "string") return { ok: false, known: false, why: "no_type" };
  const table: Readonly<Record<string, Spec>> = kind === "term-ws" ? TERM_WS_CLIENT : WS_CLIENT;
  const spec = Object.hasOwn(table, o.type) ? table[o.type] : undefined;
  if (!spec) return { ok: false, known: false, type: o.type, why: "unknown_type" };
  if (kind === "ws" && o.rid != null && !kindOk(o.rid, "scalar")) return { ok: false, known: true, type: o.type, why: "bad_field", field: "rid", want: "scalar" };
  for (const [f, k] of Object.entries(spec.fields)) {
    const v = o[f];
    if (v != null && !kindOk(v, k)) return { ok: false, known: true, type: o.type, why: "bad_field", field: f, want: k };
  }
  return { ok: true, known: true, type: o.type };
}

const KIND_WORDS: Record<FieldKind, string> = { string: "a string", number: "a number", boolean: "true or false", array: "a list", object: "an object", scalar: "a string or a number" };
/** The answer to a /ws message of a known type with a field of the wrong kind, in that family's own error message (null: no answer). */
export function refusal(m: unknown, c: Check): WsServerMessage | null {
  if (c.ok || c.why !== "bad_field" || !c.type || !m || typeof m !== "object") return null;
  const o = m as Record<string, unknown>, rid = o.rid !== undefined ? { rid: o.rid as Rid } : {};
  const error = "bad message: " + c.field + " must be " + (c.want ? KIND_WORDS[c.want] : "something else");
  if (c.type.startsWith("v2_term_")) return { type: "v2_term_error", id: typeof o.id === "string" ? o.id : undefined, op: c.type.slice(8), error, code: "bad_request", ...rid };
  if (c.type.startsWith("v2_web_")) return { type: "v2_web_error", id: typeof o.id === "string" ? o.id : "", error, ...rid };
  return null;
}
