// The console's one way to reach its engine: every HTTP request (fetch) and every WebSocket of web/src goes through here (test/web-transport.test.js checks that nothing else calls them).
// Two modes, chosen once at start-up (main.js, before anything else runs):
//   - browser (a Server serves the console): exactly as before. Relative URLs on the page's own origin, the session cookie (credentials: "same-origin"), and the CSRF header the callers add;
//     a WebSocket goes to ws(s)://<this host><path>.
//   - desktop (Byx Desktop's bundled console, on the Tauri app origin, cross-origin to its engine): every request goes to the engine's base URL with the shell's auth headers and no cookie
//     (credentials: "omit"; the engine answers CORS for the app origin only, local-auth.js and security-headers.js); a WebSocket cannot carry headers, so each one first asks
//     POST /api/local/ws-ticket for a one-time ticket (30 s, single use) and connects with ?ticket=.
//
// The hand-off from the shell (Byx Desktop, B10): before the console's own scripts load, the shell's webview initialization script (Tauri: WebviewWindowBuilder::initialization_script,
// which runs on every page load, before the page's scripts) sets one plain, configurable property on window:
//     window.__BYX_DESKTOP__ = { baseUrl: "http://127.0.0.1:<port from BYX_READY>", headers: { "X-Byx-Launch": "<the per-launch secret>" } };
// readDesktopConfig() reads it once, checks it, and deletes it from window, so the secret lives only inside this module afterwards (never in localStorage, a cookie or a URL).
// Rules it enforces: baseUrl is exactly http://127.0.0.1:<1-65535> (no path, no other host: the engine refuses "localhost" anyway); headers holds X-Byx-Launch and nothing else, a value of
// 32-512 visible ASCII characters. Anything else throws (the message never repeats a value) and the console shows why instead of starting half-connected.
// No __BYX_DESKTOP__ at all = browser mode.
//
// Linked Servers (spec 7, desktop only): a paired Byx Server's API, reached straight from the webview (serverRequest, serverSocket, serverHello). The address is checked to be
// https://<name>.ts.net[:port] (the webview's CSP allows nothing else remote); a request carries the shell's 15-minute access token as Authorization: Bearer and never the launch
// secret or a cookie; a WebSocket carries the Server's one-time ticket (POST /api/devices/ws-ticket with the token) in ?ticket=. lib/linkedServers.js asks the shell for the tokens.
//
// Notes for the bundled console (B10): the webview CSP must allow connect-src http://127.0.0.1:* ws://127.0.0.1:* and img-src data: (pictures arrive as data: URLs, see mediaSrc);
// the console's static files (index.html, /v2/*, /vendor/xterm/*, icons) are bundled with the app, not fetched from the engine (a <script> or <link> cannot carry the secret).

/** @typedef {{ baseUrl: string, headers: Record<string, string> }} DesktopConfig */
/** @typedef {{ base: string, ws: string, headers: Record<string, string> }} Live */

const BASE_RE = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/;
const SECRET_RE = /^[\x21-\x7e]{32,512}$/;
const HEADER = "x-byx-launch";      // the launch secret's header (local-auth.js SECRET_HEADER); header names are case-blind
const TICKET_PATH = "/api/local/ws-ticket";

/** @type {Live | null} */
let live = null;

/**
 * The shell's hand-off (see the top of this file): null when there is none (browser mode). Reads window.__BYX_DESKTOP__ once and deletes it. Throws on a malformed one.
 * @param {any} [win] @returns {DesktopConfig | null}
 */
export function readDesktopConfig(win = globalThis) {
  if (!win || win.__BYX_DESKTOP__ === undefined) return null;
  const c = win.__BYX_DESKTOP__;
  try { delete win.__BYX_DESKTOP__; } catch { /* a non-configurable property stays; the values are still checked */ }
  return checkConfig(c);
}

