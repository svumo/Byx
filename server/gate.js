"use strict";
// The access gate: every decision about WHO may talk to Byx lives here, in one in-process module.
//
//   createGate({ logins, devices, whois, totpFile, passkeysFile, ... }) -> gate
//   gate.checkHttp(req)     -> a decision for a plain HTTP request:   allow | redirect (308) | unlock (303 to /unlock) | locked (401) | deny (403)
//   gate.checkUpgrade(req)  -> a decision for /ws and /term-ws: allow | deny
//   gate.reply(res, d)      -> writes the response for any decision that is not "allow"
//   gate.serve(req, res, d) -> serves the pages the gate owns once a request is allowed (/unlock, /api/stepup, /2fa, /api/passkey/*); true when it did
//   gate.writeAllowed(req)  -> the CSRF guard every state-changing endpoint uses (same-origin + X-Byx + JSON)
//   gate.step / gate.passkeys / gate.audit   the second factor, the passkey store, and the audit-event buffer
//
// `whois(ip) -> { login, device }` is injected (server.js passes `tailscale whois`), so tests need no tailscale.
// Nothing here knows about chats or terminals. The order of checks:
//   /api/browser-agent/: loopback only (the live browser's per-chat key is checked by v2/livebrowser.js)
//   everything else: tailnet identity (login + device) -> https redirect -> second factor -> the route
// The one exception is /api/browser-agent/ (the live browser's MCP server on this machine): loopback only, and v2/livebrowser.js checks its own per-chat key.
// There is no other local door: nothing on this machine can start a chat or fire a webhook without a signed-in, unlocked browser.
//
// A paired Byx Desktop on a Server (spec 7; createGate({ paired }), devices.js) is a third kind of caller, and Tailscale identity is still required on every one of its requests:
//   /api/hello, /api/devices/pair/start and /pair/status: the allowed login (whois) only, not the device list (a machine that is not in BYX_DEVICES yet asks to be added)
//   the other /api/devices/ routes: the full identity (login and device: BYX_DEVICES, or a machine a paired device is bound to, auth.js deviceIdentity); the device API (devices.js) checks the key's proof
//   a request with Authorization: Bearer <access token>: that identity, then the token (looked up on every request, so a revoked device is refused at once);
//     it stands in for the second factor on the app's routes, never on the console-only ones (the Security page, pairing, the second-factor pages)
//   a WebSocket with ?ticket= (one-time, from /api/devices/ws-ticket): that identity, the same locked / https checks, a Tauri app Origin and a live ticket; the socket is closed when the
//     access token the ticket was fetched with expires (server.js, 4440), so it never outlives its 15 minutes
//   A machine BYX_DEVICES leaves out reaches only these device requests through pairing: the browser console still asks the plain identity (BYX_DEVICES only).
//   /api/v2/sync/: a Sync token only (scope "sync", devices.js issue), and a Sync token opens nothing else (sync-store.js; the device is the token's, never the URL's)
//   CORS: only for the Tauri app origins, only on these requests; never with credentials
//
// Byx Desktop's engine (BYX_PROFILE=desktop) gets the same interface from a second identity source, injected as createGate({ local }) (local-auth.js):
//   /api/browser-agent/: the same loopback-only rule as above
//   everything else: loopback + exact Host + the app's Origin + the per-launch secret (HTTP) or a one-time ticket (WebSocket) -> the route. Any refusal is the same bare 403.
//   There is no second factor (a null step-up), and /setup, /unlock, /2fa and /api/passkey/* answer 404. The gate does not load stepup.js or passkeys.js for it.
const crypto = require("crypto");
const { makeAuth } = require("./auth");
const { readBody, sendJson, replyError } = require("./http-kit");
const { applyCors } = require("./security-headers");
const { hostname } = require("../src/platform/index.ts");
const { LOOPBACK } = require("../src/lib/net.ts");      // the one list of loopback socket addresses (auth.js reads the same one)
const { WS_READ_ONLY_TYPES } = require("../src/protocol.ts");
// The name the setup and Security pages show and the authenticator entry is labelled with: os.hostname() (on Windows that is COMPUTERNAME).
const machineName = () => (hostname() || "server").toLowerCase();

// What may be fetched before the second factor is passed: the unlock page, the passkey sign-in steps and what a phone needs to show/install the icon.
const OPEN_BEFORE_UNLOCK = /^\/(unlock|passkey\.js|api\/stepup|api\/passkey\/auth-options|api\/passkey\/auth|manifest\.json|icon-192\.png|icon-512\.png|apple-touch-icon\.png|icon\.svg|design\/(tokens|pages)\.css|design\/theme\.js|fonts\/(Inter-variable|JetBrainsMono|SpaceGrotesk-variable)\.woff2)$/;
const PAGE_CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d{1,5})?$/i;      // the Host a browser on this computer sends to the setup page (a DNS-rebinding page cannot make it say this)
const SETUP_ASSETS = /^\/(icon\.svg|icon-192\.png|design\/(tokens|pages)\.css|design\/theme\.js|fonts\/(Inter-variable|JetBrainsMono|SpaceGrotesk-variable)\.woff2)$/;
// WebSocket messages that only READ may go without the CSRF token; every other /ws message and a /term-ws keystroke needs it (SG-3).
// The list is the protocol's own. Marking one more type readOnly there opens it here too, so test/ws-protocol.test.js names the approved types one by one
// and sends every client type through both gates: it fails until the new type is approved there as well.
const WS_READ_ONLY = new Set(WS_READ_ONLY_TYPES);
// A paired device (a Server only). The app origins are the same three as local-auth.js TAURI_ORIGINS (a Server does not load that file; test/devices-http.test.js checks they agree).
const DEVICE_ORIGINS = new Set(["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost"]);
const DEVICE_LOGIN_ONLY = new Set(["/api/hello", "/api/devices/pair/start", "/api/devices/pair/status"]);
const DEVICE_PATH = /^\/api\/devices\//;
// Sync (spec 8; sync-store.js): a Sync token (scope "sync") opens these routes and nothing else, and no other token or cookie opens them.
const SYNC_PATH = /^\/api\/v2\/sync(\/|$)/;
// What an access token never opens: the second-factor pages, the Security page (and with it pairing, revoke, lock and panic). Those need the Server's own console and a fresh code.
// The console's own view of synced records (v2/synced.js: delete, Continue here) is console-only too: one device never reads or deletes what another sent.
const DEVICE_NEVER = /^\/(setup|unlock|2fa)$|^\/api\/passkey\/|^\/api\/v2\/security(\/|$)|^\/api\/v2\/synced(\/|$)/;
const DEVICE_STATUS = { read_only: 403, token_expired: 401, broken: 503, device_removed: 401, reconfirm_required: 403, wrong_machine: 403, console_only: 403, locked: 401, plain_http: 403, wrong_scope: 403 };
const DEVICE_WORDS = { read_only: "this device is Read only on this Server: it can watch its chats, not change them (the owner chose this when approving it)", token_expired: "the access token is not valid or has expired: fetch a new one", broken: "the device list file on the Server is unreadable", device_removed: "This Server removed this device", reconfirm_required: "30 days have passed: give a fresh code from this Server's authenticator", wrong_machine: "this device was paired from another tailnet machine", console_only: "this needs the Server's own console", locked: "this Server is locked: its second factor is not set up or is unusable", plain_http: "use this Server's https address", wrong_scope: "this access token cannot do that (Sync needs a Sync token, and a Sync token does nothing else)" };
const DEVICE_CORS_HEADERS = "Authorization, X-Byx, X-Csrf-Token, Content-Type, Byx-Sync";      // Byx-Sync, PUT and DELETE: the Sync routes (meta, pictures, Delete synced copy)
const DEVICE_CORS_METHODS = "GET, POST, PUT, DELETE";
// The token of an Authorization: Bearer header: null when there is none, "" when it is malformed (then refused like a bad token).
const bearerOf = (req) => { const a = req.headers.authorization; if (a === undefined) return null; const m = /^Bearer ([\x21-\x7e]{1,400})$/.exec(String(a)); return m ? m[1] : ""; };
const isHttps = (req) => String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
// The one loopback rule. tailscale serve also connects from 127.0.0.1, but it always adds identity headers, so any of these headers (even an empty one) means "not the host's own call".
const isLoopback = (req) => LOOPBACK.has(req.socket && req.socket.remoteAddress) && ["x-forwarded-for", "tailscale-user-login", "tailscale-ip"].every((h) => req.headers[h] === undefined);

