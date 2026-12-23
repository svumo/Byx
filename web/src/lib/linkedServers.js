// Linked Servers, the console's side (spec 7, "Device pairing"; M4): "Link a Server", the calls to a Linked Server's API, and the machines provider for
// the Server switching UI (lib/machines.js createMachines({ provider }); lib/machinesMock.js stays behind the dev flag).
//
// Who holds what: Byx Desktop's shell (desktop/src-tauri/src/linked.rs) makes the device key pair, keeps it in the OS keychain, signs the Server's challenges
// and keeps the 15-minute access tokens in memory. The console only ever gets such a token (spec 6), asks for it through the shell's commands each time it
// needs one (the shell answers from memory), and never stores it. The Server's API is called straight from the webview (lib/transport.js serverRequest),
// with the token as Authorization: Bearer; a WebSocket uses the Server's one-time ticket. The local engine is never involved.
//
//   normalizeAddress(text)        the Server's address -> "https://<name>.ts.net[:port]" or null (the same rule as the shell's device.rs server_origin)
//   helloProblem(hello)           "" when this console can link to that Server (GET /api/hello: its protocol level and "pairing"), else a sentence
//   shellOf(win)                  the shell's commands (Tauri's invoke), or null outside Byx Desktop
//   createLinkFlow(o)             Link a Server: check the hello, start pairing, show the short code, wait for the approval on the Server
//   createServerClient(o)         one Linked Server's API: request(path) with a token (a fresh one after a 401), socket(path) with a ticket
//   createLinkedProvider(o)       the Linked Servers as lib/machines.js machines: connected, reconnecting, offline, revoked; their chats, SSH hosts and projects
//                                 over each one's socket; New chat there; the per-Server Sync choice; plus the waiting ones and the 30-day re-confirm
//   levelWords(hello, name)       what a Server's protocol level means here: a problem (nothing works) or a note (what differs)
//
// Refusals from a Server (src/protocol.ts DeviceRefusal): "token_expired" asks the shell for a fresh token once; "device_removed" (revoked on the Server)
// is believed by the shell only from its own signed request, which then deletes the key: the console shows "This Server removed this device" and
// Link again; "reconfirm_required" (30 days) asks for a fresh code from that Server's authenticator, which the shell sends with a signed proof.
import { serverRequest, serverHello, serverSocket, serverUpload, isServerOrigin } from "./transport.js";
import { reduceTerms } from "./termData.js";
import { colorMap, colorFor } from "./sidebarPrefs.js";
import { MAX_PROJECTS } from "./machines.js";
import { serverModes } from "./termControls.js";
import { putList, forgetAsked, relist } from "./modelList.js";
import { sweepRemotePicks, forgetRemotePicks } from "./remoteChoices.js";      // New chat's remembered picks per Server (by its address): gone with the link

export const CLIENT_LEVEL = 14;         // the protocol level this console speaks: src/protocol.ts PROTOCOL_LEVEL (test/linked-servers.test.js checks they agree)
export const MIN_SERVER_LEVEL = 1;      // the oldest Server level it can link to: the one that brought pairing
export const POLL_MS = 2000;            // how often "waiting for approval" asks the Server
export const WAIT_MS = 11 * 60 * 1000;  // and for how long: the Server's request lasts 10 minutes (devices.js PENDING_MS), so a Server unreachable past that has let it expire

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** The Server's address as typed ("byx.example.ts.net", "https://BYX.example.ts.net/", a port) -> its https origin, or null. @param {unknown} text */
export function normalizeAddress(text) {
  let s = typeof text === "string" ? text.trim() : "";
  if (s.startsWith("https://")) s = s.slice(8); else if (s.includes("://")) return null;
  if (s.endsWith("/")) s = s.slice(0, -1);
  let port = "";
  const c = s.lastIndexOf(":");
  if (c >= 0) { port = s.slice(c + 1); s = s.slice(0, c); if (!/^\d{1,5}$/.test(port) || +port === 0 || +port > 65535) return null; }
  const host = s.toLowerCase(), labels = host.split(".");
  if (host.length > 253 || labels.length < 4 || labels[labels.length - 2] !== "ts" || labels[labels.length - 1] !== "net" || !labels.every((l) => LABEL.test(l))) return null;
  const origin = "https://" + host + (port && +port !== 443 ? ":" + +port : "");
  return isServerOrigin(origin) ? origin : null;
}

/** The Server's short name: the first label of its address. @param {string} origin */
export const serverName = (origin) => String(origin || "").replace(/^https:\/\//, "").split(/[.:]/)[0] || "";

/** The name a Server's hello gives for itself (its host name), cleaned: one line of at most 60 printable characters, or "". @param {any} h */
export const helloName = (h) => (h && typeof h.name === "string" ? h.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 60) : "");

/** What stops linking to a Server whose hello is this (null: it did not answer like a Byx Server). "" = nothing. @param {any} h */
export function helloProblem(h) {
  if (!h || typeof h !== "object" || !Number.isInteger(h.level)) return "That address did not answer like a Server.";
  if (Number.isInteger(h.minLevel) && h.minLevel > CLIENT_LEVEL) return "That Server needs a newer version of this app. Update this app first.";
  if (h.level < MIN_SERVER_LEVEL || !Array.isArray(h.features) || !h.features.includes("pairing")) return "That Server is too old to link a device. Update it first.";
  return "";
}

/** A machine id for lib/machines.js (/^[a-z0-9][a-z0-9-]{0,39}$/, never "local"), from the address, unique among `taken`. @param {string} origin @param {Set<string>} taken */
export function machineId(origin, taken) {
  let base = serverName(origin).replace(/[^a-z0-9-]/g, "").replace(/^-+/, "").slice(0, 36) || "server";
  if (base === "local") base = "local-server";
  let id = base;
  for (let n = 2; taken.has(id); n++) id = base + "-" + n;
  taken.add(id);
  return id;
}

// ---- the shell

/** A refusal from the shell or a Server: code (src/protocol.ts DeviceRefusal, devices.js, or the shell's own) and words for the person. */
export class LinkError extends Error {
  /** @param {string} code @param {string} message */
  constructor(code, message) { super(message); this.code = code; }
}
const asLinkError = (/** @type {any} */ e) => (e instanceof LinkError ? e : e && typeof e === "object" && typeof e.code === "string"
  ? new LinkError(e.code, typeof e.error === "string" && e.error ? e.error : "The request was refused (" + e.code + ").")
  : new LinkError("failed", typeof e === "string" && e ? e : "This app could not do that."));

/**
 * @typedef {{ origin: string, name: string, state: "pending" | "linked" | "revoked", since: number, code: string | null }} LinkEntry
 * @typedef {{ token: string, expiresAt: number, reconfirmBy: number }} AccessToken
 * @typedef {{ links(): Promise<{ servers: LinkEntry[], deviceName: string, os: string }>, linkStart(address: string, name: string): Promise<{ origin: string, code: string, name: string, expiresAt: number }>,
 *   linkStatus(origin: string): Promise<{ state: string, code?: string }>, accessToken(origin: string, fresh?: boolean): Promise<AccessToken>,
 *   reconfirm(origin: string, code: string): Promise<AccessToken>, unlink(origin: string): Promise<unknown> }} Shell
 */