/** @param {any} c @returns {DesktopConfig} */
function checkConfig(c) {
  const bad = (/** @type {string} */ why) => new Error("The desktop app gave the console a bad engine connection (" + why + "). Restart the app.");
  if (!c || typeof c !== "object") throw bad("not an object");
  const m = typeof c.baseUrl === "string" ? BASE_RE.exec(c.baseUrl) : null;
  if (!m || Number(m[1]) > 65535) throw bad("baseUrl must be http://127.0.0.1:<port>");
  const h = c.headers;
  if (!h || typeof h !== "object") throw bad("no headers");
  const keys = Object.keys(h), k = keys[0];
  if (keys.length !== 1 || !k || k.toLowerCase() !== HEADER.toLowerCase()) throw bad("headers must hold " + HEADER + " only");
  const v = h[k];
  if (typeof v !== "string" || !SECRET_RE.test(v)) throw bad(HEADER + " must be 32-512 visible ASCII characters");
  return { baseUrl: c.baseUrl, headers: { [HEADER]: v } };
}

/** Switch to desktop mode with a checked hand-off (null keeps browser mode). Called once, before the first request. @param {DesktopConfig | null} c */
export function configure(c) {
  if (!c) { live = null; return; }
  const ok = checkConfig(c);
  live = { base: ok.baseUrl, ws: "ws://" + ok.baseUrl.slice("http://".length), headers: { ...ok.headers } };
}

/** @returns {"browser" | "desktop"} */
export const transportMode = () => (live ? "desktop" : "browser");

/** @param {string} path */
function checkPath(path) {
  if (typeof path !== "string" || !path.startsWith("/") || path.startsWith("//")) throw new TypeError("transport: a path on the engine must start with one /: " + String(path).slice(0, 80));
}

/**
 * fetch() for a path on the engine ("/api/..."). Browser: fetch(path) with the session cookie, as before. Desktop: the engine's base URL, the auth headers added, no cookie.
 * @param {string} path @param {RequestInit} [init] @returns {Promise<Response>}
 */
export function request(path, init = {}) {
  if (!live) return fetch(path, { credentials: "same-origin", ...init });
  try { checkPath(path); } catch (e) { return Promise.reject(e); }      // rejects, as a bad fetch does in the browser, so a caller's .catch() sees it
  const h = init.headers, extra = h instanceof Headers || Array.isArray(h) ? Object.fromEntries(new Headers(h)) : /** @type {Record<string, string>} */ (h || {});
  return fetch(live.base + path, { ...init, credentials: "omit", headers: { ...extra, ...live.headers } });
}

/**
 * An upload with progress (fetch() reports none): POST the body to a path on the engine with XMLHttpRequest. Browser: the page's origin and cookie, as request().
 * Desktop: the engine's base URL and the auth headers, no cookie. onProgress(sent, total) while the bytes go out. Returns { done, abort }: done resolves
 * { status, json } (status 0 = the connection failed or was aborted; json null when the answer is not JSON) and never rejects.
 * @param {string} path @param {Blob} body @param {{ headers?: Record<string, string>, onProgress?: (sent: number, total: number) => void }} [opts]
 * @returns {{ done: Promise<{ status: number, json: any }>, abort: () => void }}
 */
export function upload(path, body, { headers = {}, onProgress } = {}) {
  /** @type {XMLHttpRequest | null} */ let x = null;
  const done = new Promise((resolve) => {
    try { checkPath(path); } catch { resolve({ status: 0, json: null }); return; }
    x = new XMLHttpRequest();
    x.open("POST", live ? live.base + path : path);
    x.withCredentials = !live;
    for (const [k, v] of Object.entries({ ...headers, ...(live ? live.headers : {}) })) x.setRequestHeader(k, v);
    if (onProgress && x.upload) x.upload.onprogress = (e) => onProgress(e.loaded, e.lengthComputable ? e.total : body.size);
    const end = () => { const r = /** @type {XMLHttpRequest} */ (x); let j = null; try { j = JSON.parse(r.responseText); } catch { /* not JSON */ } resolve({ status: r.status, json: j }); };
    x.onload = end; x.onerror = () => resolve({ status: 0, json: null }); x.onabort = () => resolve({ status: 0, json: null });
    x.send(body);
  });
  return { done, abort: () => { if (x) x.abort(); } };
}

