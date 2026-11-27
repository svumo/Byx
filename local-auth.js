"use strict";
// Who may talk to Byx Desktop's engine (BYX_PROFILE=desktop): the identity half of the desktop gate. gate.js asks it; nothing else does.
// A Server never loads this file. On the desktop profile there is no Tailscale identity and no second factor (the same OS user is trusted, as for any desktop app);
// instead every request must show all of these, and a request that misses any one gets the same bare 403 (no Byx banner, no JSON, no reason), so a page probing ports cannot tell Byx is here:
//   - it came over loopback, and carries no Tailscale-* or X-Forwarded-* header (nothing proxies to the desktop engine; such a header means something is wrong)
//   - Host is exactly 127.0.0.1:<the port the engine listens on> (DNS rebinding sends its own name; "localhost" is refused too, one spelling only)
//   - Origin is one of the desktop app's own origins (a missing, "null" or other Origin is refused: every honest caller is the app's webview, which always sends it).
//     Origin is NOT a credential (every Tauri app on the machine shares these origins); it is what stops a browser page before the secret is even looked at.
//   - HTTP: the per-launch secret in the X-Byx-Launch header (compared in constant time). Never in a URL or a cookie.
//   - WebSocket (a browser cannot set headers on one): a one-time ticket in the URL (?ticket=), fetched with the secret from POST /api/local/ws-ticket.
//     A ticket works once, for 30 seconds, and is spent by the first upgrade that presents it, whatever else that upgrade got wrong.
//
//   createLocalAuth({ secret, port, origins, now }) -> { refuse(req, { secret }), issueTicket(), redeemTicket(t), csrfToken(), csrfOk(t), origins }
//     refuse(req) -> null when the request may pass, else a short reason for the audit log (never a header value, never the secret)
const crypto = require("crypto");
const { LOOPBACK } = require("./src/lib/net.ts");

// The origins a Tauri v2 webview sends: Windows serves the bundled UI from http://tauri.localhost (https:// with useHttpsScheme), macOS and Linux from tauri://localhost.
const TAURI_ORIGINS = Object.freeze(["http://tauri.localhost", "https://tauri.localhost", "tauri://localhost"]);
// This machine's own app origins: a webview on Windows never sends tauri://localhost and one on macOS or Linux never sends http(s)://tauri.localhost.
const platformOrigins = (platform = process.platform) => (platform === "win32" ? TAURI_ORIGINS.slice(0, 2) : TAURI_ORIGINS.slice(2));
const SECRET_HEADER = "x-byx-launch";
const SECRET_OK = /^[\x21-\x7e]{32,512}$/;      // 32 to 512 visible ASCII characters (it travels in a header); the shell sends 256 random bits
const TICKET_TTL_MS = 30 * 1000, TICKET_CAP = 64;
// Headers only a proxy (tailscale serve, a reverse proxy) adds. The desktop engine has none in front of it.
const PROXY_HEADER = /^(tailscale-|x-forwarded-|forwarded$|x-real-ip$)/;

const digest = (s) => crypto.createHash("sha256").update(String(s)).digest();
const sameSecret = (a, b) => crypto.timingSafeEqual(digest(a), digest(b));      // constant time whatever the lengths

/** The origins the desktop engine accepts: BYX_UI_ORIGIN when it is set (it must be one of the Tauri origins), else this platform's own. Throws on any other value. */
function uiOrigins(env = process.env, platform = process.platform) {
  const v = env.BYX_UI_ORIGIN;
  if (v === undefined || v === "") return platformOrigins(platform);
  if (!TAURI_ORIGINS.includes(v)) throw Object.assign(new Error("BYX_UI_ORIGIN must be one of " + TAURI_ORIGINS.join(", ") + ". Refusing to start."), { code: "bad_origin" });
  return [v];
}

function createLocalAuth({ secret, port, origins = platformOrigins(), now = Date.now }) {
  // Checked here, once, so a short or malformed secret refuses to start instead of making a weak door. The message never repeats the value.
  if (typeof secret !== "string" || !SECRET_OK.test(secret)) throw Object.assign(new Error("BYX_LAUNCH_SECRET is missing or not 32-512 visible ASCII characters. The desktop engine needs the secret its shell made. Refusing to start."), { code: "no_secret" });
  if (typeof port !== "function") throw new Error("local-auth: port must be a function (the port is known only once the engine listens)");
  const ORIGINS = new Set(origins.filter((o) => TAURI_ORIGINS.includes(o)));
  if (!ORIGINS.size) throw new Error("local-auth: no allowed origin");
  const SECRET = secret;
  const CSRF = crypto.randomBytes(32).toString("base64url");     // one per launch: the per-message token (SG-3) the console already sends; defence in depth behind the secret and the ticket
  const tickets = new Map();                                     // ticket -> expiry (ms); Map keeps issue order, so the oldest is first

  // The checks every request and upgrade shares. `withSecret`: an HTTP request (the header is required); an upgrade shows a ticket instead.
  function refuse(req, { secret: withSecret = true } = {}) {
    const h = req.headers || {};
    if (!LOOPBACK.has(req.socket && req.socket.remoteAddress)) return "remote";
    if (Object.keys(h).some((k) => PROXY_HEADER.test(k))) return "proxy";
    const p = port(); if (!p || h.host !== "127.0.0.1:" + p) return "host";
    if (typeof h.origin !== "string" || !ORIGINS.has(h.origin)) return "origin";
    if (withSecret) { const s = h[SECRET_HEADER]; if (typeof s !== "string" || !sameSecret(s, SECRET)) return "secret"; }
    return null;
  }
  const sweep = () => { const t = now(); for (const [k, exp] of tickets) if (exp <= t) tickets.delete(k); };
  function issueTicket() {
    sweep(); while (tickets.size >= TICKET_CAP) tickets.delete(tickets.keys().next().value);    // a flood of tickets drops the oldest, never grows without end
    const t = crypto.randomBytes(16).toString("base64url");      // 128 bits
    tickets.set(t, now() + TICKET_TTL_MS);
    return { ticket: t, expiresInMs: TICKET_TTL_MS };
  }
  // Spends the ticket (whatever the answer) and says whether it was live. A ticket is looked up by its exact text; an unknown one is just false.
  function redeemTicket(t) {
    if (typeof t !== "string" || !t || !tickets.has(t)) return false;
    const exp = tickets.get(t); tickets.delete(t);
    return exp > now();
  }
  return { refuse, issueTicket, redeemTicket, csrfToken: () => CSRF, csrfOk: (t) => typeof t === "string" && t.length > 0 && sameSecret(t, CSRF), origins: [...ORIGINS], pendingTickets: () => (sweep(), tickets.size) };
}

module.exports = { createLocalAuth, uiOrigins, platformOrigins, TAURI_ORIGINS, SECRET_HEADER, TICKET_TTL_MS, TICKET_CAP };