// Audit events written before the server is listening are kept (up to `cap`) and handed over in order when the sink is attached, never dropped.
function createAuditBuffer(cap = 500) {
  let sink = null; const queue = [];
  const call = (fn, e) => { try { fn(e); } catch { /* the audit tap must never break a request */ } };
  return {
    emit(e) { if (sink) return call(sink, e); queue.push(e); if (queue.length > cap) queue.shift(); },
    attach(fn) { sink = fn; for (const e of queue.splice(0)) call(fn, e); },
    pending: () => queue.length,
  };
}

function createGate(o) {
  if (o.local) return createLocalGate(o);
  // Loaded only for a Server: the desktop profile has no second factor and none of these pages.
  const { createStepUp, cookieNameFor } = require("./stepup");
  const { createPasskeys } = require("./passkeys");
  const { renderUnlock } = require("./unlock-page");
  const { renderTwofa, renderSetup } = require("./twofa-page");
  const { logins, devices = [], paired = null, whois, totpFile, passkeysFile, stepHours = 24, httpsOrigin = "", pkHosts = [], log = () => {}, now = Date.now, dataDir = "" } = o;
  const HTTPS_ORIGIN = /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(httpsOrigin || "") ? httpsOrigin : "";   // e.g. https://lab-server1.example.ts.net:8443
  const PK_HOSTS = pkHosts.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  const audit = createAuditBuffer();

  // Tailscale serve sets Tailscale-User-Login after authenticating the tailnet peer.
  // SG-1: the identity is only accepted after `tailscale whois` agrees with the header (auth.js). authorized.identity(req) is the verified { login, device, ip }.
  const authorized = makeAuth({ logins, devices, extraDevices: () => (paired ? paired.tailnetNames() : []), whois, log, now });
  const deviceOf = new WeakMap();                                  // req -> { id, exp, csrf? }: a request or socket a paired device's token or ticket let in (exp: when that access token expires)
  // Who to name in the audit log: the verified login, else what the caller claimed (it is untrusted text, the audit log cuts it to one short line) or its address.
  const ident = (req) => { const i = authorized.identity(req); return i ? i.login : String(req.headers["tailscale-user-login"] || "").trim() || (req.socket && req.socket.remoteAddress) || "unknown"; };
  // SG-4: lockout counters are keyed on the VERIFIED login + device; the unlock cookie is tied to login + device + ip. The host's own loopback setup page has the fixed key "local-setup" and gets no cookie.
  const identOf = (req) => { const i = authorized.identity(req); if (i) return { key: i.login + "|" + i.device, bind: i.login + "|" + i.device + "|" + i.ip }; return isLoopback(req) ? { key: "local-setup", bind: null } : null; };
  // Second factor (TOTP and/or passkeys) on top of the Tailscale identity. Off until ~/.byx-totp exists or a passkey is registered; see stepup.js and totp-setup.js.
  const passkeys = createPasskeys({ file: passkeysFile, log, onEvent: (e) => { if (e.type === "passkey_registered" || e.type === "passkey_removed") step.refresh(); audit.emit(e); } });
  const step = createStepUp({ file: totpFile, ttlMs: stepHours * 3600 * 1000, log, onEvent: audit.emit, passkeys, now, identOf, pkCtx: (req) => pkCtx(req), cookieName: dataDir ? cookieNameFor(dataDir) : undefined });      // pkCtx: a passkey as a fresh confirmation (approving a link)
  // SG-2: first-run setup. While no second factor exists, the console is closed to everyone and the ONLY door is /setup on loopback with this one-time token (printed to the server console at start, kept only in memory).
  const setupToken = o.setupToken || crypto.randomBytes(24).toString("base64url");
  let setupSpent = false; const setupFails = { n: 0, until: 0 };
  let setupDoneAt = 0; const SETUP_DONE_GRACE_MS = 2 * 60 * 1000;   // how long after setup finishes the host-only setup assets (css, theme, icon) are still served to loopback
  const setup = { needed: () => !setupSpent && !step.broken() && !step.enabled(), token: () => (setup.needed() ? setupToken : null), url: (port) => "http://127.0.0.1:" + port + "/setup?token=" + setupToken };

  // Guard for every state-changing endpoint. Your browser reaches this through the tailnet with your identity attached, so a hostile web page could try to POST here.
  // Require same-origin AND a custom header (a cross-site page cannot send it without a CORS preflight).
  // SG-3: on top of that, an unlocked session AND its per-session CSRF token (X-Csrf-Token, from GET /api/stepup or the socket's first message). `opts.preSession` is for the few calls that happen BEFORE
  // there is a session (passkey sign-in), which cannot carry one; everything else, including every v2 POST, needs the token.
  function writeAllowed(req, typeRe = /^application\/json/i, opts = {}) {
    if (deviceOf.has(req)) return devicePostOk(req, typeRe);      // a paired device's token: cross-origin by design, and a page elsewhere cannot send the header (the token does the CSRF token's job)
    const h = req.headers, sfs = h["sec-fetch-site"]; if (sfs !== undefined && sfs !== "same-origin") return false;   // the browser itself says it is not one of our pages
    // An Origin header that is present must name this host. An empty one ("") is a refusal, not "absent"; and with no Host to compare against there is nothing to match.
    if (h.origin !== undefined) { if (!h.host) return false; try { if (new URL(h.origin).host !== h.host) return false; } catch { return false; } }
    if (!(h["x-byx"] === "1" && typeRe.test(String(h["content-type"] || "")))) return false;
    if (opts.preSession) return true;
    if (step.csrfOk(req, String(h["x-csrf-token"] || ""))) return true;
    blocked(req, "csrf"); return false;
  }
  // Is this form POST from one of our own pages? Browsers differ in what they send, so decide from two signals:
  //  - Sec-Fetch-Site (set by the browser, not by page script): anything but "same-origin" is refused (cross-site AND same-site, which would include other *.ts.net machines).
  //  - Origin: a matching host is accepted. "null" is what a browser sends for a same-origin form post when the page has `Referrer-Policy: no-referrer`;
  //    it is only accepted when Sec-Fetch-Site vouches for same-origin. No Origin at all (not a browser) is left to the other gates.
  function formSameOrigin(req) {
    const sfs = req.headers["sec-fetch-site"]; if (sfs !== undefined && sfs !== "same-origin") return false;
    const og = req.headers.origin; if (og === undefined) return true;
    if (og === "null") return sfs === "same-origin";
    try { return !!req.headers.host && new URL(og).host === req.headers.host; } catch { return false; }
  }
  // A ws upgrade cannot carry the X-Byx header, so it needs a real same-origin Origin instead (no Origin, "" or "null" is refused).
  const originOk = (req) => { const og = req.headers.origin; if (!og || !req.headers.host) return false; try { return new URL(og).host === req.headers.host; } catch { return false; } };

  // verified: the login is the one Tailscale vouched for (not text the caller chose), so the audit log keeps its refusals on a line of their own (v2/security.js).
  const blocked = (req, why) => audit.emit({ type: "blocked", who: ident(req), why, verified: !!authorized.identity(req) });
  const deny = (req, why, audited = true) => { if (audited) blocked(req, why); return { type: "deny", status: 403 }; };

  // A request line that is not a URL at all (e.g. "//") is a 400 for a caller who passed the identity gate, and a plain refusal for everyone else.
  const parse = (req) => { try { return new URL(req.url, "http://x"); } catch { return null; } };

  // A device's POST: X-Byx and JSON (so a browser has to ask first, and only the app's origins get an answer), and no Origin but the app's (or this host's own).
  function devicePostOk(req, typeRe = /^application\/json/i) {
    const h = req.headers;
    if (h.origin !== undefined && !DEVICE_ORIGINS.has(h.origin) && !sameHost(req)) return false;
    return h["x-byx"] === "1" && typeRe.test(String(h["content-type"] || ""));
  }
  const sameHost = (req) => { try { return !!req.headers.host && new URL(req.headers.origin).host === req.headers.host; } catch { return false; } };
  const deviceRefused = (req, code, cors) => { audit.emit({ type: "device", action: "refused", why: code, who: ident(req), res: "blocked" }); return { type: "device_refused", status: DEVICE_STATUS[code] || 401, code, cors }; };
  const sockRefused = (req, code) => { audit.emit({ type: "device", action: "refused", why: code, who: ident(req), res: "blocked" }); return { type: "deny", status: 403 }; };      // a device socket: the same bare 403 as any refused upgrade
  // What closes the console to browsers closes it to devices too: no second factor yet, or one that is unusable (SG-2) -> "locked"; plain http when the Server has an https address -> "plain_http".
  const closed = (req) => (setup.needed() || step.broken() || passkeys.broken() ? "locked" : HTTPS_ORIGIN && !isHttps(req) ? "plain_http" : null);
  // A paired device's requests (see the top of this file). null: not one of them, the usual checks follow.
  function checkDevice(req, url) {
    const p = url.pathname, h = req.headers, origin = h.origin;
    const app = typeof origin === "string" && DEVICE_ORIGINS.has(origin), cors = app ? origin : undefined;
    const loginOnly = DEVICE_LOGIN_ONLY.has(p), route = DEVICE_PATH.test(p), sync = SYNC_PATH.test(p), ours = loginOnly || route || sync;
    const who = () => (loginOnly ? authorized.loginIdentity(req) : authorized.deviceIdentity(req));
    // The app's CORS preflight: a browser puts no header of its own on it, so it gets the identity check, and the answer only says which headers may follow.
    if (req.method === "OPTIONS" && h["access-control-request-method"] !== undefined && app) {
      if (!who()) return deny(req, "identity");
      // a Chromium webview (WebView2) may ask whether the app's page may reach a tailnet address (Private Network Access): the app origin, already checked, is told yes
      const privateNetwork = String(h["access-control-request-private-network"] || "").toLowerCase() === "true";
      return { type: "preflight", status: 204, cors, privateNetwork };
    }
    const tok = bearerOf(req);
    if (!ours && tok === null) return null;
    if (origin !== undefined && !app && !sameHost(req)) return deny(req, "origin");      // a device route asked by a page somewhere else
    const id = who();
    if (!id) {
      // A device this Server removed, asking from the machine pairing had added to BYX_DEVICES (its name left with it): told "device_removed", not just refused, so the
      // Desktop can say "This Server removed this device" and offer Link again. Only for the allowed login (whois), and only about a device that is gone: a token this
      // Server made for it (its MAC checked), or the device id its shell's challenge or token request names (devices.js answers that; nothing else gets through).
      // A locked Server, plain http, or an unreadable device file is said first (closed, below; "broken" from devices.js), so none of them ever makes a shell delete its key.
      const lid = loginOnly ? null : authorized.loginIdentity(req);
      const v = lid && tok !== null ? paired.verifyToken(tok, lid) : null;
      const ask = lid && tok === null && req.method === "POST" && (p === "/api/devices/challenge" || p === "/api/devices/token");
      if ((v && (v.code === "device_removed" || v.code === "broken")) || ask) {
        const why = closed(req); if (why) return deviceRefused(req, why, cors);
        if (v) return deviceRefused(req, v.code, cors);
        return { type: "allow", route: "device", via: "device", url, cors, removedOnly: true };
      }
      return deny(req, "identity");
    }
    if (p !== "/api/hello") { const why = closed(req); if (why) return deviceRefused(req, why, cors); }
    if (tok === null && sync) return deviceRefused(req, "wrong_scope", cors);      // Sync is a device's only: a browser's cookie never opens it
    if (tok === null) return { type: "allow", route: route ? "device" : "app", via: "device", url, cors };      // pairing, the challenge, the token: the device API (devices.js) checks the rest; /api/hello: the app's
    const v = paired.verifyToken(tok, authorized.deviceIdentity(req));
    if (!v.ok) return deviceRefused(req, v.code, cors);
    if (DEVICE_NEVER.test(p)) return deviceRefused(req, "console_only", cors);
    if (sync !== (v.scope === "sync")) return deviceRefused(req, "wrong_scope", cors);      // a Sync token only appends to its own device's records; the app's token never does
    deviceOf.set(req, { id: v.device.id, exp: v.expiresAt, name: v.device.name, scope: v.device.scope === "read" ? "read" : "full" });
    // A device's scope (devices.js SCOPES), on every request that could change something: Read only is refused, Full control goes on and is written to the audit log with the
    // device's name. Reads (GET, HEAD), Sync (its own token and checks) and the device API itself (tickets) are not "changes" here.
    if (!sync && !route && !/^(GET|HEAD|OPTIONS)$/i.test(req.method || "GET")) {
      if (v.device.scope === "read") { audit.emit({ type: "device", action: "refused", why: "read_only", name: v.device.name, who: ident(req), res: "blocked" }); return { type: "device_refused", status: DEVICE_STATUS.read_only, code: "read_only", cors }; }
      audit.emit({ type: "device", action: "op", name: v.device.name, scope: "full", what: String(req.method).toUpperCase() + " " + p, who: ident(req), res: "ok" });
    }
    if (sync) return { type: "allow", route: "sync", via: "device", url, cors, device: v.device.id };
    if (p === "/api/stepup") return { type: "allow", route: "stepup", via: "device", url, cors };
    return { type: "allow", route: route ? "device" : "app", via: "device", url, cors, device: v.device.id };
  }

  function checkHttp(req) {
    const url = parse(req);
    if (req.url.startsWith("/api/browser-agent/")) {         // the live browser's MCP server on this machine: loopback only, and v2/livebrowser.js checks its own per-chat key
      if (req.method !== "POST" || !isLoopback(req)) return deny(req, "token", req.method === "POST");
      return { type: "allow", route: "browser-agent", via: "key", url };
    }
    if (url && url.pathname === "/setup") {                     // first-run setup of the second factor: the host's own browser only (loopback, no tailscale headers, a loopback Host), and the one-time token is checked by the page
      if (!isLoopback(req) || !LOOPBACK_HOST.test(String(req.headers.host || ""))) return deny(req, "setup");
      return { type: "allow", route: "setup", via: "loopback", url };
    }
    if (url && req.method === "GET" && SETUP_ASSETS.test(url.pathname) && (setup.needed() || now() - setupDoneAt < SETUP_DONE_GRACE_MS) && isLoopback(req) && LOOPBACK_HOST.test(String(req.headers.host || ""))) return { type: "allow", route: "app", via: "loopback", url };   // what the setup page itself shows (and for two minutes after it finishes, so the "done" page is styled)
    if (paired && url) { const d = checkDevice(req, url); if (d) return d; }      // a paired Byx Desktop: its own routes and its access token (Tailscale identity still first)
    if (!authorized(req)) return deny(req, "identity");
    if (!url) return { type: "deny", status: 400 };
    const p = url.pathname;
    // A plain-http visit that came in through `tailscale serve --http=80` goes to the https address instead of being served a second time (tailscale serve cannot redirect by itself).
    // Only when BYX_HTTPS_ORIGIN is set, only for requests that carry the Tailscale identity (the host's own loopback calls do not), and the target is that fixed origin + the path.
    if (HTTPS_ORIGIN && req.headers["tailscale-user-login"] && !isHttps(req) && req.url.startsWith("/")) return { type: "redirect", status: 308, location: HTTPS_ORIGIN + req.url };
    if (p === "/unlock") return { type: "allow", route: "unlock", via: "tailnet", url };
    if (p === "/api/stepup") return { type: "allow", route: "stepup", via: "tailnet", url };
    if (!step.valid(req) && !OPEN_BEFORE_UNLOCK.test(p)) {   // second factor not passed yet, or none set up yet (SG-2: that is a closed door, not an open one)
      if (req.method === "GET" && /text\/html/.test(String(req.headers.accept || ""))) return { type: "unlock", status: 303, location: "/unlock" };
      return { type: "locked", status: 401, setup: setup.needed() };
    }
    const route = p === "/2fa" ? "2fa" : p.startsWith("/api/passkey/") ? "passkey" : "app";
    return { type: "allow", route, via: "tailnet", url };
  }

  // The same questions, in the same order, for a WebSocket upgrade. /ws and /term-ws need identity, the second factor and a same-origin Origin.
  // (There used to be a /bridge socket for an old agent started in a terminal; earlier chats are gone, so it is refused like any other unknown path.)
  // A refused identity writes the same "blocked" audit event as a refused HTTP request.
  function checkUpgrade(req) {
    const url = parse(req); if (!url) return deny(req, "path", false);
    const p = url.pathname;
    // A paired device's socket: the ticket is spent first (whatever else is wrong), then the device identity, the same locked and https checks as its HTTP requests,
    // the app's Origin and a device that is still paired from this machine, with an access token that has not run out.
    if (paired && url.searchParams.has("ticket")) {
      const r = paired.redeemTicket(url.searchParams.get("ticket")), dev = r && r.device;
      const id = authorized.deviceIdentity(req); if (!id) return deny(req, "identity");
      if (setup.needed() || step.broken() || passkeys.broken()) return sockRefused(req, "locked");
      if (HTTPS_ORIGIN && !isHttps(req)) return sockRefused(req, "plain_http");
      if (!DEVICE_ORIGINS.has(String(req.headers.origin || ""))) return deny(req, "origin");
      if (!dev || dev.login !== id.login || dev.tailnetDevice !== id.device || paired.needsReconfirm(dev) || !(r.tokenExp > now())) return sockRefused(req, "ticket");
      if (p !== "/ws" && p !== "/term-ws") return deny(req, "path");
      deviceOf.set(req, { id: dev.id, exp: r.tokenExp, csrf: crypto.randomBytes(24).toString("base64url"), name: dev.name, scope: dev.scope === "read" ? "read" : "full", typedAt: 0 });
      return { type: "allow", route: p === "/ws" ? "ws" : "term-ws", via: "device", url, device: dev.id };
    }
    if (!authorized(req)) return deny(req, "identity");
    if (!step.valid(req)) return deny(req, "stepup");
    if (!originOk(req)) return deny(req, "origin");              // a signed-in, unlocked browser whose Origin is not ours (a hostile page): audited like the rest
    if (p !== "/ws" && p !== "/term-ws") return deny(req, "path");
    return { type: "allow", route: p === "/ws" ? "ws" : "term-ws", via: "tailnet", url };
  }

  function reply(res, d) {
    if (d.type === "deny") { res.statusCode = d.status; return res.end(d.status === 400 ? "bad request" : "forbidden"); }
    if (d.type === "preflight") { applyCors(res, d.cors, { preflight: true, headers: DEVICE_CORS_HEADERS, methods: DEVICE_CORS_METHODS, privateNetwork: !!d.privateNetwork }); res.statusCode = d.status; return res.end(); }
    if (d.type === "device_refused") { if (d.cors) applyCors(res, d.cors); return sendJson(res, d.status, { ok: false, device: true, code: d.code, error: DEVICE_WORDS[d.code] || "refused" }); }
    if (d.type === "redirect" || d.type === "unlock") { res.statusCode = d.status; res.setHeader("Location", d.location); res.setHeader("Cache-Control", "no-store"); return res.end(); }
    if (d.type === "locked") return sendJson(res, d.status, { ok: false, locked: true, ...(d.setup ? { setup: true } : {}), error: d.setup ? "Byx has no second factor yet: finish the first-run setup on the computer that runs it" : "locked: open Byx and enter your code" });
    throw new Error("gate.reply: nothing to say for a decision of type " + d.type);
  }
  // For a ws upgrade: the raw refusal on the socket.
  function refuseSocket(socket) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); }

  // ---- the pages the gate owns
  // A passkey is tied to the site's hostname. Only tailnet https names (*.ts.net) or hosts you list in BYX_HOSTS are accepted, so a spoofed Host header can't pick the RP ID.
  function pkCtx(req) {
    const host = String(req.headers.host || "").toLowerCase(), name = host.replace(/:\d+$/, "");
    if (!/^[a-z0-9.-]+$/.test(name) || !(PK_HOSTS.includes(name) || /\.ts\.net$/.test(name))) return null;
    return { rpId: name, origins: ["https://" + host] };
  }
  const pageHeaders = (res, code, csp = PAGE_CSP) => { res.statusCode = code; res.setHeader("Content-Type", "text/html; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Referrer-Policy", "same-origin"); res.setHeader("Content-Security-Policy", csp); };
  const waitMsg = (lk) => "Too many failed attempts. Try again in " + Math.max(1, Math.ceil(lk / 60000)) + " min.";

  // Adding a sign-in method takes a fresh factor, so an unlocked browser alone cannot give itself a way back in. A new authenticator QR takes a fresh code (SG-5), or with
  // passkeys and no authenticator a fresh, user-verified passkey. Another passkey takes either one (reg-options below).
  const needsPasskey = () => !step.needsFreshCode() && passkeys.enabled();

  // JSON endpoints behind /api/passkey/*. Same CSRF guard as every other state-changing endpoint.
  function handlePasskeyApi(req, res, pathname) {
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "POST only" });
    if (!writeAllowed(req, undefined, { preSession: pathname === "/api/passkey/auth-options" || pathname === "/api/passkey/auth" })) return sendJson(res, 403, { ok: false, error: "forbidden" });   // signing in with a passkey happens before there is a session to carry a CSRF token
    const ctx = pkCtx(req); if (!ctx) return sendJson(res, 400, { ok: false, error: "Passkeys only work on the secure https address of this server (the one ending in .ts.net)." });
    readBody(req, { limit: 20000 }).then((m) => {
      const who = step.ident(req), secure = isHttps(req), lk = step.lockedFor(req), lkPk = step.lockedFor(req, { passkey: true });      // signing in with a passkey is not shut by the global code lockout (stepup.js)
      try {
        if (pathname === "/api/passkey/auth-options") { if (lkPk > 0) return sendJson(res, 429, { ok: false, error: waitMsg(lkPk) }); return sendJson(res, 200, { ok: true, ...passkeys.authOptions(who, ctx) }); }
        if (pathname === "/api/passkey/auth") {
          if (lkPk > 0) return sendJson(res, 429, { ok: false, error: waitMsg(lkPk) });
          let r; try { r = passkeys.authenticate(who, m, ctx); } catch (e) { step.noteFailure(req, { passkey: true }); log("passkey: sign-in refused for " + who + ": " + e.message); return sendJson(res, 401, { ok: false, error: "Passkey not accepted: " + String(e.message).slice(0, 120) }); }
          step.noteSuccess(req, "passkey", r.name); res.setHeader("Set-Cookie", step.issue(req, secure)); return sendJson(res, 200, { ok: true });
        }
        // Adding or removing a passkey changes who can sign in, so it is refused while this caller is locked out after failed attempts.
        if (pathname === "/api/passkey/enrol-options") {
          const o = step.confirmPasskeyOptions(req, "enrol");
          if (!o.ok) return sendJson(res, o.reason === "locked" ? 429 : 409, { ok: false, error: o.reason === "locked" ? waitMsg(o.retryMs) : "No passkey can be asked for here." });
          return sendJson(res, 200, { ok: true, ...o.options });
        }
        // Adding OR removing a passkey changes who can sign in, so both take the same fresh check (a code from the authenticator, or a passkey you already have).
        // Removing was open to any unlocked browser: one left with someone could take the owner's passkeys away (threat model T2).
        // Sending neither is the page finding out what to ask for, not a failed attempt.
        const fresh = () => {
          if (lk > 0) { sendJson(res, 429, { ok: false, error: waitMsg(lk) }); return false; }
          const totp = step.needsFreshCode(), has = passkeys.enabled();
          if (!totp && !has) return true;
          const code = totp ? String(m.code || "") : "";
          if (!code && !(has && m.passkey)) { sendJson(res, 403, { ok: false, needsPasskey: has, error: !totp ? "Confirm with one of your passkeys first." : has ? "Enter a fresh code from your authenticator app, or confirm with one of your passkeys." : "Enter a fresh code from your authenticator app first." }); return false; }
          const c = code ? step.confirm(req, code) : step.confirmPasskey(req, m.passkey, "enrol");
          if (!c.ok) { blocked(req, "fresh"); sendJson(res, c.reason === "locked" ? 429 : 403, { ok: false, error: c.reason === "locked" ? waitMsg(c.retryMs) : !code ? "That passkey was not accepted. Try again." : c.reason === "replay" ? "That code was already used. Wait for the next one and try again." : "That code is not right." }); return false; }
          return true;
        };
        if (pathname === "/api/passkey/reg-options") {
          // Only registrationOptions mints the challenge register() takes, so asking here covers both.
          if (!fresh()) return;
          return sendJson(res, 200, { ok: true, ...passkeys.registrationOptions(who, ctx) });
        }
        if (pathname === "/api/passkey/register") { if (lk > 0) return sendJson(res, 429, { ok: false, error: waitMsg(lk) }); const r = passkeys.register(who, m, ctx); res.setHeader("Set-Cookie", step.issue(req, secure)); return sendJson(res, 200, { ok: true, name: r.name }); }
        if (pathname === "/api/passkey/remove") { if (!fresh()) return; passkeys.remove(String(m.id || ""), who); const c = step.issue(req, secure); if (c) res.setHeader("Set-Cookie", c); return sendJson(res, 200, { ok: true }); }
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e.message || e).slice(0, 160) }); }
      return sendJson(res, 404, { ok: false, error: "unknown" });
    }, (e) => replyError(res, e));
  }

  function handleUnlock(req, res) {
    const page = (code, extra) => { pageHeaders(res, code); const mt = step.methods(); return res.end(renderUnlock({ pending: false, broken: step.broken() || passkeys.broken(), passkey: mt.passkey, totp: mt.totp, setup: !step.enabled() && !step.broken(), ...extra })); };
    if (req.method === "GET") return page(200, {});
    if (req.method !== "POST") { res.statusCode = 405; return res.end(); }
    if (!formSameOrigin(req)) return page(403, { message: "Blocked: request did not come from this page. Reload the page and try again." });
    readBody(req, { limit: 500, as: "form" }).then((form) => {
      const r = step.attempt(req, form.get("code") || "");
      if (r.ok) { res.setHeader("Set-Cookie", step.issue(req, isHttps(req))); res.setHeader("Cache-Control", "no-store"); res.statusCode = 303; res.setHeader("Location", "/"); return res.end(); }
      if (r.reason === "locked") return page(429, { message: "Too many wrong codes. Try again in " + Math.max(1, Math.ceil(r.retryMs / 60000)) + " min." });
      if (r.reason === "replay") return page(401, { message: "That code was already used. Wait for the next one." });
      if (r.reason === "off" || r.reason === "broken" || r.reason === "setup_required") return page(409, {});
      return page(401, { message: "That code is not right." });
    }, (e) => replyError(res, e));
  }

  // Security page: shows a QR for the authenticator app, creates / replaces / cancels the pending secret. Behind the same gates as everything
  // else, so once two-step sign-in is on you must be unlocked to see or change it. Nothing it does takes effect until a code from the new secret is entered.
  function handle2fa(req, res, msg = "") {
    const page = (code, message = "") => { const seed = step.pendingSeed(), state = step.enabled() ? "on" : seed ? "pending" : "off";
      pageHeaders(res, code);
      return res.end(renderTwofa({ state, seed, name: machineName(), message: message || msg, passkeys: passkeys.list(), totpOn: step.methods().totp })); };
    if (req.method === "GET") return page(200);
    if (req.method !== "POST") { res.statusCode = 405; return res.end(); }
    if (!formSameOrigin(req)) return page(403, "Blocked: request did not come from this page. Reload the page and try again.");
    readBody(req, { limit: 20000, as: "form" }).then((form) => {      // room for a passkey assertion
      const action = form.get("action");
      try {
        if (action === "create" || action === "reset") {
          // SG-5: a new authenticator QR changes who can sign in, so it needs a fresh code from the CURRENT authenticator, or with passkeys only a fresh passkey.
          if (step.needsFreshCode()) {
            const c = step.confirm(req, form.get("code") || "");
            if (!c.ok) { blocked(req, "fresh"); return page(c.reason === "locked" ? 429 : 403, c.reason === "locked" ? waitMsg(c.retryMs) : c.reason === "replay" ? "That code was already used. Wait for the next one and try again." : "Enter a fresh code from your current authenticator to make a new QR."); }
          } else if (needsPasskey()) {
            let a = null; try { a = JSON.parse(form.get("passkey") || ""); } catch { /* none sent */ }
            const c = a ? step.confirmPasskey(req, a, "enrol") : { ok: false };
            if (!c.ok) { blocked(req, "fresh"); return page(c.reason === "locked" ? 429 : 403, c.reason === "locked" ? waitMsg(c.retryMs) : "Confirm with one of your passkeys to make a new QR."); }
          }
          step.createPending(); log("step-up: new pending secret created from the Security page"); audit.emit({ type: "pending_secret", action, ident: step.ident(req) }); return page(200, action === "reset" ? "New QR made. Your current authenticator keeps working until you confirm the new one." : ""); }
        if (action === "cancel") { step.cancelPending(); audit.emit({ type: "pending_secret", action, ident: step.ident(req) }); return page(200, "Cancelled. Nothing changed."); }
      } catch (e) { return page(500, "Could not save the secret safely, so nothing was changed: " + String(e.message || e).slice(0, 160)); }
      return page(400, "Unknown action.");
    }, (e) => replyError(res, e));
  }

  // First-run setup of the second factor (SG-2). Reached only by checkHttp's loopback rule; this page adds the one-time token. GET shows the QR and key (and makes the pending secret),
  // POST checks the first code and switches the second factor on. A wrong token or code is counted; five wrong tokens close the page for five minutes. The token is never written to the audit log.
  const sameToken = (a, b) => { const h = (s) => crypto.createHash("sha256").update(String(s)).digest(); return crypto.timingSafeEqual(h(a), h(b)); };
  // Where the setup page sends the host once the factor is on: the configured https address, else the first *.ts.net host Byx knows on the port the wizard publishes (8443). Empty = no redirect.
  const tsHost = () => PK_HOSTS.find((h) => /^[a-z0-9.-]+\.ts\.net$/.test(h));
  const doneUrl = () => (HTTPS_ORIGIN ? HTTPS_ORIGIN + "/" : tsHost() ? "https://" + tsHost() + ":8443/" : "");
  function handleSetup(req, res, url) {
    const name = machineName();
    const page = (code, extra = {}) => { pageHeaders(res, code); res.setHeader("Referrer-Policy", "no-referrer"); return res.end(renderSetup({ name, ...extra })); };
    if (req.method !== "GET" && req.method !== "POST") { res.statusCode = 405; return res.end(); }
    if (!setup.needed()) return page(404, { state: "closed", message: setupSpent ? "Setup is finished. To start it again, remove the secret with node server/totp-setup.js disable and restart Byx." : "A second factor already exists, so there is nothing to set up here." });
    const t = now(); if (setupFails.until > t) return page(429, { state: "closed", message: "Too many wrong tries. Try again in " + Math.max(1, Math.ceil((setupFails.until - t) / 60000)) + " min." });
    const finish = (form) => {
      const token = form ? form.get("token") || "" : url.searchParams.get("token") || "";
      if (!token || !sameToken(token, setupToken)) {
        setupFails.n += 1; if (setupFails.n >= 5) { setupFails.n = 0; setupFails.until = t + 5 * 60 * 1000; }
        blocked(req, "setup"); return page(403, { state: "closed", message: "The setup address is wrong. Use the exact address printed in the Byx server console." });
      }
      setupFails.n = 0;
      let seed = step.pendingSeed();
      if (!seed) { try { seed = step.createPending(); audit.emit({ type: "pending_secret", action: "create", ident: "local-setup" }); } catch (e) { return page(500, { state: "closed", message: "Could not save the secret safely, so nothing was changed: " + String(e.message || e).slice(0, 160) }); } }
      if (!form) return page(200, { state: "pending", seed, token });
      const r = step.attempt(req, form.get("code") || "", { setup: true });
      if (r.ok) { setupSpent = true; setupDoneAt = now(); return page(200, { state: "done", next: doneUrl() }); }
      if (r.reason === "locked") return page(429, { state: "pending", seed, token, message: waitMsg(r.retryMs) });
      if (r.reason === "replay") return page(401, { state: "pending", seed, token, message: "That code was already used. Wait for the next one." });
      if (r.reason === "bad") return page(401, { state: "pending", seed, token, message: "That code is not right." });
      return page(409, { state: "closed", message: "Setup could not finish (" + r.reason + ")." });
    };
    if (req.method === "GET") return finish(null);
    if (!formSameOrigin(req)) return page(403, { state: "closed", message: "Blocked: request did not come from this page. Reload the page and try again." });
    readBody(req, { limit: 600, as: "form" }).then(finish, (e) => replyError(res, e));
  }

  // The per-session CSRF token for the page that is unlocked right now (null otherwise). Also what the sockets say in their first message.
  const csrfToken = (req) => { const dv = deviceOf.get(req); if (dv) return dv.csrf || null; return step.csrfToken(req); };
  // SG-3 for WebSocket messages: does this message need the token, and does it carry the right one? The token is re-checked against the connection's cookie on EVERY message,
  // so a session that expired or was cut off by the panic switch cannot keep typing into a terminal over a socket that is still open.
  function wsNeedsCsrf(kind, m) {
    if (!m || typeof m.type !== "string") return false;
    if (kind === "term-ws") return m.type === "in";
    return m.type.startsWith("v2_") && !WS_READ_ONLY.has(m.type);
  }
  function wsAllowed(req, m, kind) {
    const dv = deviceOf.get(req);
    if (dv) { const d = paired.has(dv.id) ? paired.get(dv.id) : null; if (!d || d.reconfirmBy <= now() || !(dv.exp > now())) return false; }      // revoked while the socket was open (server.js closes it too), its 30 days ran out, or its access token expired: nothing more goes through it
    if (!wsNeedsCsrf(kind, m)) return true;
    if (dv) { const t = typeof m.csrf === "string" ? m.csrf : ""; if (dv.csrf && t.length === dv.csrf.length && crypto.timingSafeEqual(Buffer.from(t), Buffer.from(dv.csrf))) return true; blocked(req, "csrf"); return false; }
    if (step.csrfOk(req, typeof m.csrf === "string" ? m.csrf : "")) return true;
    blocked(req, "csrf"); return false;
  }

  // A paired device's socket message that would change something (a /ws v2_ message outside WS_READ_ONLY; on /term-ws a keystroke or a resize), after wsAllowed let it through:
  // Read only -> { code: "read_only", error } (the caller refuses it; audited, the audit log keeps one line a minute per device); Full control -> null, and it is audited with
  // the device's name: every /ws change, and the Terminal tab's typing once a minute per socket (one line per keystroke would bury the log). Not a device: null.
  // The scope is looked up live, so a socket opened before a change of scope follows it.
  function deviceWs(req, m, kind) {
    const dv = deviceOf.get(req); if (!dv || !m || typeof m.type !== "string") return null;
    const change = kind === "term-ws" ? m.type === "in" || m.type === "resize" : !WS_READ_ONLY.has(m.type);
    if (!change) return null;
    const d = paired && paired.has(dv.id) ? paired.get(dv.id) : null, scope = d && d.scope === "read" ? "read" : "full", name = (d && d.name) || dv.name || "a device";
    if (scope === "read") { audit.emit({ type: "device", action: "refused", why: "read_only", name, who: ident(req), res: "blocked" }); return { code: "read_only", error: DEVICE_WORDS.read_only }; }
    if (kind === "term-ws") {
      if (m.type !== "in" || now() - (dv.typedAt || 0) < 60000) return null;
      dv.typedAt = now();
      let term = ""; try { term = String(new URL(req.url, "http://x").searchParams.get("id") || "").slice(0, 12); } catch { /* no id: the socket is refused anyway */ }
      audit.emit({ type: "device", action: "op", name, scope, what: "typed in the Terminal of " + (term || "a chat"), who: ident(req), res: "ok" });
      return null;
    }
    audit.emit({ type: "device", action: "op", name, scope, what: m.type + (typeof m.id === "string" ? " " + m.id.slice(0, 12) : ""), who: ident(req), res: "ok" });
    return null;
  }
  /** A device request's scope ("full" | "read"), or "" for a caller that is not a paired device. */
  const deviceScope = (req) => { const dv = deviceOf.get(req); if (!dv) return ""; const d = paired && paired.has(dv.id) ? paired.get(dv.id) : null; return d && d.scope === "read" ? "read" : "full"; };

  // Serves what the gate owns, for a request checkHttp allowed. Returns true when it did (the caller stops), false when the route is the app's.
  function serve(req, res, d) {
    if (d.route === "unlock") { handleUnlock(req, res); return true; }
    if (d.route === "setup") { handleSetup(req, res, d.url); return true; }
    if (d.route === "stepup" && d.via === "device") { sendJson(res, 200, { ok: true, enabled: true, unlocked: true, device: true, access: deviceScope(req) || "full", setup: false, pending: false, methods: step.methods() }); return true; }      // access: the device's scope, so its app can say Read only before anything is refused      // a paired device: its token is its unlock; it needs no CSRF token over HTTP
    if (d.route === "stepup") { const unlocked = step.valid(req); sendJson(res, 200, { ok: true, enabled: step.enabled(), unlocked, setup: setup.needed(), pending: step.pending(), methods: step.methods(), ...(unlocked ? { csrf: csrfToken(req) } : {}) }); return true; }
    if (d.route === "2fa") { handle2fa(req, res); return true; }
    if (d.route === "passkey") { handlePasskeyApi(req, res, d.url.pathname); return true; }
    return false;
  }

  return { checkHttp, checkUpgrade, reply, refuseSocket, serve, writeAllowed, wsAllowed, deviceWs, deviceScope, csrfToken, formSameOrigin, isHttps, isLoopback, authorized, step, passkeys, audit, setup, devicePostOk, deviceOf: (req) => (deviceOf.get(req) || {}).id || null, deviceExpiry: (req) => (deviceOf.get(req) || {}).exp || 0 };
}

