// Linked Servers, the console's side (spec 7, "Device pairing"; M4): "Link a Server", the calls to a Linked Server's API, and the machines provider for
// the Server switching UI (lib/machines.js createMachines({ provider }), which today only has lib/machinesMock.js).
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
//   createLinkedProvider(o)       the Linked Servers as lib/machines.js machines: connected, offline, revoked; plus the waiting ones and the 30-day re-confirm
//
// Refusals from a Server (src/protocol.ts DeviceRefusal): "token_expired" asks the shell for a fresh token once; "device_removed" (revoked on the Server)
// is believed by the shell only from its own signed request, which then deletes the key: the console shows "This Server removed this device" and
// Link again; "reconfirm_required" (30 days) asks for a fresh code from that Server's authenticator, which the shell sends with a signed proof.
import { serverRequest, serverHello, serverSocket, isServerOrigin } from "./transport.js";

export const CLIENT_LEVEL = 2;          // the protocol level this console speaks: src/protocol.ts PROTOCOL_LEVEL (test/linked-servers.test.js checks they agree)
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
  return {
    origin,
    request,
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

// ---- one shared provider for the whole console (Settings' Linked Servers section now; lib/machines.js createMachines({ provider }) once the switching UI is in)

/** @type {{ shell: Shell, provider: ReturnType<typeof createLinkedProvider> } | null | undefined} */
let shared;
/** The shell and the provider, made once; null outside Byx Desktop's window. @param {any} [win] */
export function desktopLinks(win = globalThis) {
  if (shared === undefined) { const shell = shellOf(win); shared = shell ? { shell, provider: createLinkedProvider({ shell }) } : null; }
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
 * The Linked Servers as lib/machines.js machines (its MachineProvider: start(push), stop(), retry(id)). A machine is checked when the provider starts,
 * on retry(id) and on refresh(): its hello (reachable, its level and version) and an access token (still paired, not due for the re-confirm). No timer runs.
 * Chats are empty until the Server switching UI reads them over the machine's socket (M5); a revoked machine keeps none.
 * Beyond the machine fields: origin, state ("linked" | "revoked") and reconfirm (true: the 30-day re-confirm is due).
 * @param {{ shell: Shell, hello?: (origin: string) => Promise<Response>, now?: () => number }} o
 */
export function createLinkedProvider({ shell, hello = serverHello, now = () => Date.now() }) {
  /** @type {((list: unknown[]) => void) | null} */ let push = null;
  /** @type {LinkEntry[]} */ let entries = [];
  /** @type {Map<string, { status: string, level: number, minLevel: number, version: string, lastSeen: number, reconfirm: boolean }>} */ const seen = new Map();
  /** @type {Set<(entries: LinkEntry[]) => void>} */ const watchers = new Set();
  /** @type {Set<string>} */ const pollers = new Set();      // origins a running Link a Server flow is polling (refresh leaves those to it)
  let gen = 0;
  const machines = () => {
    const taken = new Set();
    return entries.filter((e) => e.state !== "pending").map((e) => {
      const s = seen.get(e.origin) || { status: e.state === "revoked" ? "revoked" : "reconnecting", level: 0, minLevel: 0, version: "", lastSeen: 0, reconfirm: false };
      const status = e.state === "revoked" ? "revoked" : s.status;
      return { id: machineId(e.origin, taken), name: e.name || serverName(e.origin), baseUrl: e.origin, origin: e.origin, state: e.state, status, level: s.level, minLevel: s.minLevel, version: s.version,
        lastSeen: s.lastSeen, reconfirm: status !== "revoked" && s.reconfirm, sync: { on: false, images: true, waiting: 0, records: 0, lastAt: 0 }, sshHosts: [], chats: [] };
    });
  };
  const send = () => { if (push) push(machines()); for (const w of watchers) w(entries); };
  /** @param {LinkEntry} e */
  async function check(e) {
    const prev = seen.get(e.origin), s = { status: "offline", level: prev ? prev.level : 0, minLevel: prev ? prev.minLevel : 0, version: prev ? prev.version : "", lastSeen: prev ? prev.lastSeen : 0, reconfirm: false };
    try {
      const r = await hello(e.origin), h = r.ok ? await r.json() : null;
      if (!h || helloProblem(h)) { seen.set(e.origin, s); return; }
      s.level = h.level; s.minLevel = h.minLevel || 0; s.version = typeof h.version === "string" ? h.version.slice(0, 40) : "";
    } catch { seen.set(e.origin, s); return; }
    try { await shell.accessToken(e.origin, false); s.status = "connected"; s.lastSeen = now(); }
    catch (err) {
      const le = asLinkError(err);
      if (le.code === "device_removed") { s.status = "revoked"; e.state = "revoked"; }
      else if (le.code === "reconfirm_required") { s.status = "offline"; s.reconfirm = true; s.lastSeen = now(); }
    }
    seen.set(e.origin, s);
  }
  /** Read the shell's list again and check every linked machine (or the one at `origin`). */
  async function refresh(origin = "") {
    const mine = ++gen;
    let list;
    try { list = await shell.links(); } catch { return; }
    if (mine !== gen) return;
    entries = (Array.isArray(list && list.servers) ? list.servers : []).filter((e) => e && isServerOrigin(e.origin));
    // a request still waiting from before (the app was closed, or nothing is polling it): asked once, so an approval given meanwhile turns it into a link
    const waits = entries.filter((e) => e.state === "pending" && (!origin || e.origin === origin) && !pollers.has(e.origin));
    if (waits.length) {
      await Promise.all(waits.map((e) => shell.linkStatus(e.origin).catch(() => null)));
      try { list = await shell.links(); } catch { return; }
      if (mine !== gen) return;
      entries = (Array.isArray(list && list.servers) ? list.servers : []).filter((e) => e && isServerOrigin(e.origin));
    }
    for (const e of entries) if (e.state === "linked" && (!origin || e.origin === origin) && seen.has(e.origin)) seen.set(e.origin, { ...seen.get(e.origin), status: "reconnecting" });
    send();
    await Promise.all(entries.filter((e) => e.state === "linked" && (!origin || e.origin === origin)).map(check));
    send();      // always: a later refresh that finished first must not leave these results unsent
  }
  return {
    /** @param {(list: unknown[]) => void} p */
    start(p) { push = p; refresh(); },
    stop() { push = null; },
    /** @param {string} id */
    retry(id) { const m = machines().find((x) => x.id === id); if (m) refresh(m.origin); },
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
    async unlink(origin) { await shell.unlink(origin); seen.delete(origin); await refresh(); },
    /** A client for one Linked Server's API. @param {string} origin */
    client(origin) { return createServerClient({ shell, origin, onRefusal: () => { refresh(origin); } }); },
  };
}