/** The shell's Linked Server commands (linked.rs), through Tauri's invoke. null outside Byx Desktop's window. @param {any} [win] @returns {Shell | null} */
export function shellOf(win = globalThis) {
  const t = win && win.__TAURI_INTERNALS__, inv = t && typeof t.invoke === "function" ? t.invoke.bind(t) : null;
  if (!inv) return null;
  const call = (/** @type {string} */ cmd, /** @type {Record<string, unknown>} */ args = {}) => Promise.resolve().then(() => inv(cmd, args)).catch((e) => { throw asLinkError(e); });
  return {
    links: () => call("server_links"),
    linkStart: (address, name) => call("server_link_start", { address: String(address || ""), name: String(name || "") }),
    linkStatus: (origin) => call("server_link_status", { origin }),
    accessToken: (origin, fresh = false) => call("server_access_token", { origin, fresh: !!fresh }),
    reconfirm: (origin, code) => call("server_reconfirm", { origin, code: String(code || "") }),
    unlink: (origin) => call("server_unlink", { origin }),
  };
}

// ---- Link a Server

/**
 * @typedef {{ step: "checking" | "code" | "linked" | "denied" | "expired" | "error" | "cancelled", origin?: string, code?: string, name?: string, error?: string }} LinkStep
 * @param {{ shell: Shell, hello?: (origin: string) => Promise<Response>, sleep?: (ms: number) => Promise<void>, pollMs?: number, now?: () => number, onUpdate: (s: LinkStep) => void }} o
 */
export function createLinkFlow({ shell, hello = serverHello, sleep = (ms) => new Promise((r) => setTimeout(r, ms)), pollMs = POLL_MS, now = () => Date.now(), onUpdate }) {
  let run = 0;
  /** @type {string} */ let waiting = "";
  return {
    /** @param {string} address @param {string} name @returns {Promise<LinkStep>} */
    async start(address, name) {
      const mine = ++run, live = () => mine === run;
      const say = (/** @type {LinkStep} */ s) => { if (live()) onUpdate(s); return s; };
      const origin = normalizeAddress(address);
      if (!origin) return say({ step: "error", error: "Use the Server's tailnet address, like <name>.<tailnet>.ts.net." });
      say({ step: "checking", origin });
      let h = null;
      try { const r = await hello(origin); h = r.ok ? await r.json() : null; }
      catch { return say({ step: "error", origin, error: "Could not reach " + origin + ". Is Tailscale on, and is this the Server's address?" }); }
      if (!live()) return { step: "cancelled" };
      const problem = helloProblem(h);
      if (problem) return say({ step: "error", origin, error: problem });
      let st;
      waiting = origin;      // before the ask: a cancel while it runs forgets what it leaves behind (the shell does one step at a time per Server, so it runs after)
      try { st = await shell.linkStart(origin, name); } catch (e) { waiting = ""; return say({ step: "error", origin, error: asLinkError(e).message }); }
      if (!live()) return { step: "cancelled" };
      if (st.linked) { waiting = ""; return say({ step: "linked", origin, name: st.name }); }      // this key was already paired there (an approval this app missed)
      let code = st.code;
      say({ step: "code", origin, code, name: st.name });
      const until = now() + WAIT_MS;
      for (;;) {
        if (now() > until) { waiting = ""; try { await shell.unlink(origin); } catch { /* gone already */ } return say({ step: "expired", origin }); }
        await sleep(pollMs);
        if (!live()) return { step: "cancelled" };
        let s;
        try { s = await shell.linkStatus(origin); } catch (e) { const le = asLinkError(e); if (le.code === "unreachable") continue; waiting = ""; return say({ step: "error", origin, error: le.message }); }
        if (!live()) return { step: "cancelled" };
        if (s.state === "pending") { if (s.code && s.code !== code) { code = s.code; say({ step: "code", origin, code, name: st.name }); } continue; }      // the Server lost the request: a new one, a new code
        waiting = "";
        if (s.state === "linked") return say({ step: "linked", origin, name: st.name });
        return say({ step: s.state === "denied" ? "denied" : "expired", origin });
      }
    },
    /** Stop waiting; a request still waiting is forgotten here (its key deleted). The Server's own copy runs out by itself in 10 minutes. */
    async cancel() {
      run++;
      const o = waiting; waiting = "";
      if (o) { try { await shell.unlink(o); } catch { /* nothing more to do here */ } }
      onUpdate({ step: "cancelled" });
    },
  };
}

// ---- one Linked Server's API

/** The JSON of a refused answer, without using up the body. @param {Response} r */
async function refusalOf(r) {
  if (r.status !== 401 && r.status !== 403) return null;
  try { const j = await r.clone().json(); return j && j.device === true && typeof j.code === "string" ? j : null; } catch { return null; }
}

/**
 * @param {{ shell: Shell, origin: string, onRefusal?: (code: string) => void }} o
 */
export function createServerClient({ shell, origin, onRefusal = () => {} }) {
  if (!isServerOrigin(origin)) throw new TypeError("not a Linked Server address");
  const token = async (/** @type {boolean} */ fresh) => {
    try { return (await shell.accessToken(origin, fresh)).token; }
    catch (e) { const le = asLinkError(e); if (le.code === "device_removed" || le.code === "reconfirm_required") onRefusal(le.code); throw le; }
  };
  /** @param {string} path @param {RequestInit} [init] @returns {Promise<Response>} */
  async function request(path, init = {}) {
    let r = await serverRequest(origin, path, await token(false), init);
    const no = await refusalOf(r);
    if (!no) return r;
    // an expired token (or one from before the Server restarted): one fresh token, once. A removed device: the shell asks the Server itself, and says so.
    if (no.code === "token_expired" || no.code === "device_removed") {
      r = await serverRequest(origin, path, await token(true), init);
      const again = await refusalOf(r);
      if (again && (again.code === "device_removed" || again.code === "reconfirm_required")) onRefusal(again.code);
      return r;
    }
    if (no.code === "reconfirm_required") onRefusal(no.code);
    return r;
  }
  /** An upload (a chat's file) with the access token, a fresh one once after a 401. Returns { done, abort } like lib/transport.js upload. @param {string} path @param {Blob} body @param {any} [o] */
  function upload(path, body, o = {}) {
    let inner = { abort: () => {} }, stopped = false;
    const done = (async () => {
      const none = { status: 0, json: null };
      let t; try { t = await token(false); } catch { return none; }
      if (stopped) return none;
      inner = serverUpload(origin, path, t, body, o); let r = await inner.done;
      if (r.status === 401 && !stopped) { try { t = await token(true); } catch { return r; } inner = serverUpload(origin, path, t, body, o); r = await inner.done; }
      return r;
    })();
    return { done, abort: () => { stopped = true; inner.abort(); } };
  }
  return {
    origin,
    request,
    upload,
    /** @param {string} path */
    async json(path, init = {}) { const r = await request(path, init); let j = null; try { j = await r.json(); } catch { j = null; } return { status: r.status, json: j }; },
    /** A WebSocket to /ws or /term-ws on the Server, with a one-time ticket. @param {string} path @returns {Promise<WebSocket>} */
    async socket(path) {
      const r = await request("/api/devices/ws-ticket", { method: "POST", headers: { "content-type": "application/json", "x-byx": "1" }, body: "{}" });
      const j = r.ok ? await r.json() : null;
      if (!j || typeof j.ticket !== "string") throw new LinkError("no_ticket", "The Server gave no socket ticket.");
      return serverSocket(origin, path, j.ticket);
    },
  };
}