// ---- Byx Desktop's engine. The same interface as createGate's, over local-auth.js instead of Tailscale identity and a second factor.
// What the desktop UI is allowed to know about its engine before anything else: GET /api/stepup answers { enabled: false, unlocked: true, csrf, profile: "desktop", features }.
const LOCAL_GONE = /^\/(setup|unlock|2fa)$|^\/api\/passkey\//;     // the second-factor pages a Server has: not here at all
// The step-up the rest of server.js and the Security screen ask: there is none. Nothing is ever "unlocked by a code", and there is no code to confirm (so the panic switch is refused).
const NULL_STEP = Object.freeze({
  enabled: () => false, broken: () => false, pending: () => false, hasPending: () => false, valid: () => false, expiryOf: () => 0,
  methods: () => ({ totp: false, totpPending: false, passkey: false }), revokeAll: () => 0, refresh: () => {}, csrfToken: () => null, csrfOk: () => false,
});
const NULL_PASSKEYS = Object.freeze({ enabled: () => false, broken: () => false, list: () => [] });
const NULL_SETUP = Object.freeze({ needed: () => false, token: () => null, url: () => "" });

function createLocalGate(o) {
  const { local, features = [], log = () => {} } = o;
  const audit = createAuditBuffer();
  const who = (req) => (req.socket && req.socket.remoteAddress) || "unknown";
  // verified: a "secret" refusal comes from a loopback process that passed the address, proxy, Host and Origin checks, so its line is never shared with other callers (v2/security.js).
  const blocked = (req, why) => audit.emit({ type: "blocked", who: who(req), why, verified: why === "secret" });
  const deny = (req, why, audited = true) => { if (audited) blocked(req, why); return { type: "deny", status: 403 }; };
  const parse = (req) => { try { return new URL(req.url, "http://x"); } catch { return null; } };
  // The first allowed request of each kind, once per launch, in the log: the Origin the app's webview really sends, whether it asks the Private Network Access
  // question, and whether a caller is the webview (a browser engine sends Sec-Fetch-Mode) or the shell's own connection. A few lines at most; only allowed
  // origins reach it (refuse checked them), and an Origin is not a credential.
  const seen = new Set();
  const browserish = (req) => req.headers["sec-fetch-mode"] !== undefined || req.headers["user-agent"] !== undefined;
  // The shell's own connection (desktop/src-tauri/src/notify.rs, the one that shows native notifications) next to the webview's: told apart by the browser headers only
  // a browser engine sends. Not a credential (both passed the same checks); it only decides which sockets count as having shown a v2_notify (server.js pushSender).
  const fromShell = (req) => !browserish(req);
  const firstOf = (kind, req, extra = "") => {
    const what = (browserish(req) ? "webview " : "shell ") + kind, key = what + " " + req.headers.origin;
    if (seen.has(key) || seen.size >= 16) return;
    seen.add(key); log("access: first " + what + " from origin " + req.headers.origin + extra);
  };

  function checkHttp(req) {
    if (String(req.url || "").startsWith("/api/browser-agent/")) {      // the live browser's MCP server on this machine: loopback only, its per-chat key is checked by v2/livebrowser.js. Never the launch secret (a PTY must never hold it).
      if (req.method !== "POST" || !isLoopback(req)) return deny(req, "token", req.method === "POST");
      return { type: "allow", route: "browser-agent", via: "key", url: parse(req) };
    }
    // The UI is cross-origin to the engine, so the webview asks first (a CORS preflight), and a browser never puts a custom header such as X-Byx-Launch on that question.
    // It gets the loopback, Host and Origin checks without the secret, and the answer only says which headers may follow: nothing is served or changed by an OPTIONS.
    if (req.method === "OPTIONS" && req.headers["access-control-request-method"] !== undefined) {
      const why = local.refuse(req, { secret: false }); if (why) return deny(req, why);
      const privateNetwork = String(req.headers["access-control-request-private-network"] || "").toLowerCase() === "true";
      firstOf("preflight", req, privateNetwork ? " (it asks Private Network Access)" : " (no Private Network Access question)");
      return { type: "preflight", status: 204, cors: req.headers.origin, privateNetwork };
    }
    const why = local.refuse(req); if (why) return deny(req, why);
    firstOf("request", req);
    const cors = req.headers.origin;      // an allowed app origin (refuse checked it): the answer names it so the webview may read it
    const url = parse(req); if (!url) return { type: "deny", status: 400 };
    const p = url.pathname;
    if (LOCAL_GONE.test(p)) return { type: "missing", status: 404 };
    if (p === "/api/stepup") return { type: "allow", route: "stepup", via: "local", url, cors };
    if (p === "/api/local/ws-ticket") return { type: "allow", route: "ws-ticket", via: "local", url, cors };
    return { type: "allow", route: "app", via: "local", url, cors };
  }
  // A WebSocket upgrade: the same loopback, Host and Origin checks, and a live one-time ticket in the URL instead of the secret header.
  // The ticket is spent first, so a ticket shown to an upgrade that is refused for another reason is gone too.
  function checkUpgrade(req) {
    const url = parse(req); if (!url) return deny(req, "path", false);
    const ticketOk = local.redeemTicket(url.searchParams.get("ticket"));
    const why = local.refuse(req, { secret: false }); if (why) return deny(req, why);
    if (!ticketOk) return deny(req, "ticket");
    const p = url.pathname;
    if (p !== "/ws" && p !== "/term-ws") return deny(req, "path");
    firstOf("socket", req);
    return { type: "allow", route: p === "/ws" ? "ws" : "term-ws", via: "local", url };
  }
  // Every refusal is the same bare 403: no body, no JSON, nothing that names Byx (the security headers every answer carries are set before the gate).
  function reply(res, d) {
    if (d.type === "preflight") { applyCors(res, d.cors, { preflight: true, privateNetwork: !!d.privateNetwork }); res.statusCode = d.status; return res.end(); }
    if (d.type === "deny" || d.type === "missing") { res.statusCode = d.status; return res.end(d.status === 400 ? "bad request" : undefined); }
    throw new Error("gate.reply: nothing to say for a decision of type " + d.type);
  }
  function refuseSocket(socket) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); }

  // The CSRF guard for state-changing endpoints. The request already passed the Origin allow-list and the secret (checkHttp), and the UI is cross-origin to the engine by design,
  // so the same-origin and Sec-Fetch-Site rules of a Server do not apply. X-Byx, the content type and the per-launch CSRF token still do.
  function writeAllowed(req, typeRe = /^application\/json/i, opts = {}) {
    const h = req.headers;
    if (!(h["x-byx"] === "1" && typeRe.test(String(h["content-type"] || "")))) return false;
    if (opts.preSession) return true;
    if (local.csrfOk(String(h["x-csrf-token"] || ""))) return true;
    blocked(req, "csrf"); return false;
  }
  // The form pages it guards (unlock, 2fa, setup) do not exist here, so nothing is a form post of ours.
  const formSameOrigin = () => false;
  function wsNeedsCsrf(kind, m) {
    if (!m || typeof m.type !== "string") return false;
    if (kind === "term-ws") return m.type === "in";
    return m.type.startsWith("v2_") && !WS_READ_ONLY.has(m.type);
  }
  function wsAllowed(req, m, kind) {
    if (!wsNeedsCsrf(kind, m)) return true;
    if (local.csrfOk(typeof m.csrf === "string" ? m.csrf : "")) return true;
    blocked(req, "csrf"); return false;
  }
  function serve(req, res, d) {
    if (d.route === "stepup") { sendJson(res, 200, { ok: true, enabled: false, unlocked: true, setup: false, pending: false, methods: NULL_STEP.methods(), csrf: local.csrfToken(), profile: "desktop", features: [...features] }); return true; }
    if (d.route === "ws-ticket") {
      if (req.method !== "POST") { sendJson(res, 405, { ok: false, error: "POST only" }); return true; }
      sendJson(res, 200, { ok: true, ...local.issueTicket() }); return true;
    }
    return false;
  }
  log("access: desktop profile (loopback, launch secret, origins " + local.origins.join(" ") + ")");
  // authorized: what a Server's identity check answers; here the same question is the local checks (used by nothing on the desktop path, kept so the shape matches).
  const authorized = (req) => !local.refuse(req);
  authorized.identity = () => null;
  return { checkHttp, checkUpgrade, reply, refuseSocket, serve, writeAllowed, wsAllowed, csrfToken: () => local.csrfToken(), formSameOrigin, isHttps, isLoopback, authorized, step: NULL_STEP, passkeys: NULL_PASSKEYS, audit, setup: NULL_SETUP, profile: "desktop", deviceWs: () => null, deviceScope: () => "", devicePostOk: () => false, deviceOf: () => null, deviceExpiry: () => 0, fromShell };
}

module.exports = { createGate, createAuditBuffer, isHttps, isLoopback, OPEN_BEFORE_UNLOCK, PAGE_CSP, DEVICE_ORIGINS, DEVICE_NEVER };