/** A one-time WebSocket ticket from the engine (desktop only). @returns {Promise<string>} */
async function ticket() {
  const r = await request(TICKET_PATH, { method: "POST", cache: "no-store" });
  const j = r.ok ? await r.json() : null;
  if (!j || typeof j.ticket !== "string" || !j.ticket) throw new Error("the engine gave no WebSocket ticket");
  return j.ticket;
}

/**
 * Open a WebSocket to a path on the engine ("/ws", "/term-ws?id=t1"). ready(ws) gets the new socket to wire up: at once in the browser (as before), after a ticket in desktop.
 * failed() is called instead when no ticket could be had (the engine is down or restarting): the caller retries as it does after a close.
 * Returns cancel(): a ticket that arrives after it opens nothing.
 * @param {string} path @param {(ws: WebSocket) => void} ready @param {() => void} failed @returns {() => void}
 */
export function openSocket(path, ready, failed) {
  if (!live) { ready(new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + path)); return () => {}; }
  checkPath(path);
  const to = live.ws + path + (path.includes("?") ? "&" : "?") + "ticket=";
  let off = false;
  ticket().then((t) => { if (!off) ready(new WebSocket(to + encodeURIComponent(t))); }, () => { if (!off) failed(); });
  return () => { off = true; };
}

// Pictures the engine serves (attached images, the Files preview). An <img> cannot send the auth headers, so in desktop the picture is fetched with them and handed over as a data: URL
// (dom.js safeUrl allows data: for png, jpeg, gif and webp only; anything else is not shown). Kept per path, a bounded number, so a redraw does not fetch it again.
const RASTER = /^image\/(png|jpe?g|gif|webp)$/i;
const MEDIA_CAP = 100;
/** @type {Map<string, Promise<string>>} */
const media = new Map();
/** @param {Blob} b @returns {Promise<string>} */
const dataUrl = (b) => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result)); fr.onerror = () => rej(fr.error); fr.readAsDataURL(b); });
/**
 * The address an <img> should show for a picture at `path` on the engine: set(url) is called with it, at once in the browser (the path itself, as before), later in desktop.
 * opts.keep = false: fetch it again every time (a file that can change on disk).
 * @param {string} path @param {(url: string) => void} set @param {{ keep?: boolean }} [opts]
 */
export function mediaSrc(path, set, { keep = true } = {}) {
  if (!live) { set(path); return; }
  let p = keep ? media.get(path) : undefined;
  if (!p) {
    p = request(path, { cache: "no-store" }).then((r) => (r.ok ? r.blob() : null)).then((b) => (b && RASTER.test(b.type) ? dataUrl(b) : ""));
    if (keep) {
      const mine = p; media.set(path, mine);
      while (media.size > MEDIA_CAP) media.delete(/** @type {string} */ (media.keys().next().value));
      mine.then((u) => { if (!u && media.get(path) === mine) media.delete(path); }, () => { if (media.get(path) === mine) media.delete(path); });
    }
  }
  p.then((u) => { if (u) set(u); }, () => {});
}