// ---- a Linked Server as a net (lib/net.js): the very views of a chat here (ui/termView.js, the Terminal tab, Files, uploads) pointed at that Server

const RASTER = /^image\/(png|jpe?g|gif|webp)$/i;
/** @param {Blob} b @returns {Promise<string>} */
const dataUrl = (b) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fr.error); fr.readAsDataURL(b); });
/**
 * One Linked Server as a net: requests with the device's access token, sockets with one-time tickets, pictures fetched with the token and shown as data: URLs (an <img>
 * cannot send the token), uploads with progress. Each socket's CSRF token is that socket's own (the Server gives every device socket one); refreshCsrf has nothing to ask.
 * @param {ReturnType<typeof createServerClient>} client @returns {import("./net.js").Net & { origin: string }}
 */
export function remoteNet(client) {
  let csrf = "";
  /** @type {Map<string, Promise<string>>} */ const media = new Map();
  const getJson = async (/** @type {string} */ p) => { try { const r = await client.request(p, { cache: "no-store" }); return r.ok ? await r.json() : null; } catch { return null; } };
  const postJson = async (/** @type {string} */ p, /** @type {unknown} */ body) => {
    try {
      const r = await client.request(p, { method: "POST", headers: { "content-type": "application/json", "x-byx": "1" }, body: JSON.stringify(body) });
      try { return await r.json(); } catch { return { ok: false, error: "The Server answered " + r.status + "." }; }
    } catch (/** @type {any} */ e) { return { ok: false, error: String((e && e.message) || e) }; }
  };
  return {
    remote: true, origin: client.origin, request: client.request, getJson, postJson,
    upload: (p, b, o) => client.upload(p, /** @type {Blob} */ (b), o),
    openSocket(p, ready, failed) {
      let off = false;
      client.socket(p).then((ws) => { if (off) { try { ws.close(); } catch { /* not open yet */ } } else ready(ws); }, () => { if (!off) failed(); });
      return () => { off = true; };
    },
    mediaSrc(p, set, { keep = true } = {}) {
      let pr = keep ? media.get(p) : undefined;
      if (!pr) {
        pr = client.request(p, { cache: "no-store" }).then((r) => (r.ok ? r.blob() : null)).then((b) => (b && RASTER.test(b.type) ? dataUrl(b) : ""));
        if (keep) { const mine = pr; media.set(p, mine); while (media.size > 100) media.delete(/** @type {string} */ (media.keys().next().value)); mine.then((u) => { if (!u) media.delete(p); }, () => media.delete(p)); }
      }
      pr.then((u) => { if (u) set(u); }, () => {});
    },
    getCsrf: () => csrf, setCsrf: (t) => { csrf = typeof t === "string" ? t : ""; }, refreshCsrf: async () => csrf,
  };
}

// ---- one shared provider for the whole console (Settings' Linked Servers section and the Server switching UI, app.js)

/** @type {{ shell: Shell, provider: ReturnType<typeof createLinkedProvider> } | null | undefined} */
let shared;
/** The shell and the provider, made once (the first caller's prefs: app.js, before any view); null outside Byx Desktop's window. @param {any} [win] @param {SyncPrefs} [prefs] */
export function desktopLinks(win = globalThis, prefs = undefined) {
  if (shared === undefined) { const shell = shellOf(win); shared = shell ? { shell, provider: createLinkedProvider({ shell, prefs: prefs || memorySyncPrefs() }) } : null; }
  return shared;
}

// ---- the machines provider

/** Words for one Linked Server's state, for Settings and the sidebar. @param {{ state: string, status?: string, reconfirm?: boolean, name: string, code?: string | null }} m */
export function linkText(m) {
  if (m.state === "pending") return "Waiting for approval on " + m.name + (m.code ? " · code " + m.code : "");
  if (m.state === "revoked" || m.status === "revoked") return "This Server removed this device";
  if (m.reconfirm) return "30 days have passed: enter a fresh code from " + m.name + "'s authenticator app";
  if (m.status === "connected") return "Linked · connected";
  if (m.status === "reconnecting") return "Linked · checking…";
  return "Linked · can't reach it now";
}

/**
 * What a linked Server's protocol level means for this app (spec 11, "Protocol levels": additive levels, about 6 months of support), from its hello.
 * problem: nothing of that Server can be used from here (a sentence that says why and what to update); note: it works, and what differs. Both "" when the levels match.
 * @param {any} h @param {string} name
 */
export function levelWords(h, name) {
  if (!h || typeof h !== "object" || !Number.isInteger(h.level)) return { problem: name + " did not answer like a Server.", note: "" };
  const min = Number.isInteger(h.minLevel) ? h.minLevel : 0;
  if (min > CLIENT_LEVEL) return { problem: name + " runs a newer version (protocol level " + h.level + ") that no longer serves this app's level " + CLIENT_LEVEL + ". Update this app to use it from here; your Local sessions are not affected.", note: "" };
  if (h.level < MIN_SERVER_LEVEL || !Array.isArray(h.features) || !h.features.includes("pairing")) return { problem: name + " runs a version too old to serve a linked device (protocol level " + h.level + "). Update it; its own Web console still works.", note: "" };
  if (h.level > CLIENT_LEVEL) return { problem: "", note: name + " runs a newer version (protocol level " + h.level + ", this app speaks " + CLIENT_LEVEL + "). Its chats, status and New chat work from here; what its newer level adds shows only in its own Web console until this app is updated." };
  if (h.level < CLIENT_LEVEL) return { problem: "", note: name + " runs an older version (protocol level " + h.level + ", this app speaks " + CLIENT_LEVEL + "). Its chats, status and New chat work from here; what the newer level adds is not there until it is updated." };
  return { problem: "", note: "" };
}

export const RECONNECT_MS = [1000, 4000, 15000];      // a dropped socket is tried again after these waits, then the Server shows as offline until Retry (no timer at idle)
export const CONNECT_MS = 10000;                      // how long one try of a Server's socket may take to bring its chat list
export const START_MS = 20000;                        // how long a New chat on a Server waits for its answer (the same as lib/newChatModels.js createStartTracker)
export const OLD_SYNC_KEY = "byx.v2.linkedSync";      // where the window kept the Sync choice before the engine did (B30): app.js removes it (that copy never sent anything)

/**
 * One Server's Sync as the console sees it: the choice (on, images, backfill) and the engine's state (sync-desktop.js status; ready: false where nothing copies).
 * @typedef {{ on: boolean, images: boolean, backfill?: boolean, ready?: boolean, state?: string, reason?: string, waiting?: number, records?: number, lastAt?: number }} SyncPref
 * @typedef {{ get(origin: string): SyncPref, set(origin: string, v: SyncPref): void, drop(origin: string): void, resume?(origin: string): void, watch?(fn: () => void): () => void }} SyncPrefs
 */

/**
 * The per-Server Sync choice, kept by the desktop engine (owner-only, sync-desktop.js; spec 8): the engine copies, so it keeps where it copies to. The console asks
 * (POST /api/v2/sync-out) and draws the engine's answer and its state pushes (v2_sync_out, handed to apply). get() answers from the last copy, at once.
 * @param {{ get: () => Promise<any>, post: (body: Record<string, unknown>) => Promise<any> }} api  app.js: getJson / postJson on the local engine
 * @returns {SyncPrefs & { load(): Promise<void>, apply(list: unknown): void }}
 */
export function engineSyncPrefs(api) {
  /** @type {Map<string, SyncPref>} */ let all = new Map();
  /** @type {Set<() => void>} */ const watchers = new Set();
  const tell = () => { for (const fn of watchers) { try { fn(); } catch { /* a view's redraw must not stop the others */ } } };
  const str = (/** @type {unknown} */ v, /** @type {number} */ n) => (typeof v === "string" ? v.slice(0, n) : "");
  const num = (/** @type {unknown} */ v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : 0);
  function apply(/** @type {unknown} */ list) {
    if (!Array.isArray(list)) return;
    const next = new Map();
    for (const s of list) if (s && typeof s === "object" && isServerOrigin(s.origin)) next.set(s.origin, { on: s.on === true, images: s.images !== false, backfill: s.backfill === true, ready: true, state: str(s.state, 20), reason: str(s.reason, 400), waiting: num(s.waiting), records: num(s.records), lastAt: num(s.lastAt) });
    all = next; tell();
  }
  const ask = async (/** @type {Record<string, unknown>} */ body) => { try { const r = await api.post(body); if (r && r.ok) apply(r.servers); } catch { /* the next push or load says how it stands */ } };
  return {
    get: (origin) => all.get(origin) || { on: false, images: true, backfill: false, ready: true, state: "off", reason: "", waiting: 0, records: 0, lastAt: 0 },
    set(origin, v) {
      const was = all.get(origin);
      all.set(origin, { ...(was || { ready: true, state: "pending", reason: "", waiting: 0, records: 0, lastAt: 0 }), on: !!v.on, images: v.images !== false, backfill: !!v.backfill, ...(v.on && !(was && was.on) ? { state: "pending", reason: "" } : {}) });      // drawn at once; the engine's answer replaces it
      tell();
      ask({ op: "set", origin, on: !!v.on, images: v.images !== false, ...(v.on && !(was && was.on) ? { backfill: !!v.backfill } : {}) });
    },
    /** Unlinked or revoked: the engine forgets the choice and the cursor; a new link starts with Sync off (and asks again). */
    drop(origin) { if (!all.has(origin)) return; all.delete(origin); tell(); ask({ op: "drop", origin }); },
    resume(origin) { ask({ op: "resume", origin }); },
    watch(fn) { watchers.add(fn); return () => watchers.delete(fn); },
    async load() { try { const r = await api.get(); if (r && r.ok) apply(r.servers); } catch { /* not there yet: the push brings it */ } },
    apply,
  };
}
/** A memory-only stand-in for engineSyncPrefs (tests, or a window with no engine to keep it): the choice is kept, nothing is copied (ready: false). @returns {SyncPrefs} */
export function memorySyncPrefs() {
  /** @type {Map<string, { on: boolean, images: boolean, backfill: boolean }>} */ const m = new Map();
  return { get: (/** @type {string} */ o) => ({ on: false, images: true, backfill: false, ready: false, ...(m.get(o) || {}) }), set: (/** @type {string} */ o, /** @type {SyncPref} */ v) => { m.set(o, { on: !!v.on, images: v.images !== false, backfill: !!v.backfill }); },
    drop: (/** @type {string} */ o) => { m.delete(o); } };
}

/** One chat of a Server's v2_term_list (src/protocol.ts TermSummary) as lib/machines.js reads it. @param {any} t */
export function chatOf(t) {
  if (!t || typeof t !== "object" || typeof t.id !== "string") return null;
  const title = typeof t.title === "string" && t.title ? t.title : "";      // the CLI's own title wins over the name, as in the Server's own list
  return { id: t.id, title, name: title || t.name, cwd: t.cwd, project: typeof t.project === "string" ? t.project : "",
    status: t.status === "starting" ? "running" : t.status, lastAt: t.lastActiveAt || 0, started: t.createdAt || 0, account: t.account, activity: t.activity || null };      // activity: its background work (lib/activity.js)
}

/** A Server's terminal summaries (its console's l.terms) as the chats by id. @param {any[]} terms @returns {Map<string, any>} */
export function chatsOf(terms) {
  /** @type {Map<string, any>} */ const out = new Map();
  for (const t of terms || []) { const c = chatOf(t); if (c) out.set(c.id, c); }
  return out;
}
/** The terminal chats a Server's console has archived: "t:<id>" keys only, at most 3000 (v2/settings.js keeps no longer list). @param {unknown} list @returns {string[]} */
export const archivedTerms = (list) => (Array.isArray(list) ? list.filter((k) => typeof k === "string" && /^t:t\d{1,8}$/.test(k)).slice(-3000) : []);

/**
 * A Server's project colours by project name, worked out with the code its own page uses (lib/sidebarPrefs.js colorMap, colorFor): prefs is its settings'
 * sidebar.projectColors ("<folder>=#rrggbb"), projects its /api/projects ([{ name, path }]). Only valid hex, names of at most 80 characters, at most MAX_PROJECTS;
 * anything malformed gives {}. A project with no colour is left out. @param {unknown} prefs @param {unknown} projects @returns {Record<string, string>}
 */
export function serverColors(prefs, projects) {
  /** @type {Record<string, string>} */ const out = {};
  if (!Array.isArray(prefs) || !Array.isArray(projects)) return out;
  const map = colorMap({ projectColors: prefs.filter((s) => typeof s === "string" && s.length <= 600).slice(0, 2000) });
  if (!map.size) return out;
  const list = projects.filter((p) => p && typeof p.name === "string" && typeof p.path === "string").slice(0, MAX_PROJECTS);
  for (const p of list) { if (!p.name || p.name.length > 80) continue; const hex = colorFor(map, list, p.path); if (hex) out[p.name] = hex; }
  return out;
}

/**
 * The Linked Servers as lib/machines.js machines (its MachineProvider). A machine is checked when the provider starts, on retry(id) and on refresh(): its hello
 * (reachable, its level, version and features) and an access token (still paired, not due for the re-confirm). Settings uses only that.
 * Once started (the Server switching UI, createMachines), each connected Server also gets one /ws socket (a one-time ticket): its chats (v2_term_list, kept up to
 * date by its v2_term_state / v2_term_status broadcasts, the same events its own Web console reads, so a chat that starts to need you there is a toast here),
 * its SSH hosts (GET /api/servers) and its projects (GET /api/projects), and New chat (v2_term_create with that socket's CSRF token). A dropped socket is
 * "reconnecting" for the RECONNECT_MS tries, then "offline" with the last copies until Retry. A revoked device keeps nothing from that Server.
 * Beyond the machine fields: origin, state ("linked" | "revoked"), reconfirm (true: the 30-day re-confirm is due), projects, problem and note (levelWords).
 * @param {{ shell: Shell, hello?: (origin: string) => Promise<Response>, now?: () => number, prefs?: SyncPrefs,
 *   setTimer?: (fn: () => void, ms: number) => any, clearTimer?: (t: any) => void }} o
 */