// ---- Linked Servers (see the top of this file)
const SERVER_RE = /^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.){2,}ts\.net(?::[1-9]\d{0,4})?$/;
const TOKEN_RE = /^byxd1\.[A-Za-z0-9._-]{1,250}$/;
/** A Linked Server's origin as lib/linkedServers.js normalizeAddress makes it. @param {unknown} origin */
export const isServerOrigin = (origin) => typeof origin === "string" && SERVER_RE.test(origin) && Number((/:(\d+)$/.exec(origin) || [])[1] || 443) <= 65535;
/** @param {string} origin @param {string} path */
function serverUrl(origin, path) {
  if (!isServerOrigin(origin)) throw new TypeError("transport: not a Linked Server address: " + String(origin).slice(0, 80));
  checkPath(path);
  return origin + path;
}
/** The headers of a Linked Server request: the caller's, minus anything that would carry this computer's own credentials, plus the token. @param {RequestInit["headers"]} h @param {string} token */
function serverHeaders(h, token) {
  const extra = h instanceof Headers || Array.isArray(h) ? Object.fromEntries(new Headers(h)) : /** @type {Record<string, string>} */ ({ ...(h || {}) });
  for (const k of Object.keys(extra)) if (/^(x-byx-launch|cookie|authorization)$/i.test(k)) delete extra[k];
  if (token !== "") { if (!TOKEN_RE.test(token)) throw new TypeError("transport: not an access token"); extra.authorization = "Bearer " + token; }
  return extra;
}

/**
 * fetch() for a path on a Linked Server, with its access token (from the shell; lib/linkedServers.js). No cookie, no launch secret. token "": no Authorization (GET /api/hello).
 * @param {string} origin @param {string} path @param {string} token @param {RequestInit} [init] @returns {Promise<Response>}
 */
export function serverRequest(origin, path, token, init = {}) {
  let url, headers;
  try { url = serverUrl(origin, path); headers = serverHeaders(init.headers, token); } catch (e) { return Promise.reject(e); }
  return fetch(url, { ...init, credentials: "omit", redirect: "error", headers });
}

/**
 * An upload to a Linked Server (a chat's file, POST /api/v2/term-files), with its access token: XMLHttpRequest for the progress, no cookie, no launch secret.
 * Resolves { status, json } like upload() above (status 0: it did not get there). @param {string} origin @param {string} path @param {string} token @param {Blob} body
 * @param {{ headers?: Record<string, string>, onProgress?: (sent: number, total: number) => void }} [o]
 */
export function serverUpload(origin, path, token, body, { headers = {}, onProgress } = {}) {
  /** @type {XMLHttpRequest | null} */ let x = null;
  const done = new Promise((resolve) => {
    let url, hs; try { url = serverUrl(origin, path); hs = serverHeaders(headers, token); } catch { resolve({ status: 0, json: null }); return; }
    x = new XMLHttpRequest(); x.open("POST", url); x.withCredentials = false;
    for (const [k, v] of Object.entries(hs)) x.setRequestHeader(k, v);
    if (onProgress && x.upload) x.upload.onprogress = (e) => onProgress(e.loaded, e.lengthComputable ? e.total : body.size);
    const end = () => { const r = /** @type {XMLHttpRequest} */ (x); let j = null; try { j = JSON.parse(r.responseText); } catch { /* not JSON */ } resolve({ status: r.status, json: j }); };
    x.onload = end; x.onerror = () => resolve({ status: 0, json: null }); x.onabort = () => resolve({ status: 0, json: null });
    x.send(body);
  });
  return { done, abort: () => { if (x) x.abort(); } };
}

/** A Linked Server's hello (GET /api/hello: its protocol level, version and features), before any token exists. @param {string} origin */
export const serverHello = (origin) => serverRequest(origin, "/api/hello", "", { cache: "no-store" });

/** A WebSocket to a path on a Linked Server with its one-time ticket. @param {string} origin @param {string} path @param {string} ticket @returns {WebSocket} */
export function serverSocket(origin, path, ticket) {
  const url = serverUrl(origin, path);
  if (typeof ticket !== "string" || !/^[A-Za-z0-9_-]{8,128}$/.test(ticket)) throw new TypeError("transport: not a socket ticket");
  return new WebSocket("wss://" + url.slice("https://".length) + (path.includes("?") ? "&" : "?") + "ticket=" + encodeURIComponent(ticket));
}