export function createLinkedProvider({ shell, hello = serverHello, now = () => Date.now(), prefs = memorySyncPrefs(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t) }) {
  /** @type {((list: unknown[]) => void) | null} */ let push = null;
  /** @type {LinkEntry[]} */ let entries = [];
  let listed = false;      // the shell's links have been read at least once
  /** @typedef {{ status: string, level: number, minLevel: number, version: string, features: string[], lastSeen: number, reconfirm: boolean, problem: string, note: string, name?: string }} Seen */
  // name: the Server's own name from its hello (its host name), which wins over the address's first label the link was stored under: the label is what the Server calls itself
  /** @type {Map<string, Seen>} */ const seen = new Map();
  /**
   * The socket to each connected Server and what it told: chats by terminal id, ssh hosts, projects. Kept while the Server is offline (the last copies).
   * @typedef {{ sock: WebSocket | null, open: boolean, connecting: Promise<void> | null, csrf: string, chats: Map<string, any>, ssh: string[], projects: string[],
   *   tries: number, gaveUp: boolean, lost: boolean, timer: any, rid: number, waits: Map<string, { done: (m: any) => void }>, problem: string,
   *   terms: any[], accounts: any[], modes: string[], access: string, calls: Map<string, (m: any) => void>, archived: string[],
   *   pcolors: unknown[], pprojects: { name: string, path: string }[], colors: Record<string, string> }} Live
   * (problem: the socket's own hello refused this app's level; kept until Retry, so a refresh does not open a socket the Server refuses again;
   *  archived: the chats its own console has archived, "t:<id>" (its settings' sidebar.archived, kept live by v2_sidebar_archived), which its Chats leaves out, and so does this app;
   *  colors: its project colours by project name (serverColors), from its settings' sidebar.projectColors (pcolors) and its projects' folders (pprojects), read once per connection: a colour changed there shows after the link reconnects)
   */
  /** @type {Map<string, Live>} */ const lives = new Map();
  /** @type {Set<(entries: LinkEntry[]) => void>} */ const watchers = new Set();
  /** @type {Set<string>} */ const pollers = new Set();      // origins a running Link a Server flow is polling (refresh leaves those to it)
  /** @type {Map<string, number>} */ const gens = new Map();      // per refresh scope ("*" or an origin): a newer refresh of the same scope wins
  /** @type {Map<string, string>} */ const ids = new Map();          // origin -> machine id, given once and never moved to another Server (remote chat ids carry it)
  const idOf = (/** @type {string} */ origin) => { let id = ids.get(origin); if (!id) { id = machineId(origin, new Set(ids.values())); ids.set(origin, id); } return id; };
  const liveOf = (/** @type {string} */ origin) => {
    let l = lives.get(origin);
    if (!l) { l = { sock: null, open: false, connecting: null, csrf: "", chats: new Map(), ssh: [], projects: [], tries: 0, gaveUp: false, lost: false, timer: null, rid: 0, waits: new Map(), problem: "", terms: [], accounts: [], modes: [], access: "full", calls: new Map(), archived: [], pcolors: [], pprojects: [], colors: {} }; lives.set(origin, l); }
    return l;
  };
  const machines = () => {
    return entries.filter((e) => e.state !== "pending").map((e) => {
      const s = seen.get(e.origin) || { status: e.state === "revoked" ? "revoked" : "reconnecting", level: 0, minLevel: 0, version: "", features: [], lastSeen: 0, reconfirm: false, problem: "", note: "", name: "" };
      const l = e.state === "revoked" ? null : lives.get(e.origin) || null;
      // the token says connected; with the switching UI on, "connected" also needs the socket that carries its chats
      let status = e.state === "revoked" ? "revoked" : s.status;
      if (status === "connected" && push) status = l && l.open ? "connected" : l && l.gaveUp ? "offline" : "reconnecting";
      const p = prefs.get(e.origin);
      return { id: idOf(e.origin), name: s.name || e.name || serverName(e.origin), baseUrl: e.origin, origin: e.origin, state: e.state, status, level: s.level, minLevel: s.minLevel, version: s.version,
        features: s.features, lastSeen: s.lastSeen, reconfirm: status !== "revoked" && s.reconfirm, problem: status === "revoked" ? "" : s.problem, note: s.note,
        sync: { on: p.on, images: p.images, backfill: !!p.backfill, ready: p.ready !== false, state: p.state || (p.on ? "pending" : "off"), reason: p.reason || "", waiting: p.waiting || 0, records: p.records || 0, lastAt: p.lastAt || 0 },      // the engine's Sync (sync-desktop.js) through prefs
        sshHosts: l ? l.ssh : [], projects: l ? l.projects : [], colors: l ? l.colors : {}, chats: l ? [...l.chats.values()] : [], archived: l ? l.archived : [], tree: l ? l.tree || null : null };
    });
  };
  const send = () => { if (push) push(machines()); for (const w of watchers) w(entries); };
  if (prefs.watch) prefs.watch(() => { if (push && listed) push(machines()); });      // the engine's Sync state changed (v2_sync_out): the rows draw it. Not before the links are read: an empty list would say no Server is linked

  // ---- the socket to one Server
  /** @param {Live} l */
  const failWaits = (l, /** @type {string} */ error) => { for (const w of [...l.waits.values()]) w.done({ type: "v2_term_error", error, code: "failed" }); l.waits.clear(); };
  /** @param {string} origin @param {Live} l @param {WebSocket | null} sock */
  function closeLive(origin, l, sock) {
    if (sock && l.sock !== sock) return;
    if (l.open) l.lost = true;      // it was connected and the socket went: "not connected" (session.dropped), not "still connecting"
    l.sock = null; l.open = false; l.csrf = "";
    failWaits(l, "Lost the connection to that Server before it answered. Check its chats before trying again: the chat may have been started.");
    for (const f of [...l.calls.values()]) f({ ok: false, error: "Lost the connection to that Server before it answered." }); l.calls.clear();
    if (sock) { try { sock.close(); } catch { /* already closed */ } }
  }
  /** @param {string} origin */
  function forget(origin) {
    const l = lives.get(origin);
    if (!l) return;
    if (l.timer) clearTimer(l.timer);
    closeLive(origin, l, l.sock); lives.delete(origin); nets.delete(origin);
  }
  /** Try the socket again after the next wait, or give up (offline) once the waits are used up. @param {string} origin */
  function later(origin) {
    const l = lives.get(origin);
    if (!l || !push || l.timer) return;
    if (l.tries >= RECONNECT_MS.length) { l.gaveUp = true; send(); return; }
    l.timer = setTimer(() => { l.timer = null; if (!push || lives.get(origin) !== l || l.open) return; l.tries++; refresh(origin).then(() => { if (!l.open) later(origin); }); }, RECONNECT_MS[l.tries] || 15000);
  }
  /** @param {string} origin @param {Live} l @param {any} m */
  function onMessage(origin, l, m) {
    if (!m || typeof m !== "object") return;
    // the whole summaries too (the chat view reads them as it reads this computer's: termData.js reduceTerms), the Server's accounts and modes
    if (typeof m.type === "string" && m.type.startsWith("v2_term_")) { l.terms = reduceTerms(l.terms, m); if (m.type === "v2_term_list") { l.accounts = Array.isArray(m.accounts) ? m.accounts : []; l.modes = Array.isArray(m.modes) ? m.modes : []; } }
    const s = seen.get(origin);
    if (s) s.lastSeen = now();
    if (m.rid !== undefined && l.waits.has(String(m.rid)) && (m.type === "v2_term_created" || m.type === "v2_term_error" || m.type === "v2_denied")) {
      const w = l.waits.get(String(m.rid)); l.waits.delete(String(m.rid)); if (w) w.done(m);
    }
    if (m.type === "hello" && m.ok === false) {      // this app's level is too old for that Server's socket
      l.problem = serverName(origin) + " no longer serves this app's protocol level " + CLIENT_LEVEL + ". Update this app to use it from here; your Local sessions are not affected.";
      if (s) { s.status = "offline"; s.problem = l.problem; }
      l.gaveUp = true; return;
    }
    if (m.type === "csrf") { l.csrf = typeof m.token === "string" ? m.token : ""; return; }
    if (m.type === "v2_accounts_changed") { relist(origin); return; }      // its accounts changed or one signed in (level 13): its lists are asked for again; the v2_term_list that follows has its accounts
    if (m.type === "v2_models" || m.type === "v2_denied") putList(origin, m);      // its own model lists (level 12), by its address, or a refused Refresh of one
    if (m.type === "v2_sidebar_archived") { l.archived = archivedTerms(m.archived); send(); return; }      // archived (or restored) in its own console: gone from (back in) the group at once
    // The chats are the Server's terminal summaries as its own console keeps them (l.terms, termData.js reduceTerms: the same reducer over the same messages), so
    // each row's status, name and recency (lastActiveAt) are the ones its own sidebar draws. A state change does not touch the recency there, nor here.
    if (m.type === "v2_term_list" && Array.isArray(m.terminals)) {
      l.chats = chatsOf(l.terms);
      if (!l.open) { l.open = true; l.tries = 0; l.gaveUp = false; l.lost = false; }
      send(); return;
    }
    if (m.type === "v2_term_status" || m.type === "v2_term_created" || m.type === "v2_term_snapshot") { l.chats = chatsOf(l.terms); send(); return; }      // one chat's whole summary
    if (m.type === "v2_term_state" && typeof m.id === "string") {
      if (!l.chats.has(m.id) && l.sock && l.open) l.sock.send(JSON.stringify({ type: "v2_term_list" }));      // a chat this list does not have yet: ask for the whole list
      l.chats = chatsOf(l.terms); send();
    }
  }
  // What a chat view on that Server listens to (ui/remoteChat.js session(id).on): every message of its socket, except the answers to its own calls.
  /** @type {Map<string, Set<(m: any) => void>>} */ const subs = new Map();
  /** @param {string} origin @param {Live} l @param {any} m */
  function tap(origin, l, m) {
    if (!m || typeof m !== "object") return;
    if (m.rid !== undefined && l.calls.has(String(m.rid))) { const f = l.calls.get(String(m.rid)); l.calls.delete(String(m.rid)); if (f) f(m); return; }
    for (const fn of [...(subs.get(origin) || [])]) { try { fn(m); } catch { /* one view must not stop the others */ } }
  }
  /** Open the socket to a connected Server (one at a time per Server); resolves once its chat list came, or the try failed. @param {LinkEntry} e */
  function connect(e) {
    const l = liveOf(e.origin);
    if (l.open || l.connecting) return l.connecting || Promise.resolve();
    const c = client(e.origin);
    l.connecting = (async () => {
      // the chats its own console has archived (its sidebar settings, per login: the device's login is its owner's), read before its chats come so none shows and goes;
      // read again at every connection, and kept live by its v2_sidebar_archived. A Server too old to answer: none.
      // The same reply carries the Server's project colours (sidebar.projectColors), kept for the colours below once its projects are read: only those two, nothing else of the settings.
      try {
        const st = await c.json("/api/v2/settings");
        if (lives.get(e.origin) === l && st.status === 200) {
          const sb = st.json && st.json.settings && st.json.settings.sidebar;
          l.archived = archivedTerms(sb && sb.archived); l.pcolors = sb && Array.isArray(sb.projectColors) ? sb.projectColors : [];
          l.tree = sb && Array.isArray(sb.fleetTree) ? sb.fleetTree : null;      // Fleet's machine tree, shared by every device linked to this Server (not the Server's own machineTree: its "home" is itself)
        }
      } catch { /* none read: the last copy stays */ }
      /** @type {WebSocket | null} */ let sock = null;
      try { sock = await c.socket("/ws"); } catch { sock = null; }      // no ticket, or no network: tried again below
      if (sock && (!push || lives.get(e.origin) !== l)) { try { sock.close(); } catch { /* not open yet */ } return; }
      const ws = sock;
      if (ws) l.sock = ws;
      if (ws) await new Promise((/** @type {(v?: unknown) => void} */ ok) => {
        let settled = false;
        const fin = () => { if (!settled) { settled = true; ok(); } };
        const t = setTimer(fin, CONNECT_MS);
        ws.addEventListener("open", () => { ws.send(JSON.stringify({ type: "hello", level: CLIENT_LEVEL })); ws.send(JSON.stringify({ type: "v2_term_list" })); forgetAsked(e.origin); });
        ws.addEventListener("message", (/** @type {MessageEvent} */ ev) => {
          let m = null; try { m = JSON.parse(String(ev.data)); } catch { return; }
          if (lives.get(e.origin) !== l || l.sock !== ws) return;
          onMessage(e.origin, l, m); tap(e.origin, l, m);
          if (l.open || l.gaveUp) { clearTimer(t); fin(); }
        });
        ws.addEventListener("close", (/** @type {CloseEvent} */ ev) => {
          clearTimer(t); fin();
          if (lives.get(e.origin) !== l || l.sock !== ws) return;
          const was = l.open; closeLive(e.origin, l, null);
          if (ev && ev.code === 4401) { refresh(e.origin); return; }      // the Server dropped this device (Revoke): the token check says so, and the shell forgets the key
          send();
          if (was || !l.gaveUp) later(e.origin);
        });
      });
      if (!l.open) {      // no list in time (or no socket at all): this try is over, its socket closed, and the next one waits its turn
        if (!push || lives.get(e.origin) !== l) return;
        if (l.sock) closeLive(e.origin, l, l.sock);
        if (l.gaveUp) send(); else later(e.origin);
        return;
      }
      // what the socket does not carry: the Server's SSH hosts and its projects (names only), read once per connection
      {
        const [sv, pj, su] = await Promise.all([c.json("/api/servers").catch(() => null), c.json("/api/projects").catch(() => null), c.json("/api/stepup").catch(() => null)]);
        if (lives.get(e.origin) === l) {
          l.access = su && su.json && su.json.access === "read" ? "read" : "full";      // the device's scope on that Server (gate.js): Read only says so before anything is refused
          const aliases = (/** @type {any} */ j, /** @type {string} */ k, /** @type {string} */ f) => (j && j.status === 200 && j.json && Array.isArray(j.json[k]) ? j.json[k].map((x) => x && x[f]).filter((x) => typeof x === "string" && x) : []);
          l.ssh = aliases(sv, "servers", "alias"); l.projects = aliases(pj, "projects", "name");
          if (pj && pj.status === 200 && pj.json && Array.isArray(pj.json.projects)) l.pprojects = pj.json.projects.filter((/** @type {any} */ x) => x && typeof x.name === "string" && typeof x.path === "string").map((/** @type {any} */ x) => ({ name: x.name, path: x.path }));
          l.colors = serverColors(l.pcolors, l.pprojects); send();
        }
      }
    })().finally(() => { l.connecting = null; });
    return l.connecting;
  }

  /** @param {LinkEntry} e */
  async function check(e) {
    const prev = seen.get(e.origin);
    /** @type {Seen} */ const s = { status: "offline", level: prev ? prev.level : 0, minLevel: prev ? prev.minLevel : 0, version: prev ? prev.version : "", features: prev ? prev.features : [], lastSeen: prev ? prev.lastSeen : 0, reconfirm: false, problem: "", note: prev ? prev.note : "", name: prev ? prev.name || "" : "" };
    const l = lives.get(e.origin), up = !!(l && l.open);      // a socket that is open and bringing its chats outweighs one failed hello
    let h = null;
    try { const r = await hello(e.origin); h = r.ok ? await r.json() : null; } catch { h = null; }
    if (!h && !up) { seen.set(e.origin, s); return; }      // no answer like a Server's (a proxy's error page, a restart, no network): offline, try again later
    if (h) s.name = helloName(h) || s.name;
    const name = s.name || e.name || serverName(e.origin);
    if (h) {
      const w = levelWords(h, name);
      s.level = Number.isInteger(h.level) ? h.level : 0; s.minLevel = Number.isInteger(h.minLevel) ? h.minLevel : 0; s.version = typeof h.version === "string" ? h.version.slice(0, 40) : "";
      s.features = Array.isArray(h.features) ? h.features.filter((/** @type {unknown} */ f) => typeof f === "string").slice(0, 20) : []; s.note = w.note;
      if (w.problem) { s.problem = w.problem; seen.set(e.origin, s); if (l) closeLive(e.origin, l, l.sock); return; }      // a protocol level this app can't use: say so, and leave its token alone
      if (l && l.problem && prev && prev.level === s.level && prev.minLevel === s.minLevel) { s.problem = l.problem; seen.set(e.origin, s); return; }      // its socket refused this level, and nothing changed since
    }
    try { await shell.accessToken(e.origin, false); s.status = "connected"; s.lastSeen = now(); }
    catch (err) {
      const le = asLinkError(err);
      if (le.code === "device_removed") { s.status = "revoked"; e.state = "revoked"; }
      else if (le.code === "reconfirm_required") { s.status = "offline"; s.reconfirm = true; s.lastSeen = now(); }
    }
    seen.set(e.origin, s);
    if (s.status === "revoked") { forget(e.origin); prefs.drop(e.origin); }      // "deletes everything cached from that Server" (spec 7); a new link asks about Sync again
    else if (s.status === "connected" && push) await connect(e);
  }
  /** Read the shell's list again and check every linked machine (or the one at \`origin\`). */
  async function refresh(origin = "") {
    const scope = origin || "*", mine = (gens.get(scope) || 0) + 1; gens.set(scope, mine);
    const stale = () => gens.get(scope) !== mine;
    let list;
    try { list = await shell.links(); } catch { return; }
    if (stale()) return;
    listed = true;
    entries = (Array.isArray(list && list.servers) ? list.servers : []).filter((e) => e && isServerOrigin(e.origin));
    // a request still waiting from before (the app was closed, or nothing is polling it): asked once, so an approval given meanwhile turns it into a link
    const waits = entries.filter((e) => e.state === "pending" && (!origin || e.origin === origin) && !pollers.has(e.origin));
    if (waits.length) {
      await Promise.all(waits.map((e) => shell.linkStatus(e.origin).catch(() => null)));
      try { list = await shell.links(); } catch { return; }
      if (stale()) return;
      entries = (Array.isArray(list && list.servers) ? list.servers : []).filter((e) => e && isServerOrigin(e.origin));
    }
    for (const o of [...lives.keys()]) if (!entries.some((e) => e.origin === o && e.state === "linked")) forget(o);      // unlinked or revoked here: nothing of it is kept
    for (const e of entries) if (e.state !== "linked") prefs.drop(e.origin);      // nor its Sync choice: a new link starts with Sync off
    sweepRemotePicks(entries.filter((e) => e.state === "linked").map((e) => e.origin));      // nor the account, model and mode it picked for new chats there (and the keys an older version made by machine id)
    for (const e of entries) if (e.state === "linked" && (!origin || e.origin === origin) && seen.has(e.origin) && !(lives.get(e.origin) || {}).open) seen.set(e.origin, { ...(/** @type {Seen} */ (seen.get(e.origin))), status: "reconnecting" });
    send();
    await Promise.all(entries.filter((e) => e.state === "linked" && (!origin || e.origin === origin)).map(check));
    send();      // always: a later refresh that finished first must not leave these results unsent
  }
  /** @param {string} origin */
  function client(origin) { return createServerClient({ shell, origin, onRefusal: () => { refresh(origin); } }); }
  const byId = (/** @type {string} */ id) => machines().find((x) => x.id === id) || null;
  /** @type {Map<string, ReturnType<typeof remoteNet>>} */ const nets = new Map();
  const netOf = (/** @type {string} */ origin) => { let n = nets.get(origin); if (!n) { n = remoteNet(client(origin)); nets.set(origin, n); } return n; };
  /**
   * One Server's chats, for a chat view on it (ui/remoteChat.js): the same messages a chat here reads, over that Server's socket. ws.send / ws.call as lib/socket.js
   * (call: the answer that echoes its rid, or { ok: false, error } when not connected or no answer came); on(fn): every other message; terms(), accounts(), modes(): what
   * its v2_term_list and events said; access(): "full" or "read" (the device's scope there); net: that Server as a lib/net.js net. null: no such machine.
   * @param {string} id
   */
  function session(id) {
    const m = byId(id); if (!m || m.state !== "linked") return null;
    const origin = m.origin, cur = () => { const l = lives.get(origin); return l && l.open && l.sock ? l : null; };
    const send = (/** @type {Record<string, unknown>} */ obj) => { const l = cur(); if (!l || !l.sock) return false; try { l.sock.send(JSON.stringify(l.csrf ? { ...obj, csrf: l.csrf } : obj)); return true; } catch { return false; } };
    return {
      id, origin, name: m.name,
      level: () => { const x = byId(id); return x ? x.level : 0; },
      open: () => !!cur(),
      ws: {
        send,
        /** @param {Record<string, unknown>} msg @param {number} [ms] @returns {Promise<any>} */
        call(msg, ms = 15000) {
          const l = cur(); if (!l) return Promise.resolve({ ok: false, error: "not connected" });
          const rid = "rs" + ++l.rid + "-" + now().toString(36);
          return new Promise((resolve) => {
            const t = setTimer(() => { if (l.calls.delete(rid)) resolve({ ok: false, error: m.name + " did not answer", timeout: true }); }, ms);
            l.calls.set(rid, (a) => { clearTimer(t); resolve(a); });
            if (!send({ ...msg, rid })) { l.calls.delete(rid); clearTimer(t); resolve({ ok: false, error: "not connected" }); }
          });
        },
      },
      /** @param {(m: any) => void} fn */
      on(fn) { if (!subs.has(origin)) subs.set(origin, new Set()); /** @type {Set<(m: any) => void>} */ (subs.get(origin)).add(fn); return () => { const s = subs.get(origin); if (s) { s.delete(fn); if (!s.size) subs.delete(origin); } }; },
      terms: () => { const l = lives.get(origin); return l ? l.terms : []; },
      /** That Server's v2_term_list has arrived on the open socket (an empty accounts() then means it listed none, not that it has not answered yet). */
      listed: () => !!cur(),
      /** No socket to that Server now, after one was open or after it gave up (not just a first connection still being made: that is "waiting" for its list). */
      dropped: () => { const l = lives.get(origin); return !!l && !cur() && !l.sock && (l.lost || l.gaveUp); },
      accounts: () => { const l = lives.get(origin); return l ? l.accounts : []; },
      modes: () => { const l = lives.get(origin); return l ? l.modes : []; },
      access: () => { const l = lives.get(origin); return l && l.access === "read" ? "read" : "full"; },
      net: netOf(origin),
    };
  }
  return {
    /** @param {(list: unknown[]) => void} p */
    start(p) { push = p; refresh(); },
    stop() { push = null; for (const o of [...lives.keys()]) forget(o); },
    /** @param {string} id */
    retry(id) { const m = byId(id); if (!m) return; const l = lives.get(m.origin); if (l) { l.tries = 0; l.gaveUp = false; l.problem = ""; if (l.timer) { clearTimer(l.timer); l.timer = null; } } refresh(m.origin); },
    /** The Sync choice for one Server, kept by the engine, which copies (sync-desktop.js). backfill: also the last 30 days (asked as Sync goes on). @param {string} id @param {boolean} on @param {{ backfill?: boolean }} [o] */
    setSync(id, on, o = {}) { const m = byId(id); if (!m) return; prefs.set(m.origin, { ...prefs.get(m.origin), on: !!on, backfill: !!o.backfill }); send(); },
    /** Try Sync again after a pause or a failure (quota, revoked, offline). @param {string} id */
    resumeSync(id) { const m = byId(id); if (m && prefs.resume) prefs.resume(m.origin); },
    /** Fleet's machine tree saved in this login's settings on that Server (the device's login is its owner's), so every linked device draws the same tree. @param {string} id @param {string[]} entries */
    async saveTree(id, entries) {
      const m = byId(id); if (!m) return false;
      try {
        const r = await client(m.origin).request("/api/v2/settings", { method: "POST", headers: { "content-type": "application/json", "x-byx": "1" }, body: JSON.stringify({ sidebar: { fleetTree: entries } }) });
        if (!r.ok) return false;
        const l = lives.get(m.origin); if (l) { l.tree = entries; send(); }
        return true;
      } catch { return false; }
    },
    /** @param {string} id @param {boolean} on */
    setImages(id, on) { const m = byId(id); if (!m) return; prefs.set(m.origin, { ...prefs.get(m.origin), images: !!on }); send(); },
    /**
     * A new chat on a connected Server, in its home folder or one of its projects (by name: a path is never sent). The Server checks everything again.
     * account: one of that Server's own account names (anything else is dropped: its default); model: sent as given; permission: one of the modes it offers (for that account, when it lists them), else 'default'; plan wins.
     * @param {string} id @param {{ text?: string, name?: string, project?: string, plan?: boolean, images?: unknown[], account?: string, model?: string, permission?: string }} o
     * @returns {Promise<{ ok: true, term: string } | { ok: false, error: string }>}
     */
    async startChat(id, o = {}) {
      const m = byId(id), l = m ? lives.get(m.origin) : null;
      if (!m || !l || !l.open || !l.sock || m.status !== "connected") return { ok: false, error: (m ? m.name : "That Server") + " is not connected, so a chat can't start there." };
      const project = typeof o.project === "string" && o.project && o.project !== "~" ? o.project : "~";
      if (project !== "~" && !l.projects.includes(project)) return { ok: false, error: project + " is not a project on " + m.name + " (any more). Pick another folder." };
      const offered = serverModes(l.accounts, o.account, l.modes);
      const rid = "lsc" + ++l.rid + "-" + now().toString(36);
      /** @type {Record<string, unknown>} */ const msg = { type: "v2_term_create", rid, csrf: l.csrf, project, permissionMode: o.plan ? "plan" : typeof o.permission === "string" && offered.includes(o.permission) ? o.permission : "default", name: String(o.name || "New chat").slice(0, 40) };
      if (typeof o.account === "string" && l.accounts.some((a) => a && a.name === o.account)) msg.account = o.account;
      if (typeof o.model === "string" && o.model) msg.model = o.model;
      if (o.text) msg.text = String(o.text);
      if (Array.isArray(o.images) && o.images.length) msg.images = o.images;
      const sock = l.sock;
      const answer = await new Promise((/** @type {(m: any) => void} */ done) => {
        const t = setTimer(() => { l.waits.delete(rid); done({ type: "v2_term_error", error: m.name + " did not answer. Check its chats before trying again: the chat may have been started.", code: "failed" }); }, START_MS);
        l.waits.set(rid, { done: (x) => { clearTimer(t); done(x); } });
        try { sock.send(JSON.stringify(msg)); } catch { l.waits.delete(rid); clearTimer(t); done({ type: "v2_term_error", error: "Not connected to " + m.name + ". Try again in a moment.", code: "failed" }); }
      });
      if (answer.type === "v2_term_created" && answer.terminal && typeof answer.terminal.id === "string") {
        if (lives.get(m.origin) === l && !l.chats.has(answer.terminal.id)) { l.terms = reduceTerms(l.terms, answer); l.chats = chatsOf(l.terms); send(); }      // (its socket's copy of the answer did this already)
        return { ok: true, term: answer.terminal.id };
      }
      return { ok: false, error: (m.name + ": ") + (typeof answer.error === "string" && answer.error ? answer.error : "the chat could not start") };
    },
    refresh,
    /** Every entry of the shell's list (the waiting ones too), whenever it changes. @param {(entries: LinkEntry[]) => void} fn */
    watch(fn) { watchers.add(fn); return () => watchers.delete(fn); },
    machines,
    entries: () => entries,
    /** A Link a Server flow polls this origin itself (on) or no longer (off). @param {string} origin @param {boolean} on */
    polling(origin, on) { if (on) pollers.add(origin); else pollers.delete(origin); },
    /** The 30-day re-confirm: a fresh code from that Server's authenticator, sent by the shell with a signed proof. @param {string} origin @param {string} code */
    async reconfirm(origin, code) { await shell.reconfirm(origin, code); await refresh(origin); },
    /** Forget a Server here (key, token, entry). @param {string} origin */
    async unlink(origin) { await shell.unlink(origin); seen.delete(origin); forget(origin); prefs.drop(origin); forgetRemotePicks(origin); await refresh(); },
    /** A client for one Linked Server's API. @param {string} origin */
    client,
    session,
  };
}
