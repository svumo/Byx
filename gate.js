"use strict";
// The access gate: every decision about WHO may talk to pi-web lives here, in one in-process module.
//
//   createGate({ logins, devices, whois, tokenFile, totpFile, passkeysFile, ... }) -> gate
//   gate.checkHttp(req)     -> a decision for a plain HTTP request:   allow | redirect (308) | unlock (303 to /unlock) | locked (401) | deny (403)
//   gate.checkUpgrade(req)  -> a decision for /ws and /term-ws: allow | deny
//   gate.reply(res, d)      -> writes the response for any decision that is not "allow"
//   gate.serve(req, res, d) -> serves the pages the gate owns once a request is allowed (/unlock, /api/stepup, /2fa, /api/passkey/*); true when it did
//   gate.writeAllowed(req)  -> the CSRF guard every state-changing endpoint uses (same-origin + X-Pi-Web + JSON)
//   gate.step / gate.passkeys / gate.audit   the second factor, the passkey store, and the audit-event buffer
//
// `whois(ip) -> { login, device }` is injected (server.js passes `tailscale whois`), so tests need no tailscale.
// Nothing here knows about chats, terminals or workflows. The order of checks, strictest first:
//   /api/new and /hook/<name>: a local Bearer token (loopback only), or for /hook a tailnet identity that also passed the second factor and the CSRF guard
//   everything else: tailnet identity (login + device) -> https redirect -> second factor -> the route
const fs = require("fs"), crypto = require("crypto");
const { makeAuth } = require("./auth");
const { createStepUp } = require("./stepup");
const { createPasskeys } = require("./passkeys");
const { renderUnlock } = require("./unlock-page");
const { renderTwofa } = require("./twofa-page");
const { readBody, sendJson, replyError } = require("./http-kit");

// What may be fetched before the second factor is passed: the unlock page, the passkey sign-in steps and what a phone needs to show/install the icon.
const OPEN_BEFORE_UNLOCK = /^\/(unlock|passkey\.js|api\/stepup|api\/passkey\/auth-options|api\/passkey\/auth|manifest\.json|icon-192\.png|icon-512\.png|apple-touch-icon\.png|icon\.svg|design\/(tokens|pages)\.css|design\/theme\.js|fonts\/(Inter-variable|JetBrainsMono|SpaceGrotesk-variable)\.woff2)$/;
const PAGE_CSP = "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; manifest-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
const LOOPBACK = new Set(["127.0.0.1", "::ffff:127.0.0.1", "::1"]);
const HOOK = /^\/hook\/([\w-]{1,40})$/;

const isHttps = (req) => String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https";
// The one loopback rule. tailscale serve also connects from 127.0.0.1, but it always adds identity headers, so any of these headers (even an empty one) means "not the host's own call".
const isLoopback = (req) => LOOPBACK.has(req.socket && req.socket.remoteAddress) && ["x-forwarded-for", "tailscale-user-login", "tailscale-ip"].every((h) => req.headers[h] === undefined);
const sha256 = (s) => crypto.createHash("sha256").update(String(s), "utf8").digest();
const ident = (req) => String(req.headers["tailscale-user-login"] || "").trim() || (req.socket && req.socket.remoteAddress) || "unknown";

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
  const { logins, devices = [], whois, tokenFile, totpFile, passkeysFile, stepHours = 24, httpsOrigin = "", pkHosts = [], log = () => {}, now = Date.now } = o;
  const HTTPS_ORIGIN = /^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?$/.test(httpsOrigin || "") ? httpsOrigin : "";   // e.g. https://my-server.tail1234.ts.net:8443
  const PK_HOSTS = pkHosts.map((s) => String(s).trim().toLowerCase()).filter(Boolean);
  const audit = createAuditBuffer();

  // Tailscale serve sets Tailscale-User-Login after authenticating the tailnet peer.
  const authorized = makeAuth({ logins, devices, whois, log, now });
  // Second factor (TOTP and/or passkeys) on top of the Tailscale identity. Off until ~/.pi-web-totp exists or a passkey is registered; see stepup.js and totp-setup.js.
  const passkeys = createPasskeys({ file: passkeysFile, log, onEvent: (e) => { if (e.type === "passkey_registered" || e.type === "passkey_removed") step.refresh(); audit.emit(e); } });
  const step = createStepUp({ file: totpFile, ttlMs: stepHours * 3600 * 1000, log, onEvent: audit.emit, passkeys, now });

  // The local token (~/.pi-web-token): lets processes on this machine create chats and fire webhooks. First run makes one (SECURITY.md says it does).
  if (!fs.existsSync(tokenFile)) fs.writeFileSync(tokenFile, crypto.randomBytes(32).toString("hex"), { flag: "wx" });
  const TOKEN = fs.readFileSync(tokenFile, "utf8").trim();
  const TOKEN_HASH = sha256(TOKEN);
  // Constant time, and it cannot throw: both sides are hashed first, so the lengths always match whatever bytes (non-ASCII too) the caller sent.
  // An empty token file means no token works (fail closed), never "Bearer " with nothing after it.
  const tokenOk = (candidate) => { const same = crypto.timingSafeEqual(sha256(candidate), TOKEN_HASH); return TOKEN.length > 0 && same; };
  const bearerOk = (req) => { const m = /^Bearer ([\s\S]*)$/.exec(String(req.headers.authorization || "")); return !!m && tokenOk(m[1]); };
  // The host's own call: from loopback, no tailnet headers, with the right Bearer token.
  const localToken = (req) => isLoopback(req) && bearerOk(req);

  // Guard for every state-changing endpoint. Your browser reaches this through the tailnet with your identity attached, so a hostile web page could try to POST here.
  // Require same-origin AND a custom header (a cross-site page cannot send it without a CORS preflight).
  function writeAllowed(req, typeRe = /^application\/json/i) {
    const h = req.headers, sfs = h["sec-fetch-site"]; if (sfs !== undefined && sfs !== "same-origin") return false;   // the browser itself says it is not one of our pages
    // An Origin header that is present must name this host. An empty one ("") is a refusal, not "absent"; and with no Host to compare against there is nothing to match.
    if (h.origin !== undefined) { if (!h.host) return false; try { if (new URL(h.origin).host !== h.host) return false; } catch { return false; } }
    return h["x-pi-web"] === "1" && typeRe.test(String(h["content-type"] || ""));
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
  // A ws upgrade cannot carry the X-Pi-Web header, so it needs a real same-origin Origin instead (no Origin, "" or "null" is refused).
  const originOk = (req) => { const og = req.headers.origin; if (!og || !req.headers.host) return false; try { return new URL(og).host === req.headers.host; } catch { return false; } };

  const blocked = (req, why) => audit.emit({ type: "blocked", who: ident(req), why });
  const deny = (req, why, audited = true) => { if (audited) blocked(req, why); return { type: "deny", status: 403 }; };

  // A request line that is not a URL at all (e.g. "//") is a 400 for a caller who passed the identity gate, and a plain refusal for everyone else.
  const parse = (req) => { try { return new URL(req.url, "http://x"); } catch { return null; } };

  function checkHttp(req) {
    const url = parse(req);
    if (req.url === "/api/new") {                            // the host's own call: local + token, no tailnet identity
      if (req.method !== "POST") return deny(req, "token", false);
      return localToken(req) ? { type: "allow", route: "new", via: "token", url } : deny(req, "token");
    }
    if (req.url.startsWith("/api/browser-agent/")) {         // the live browser's MCP server on this machine: loopback only, and v2/livebrowser.js checks its own per-chat key
      if (req.method !== "POST" || !isLoopback(req)) return deny(req, "token", req.method === "POST");
      return { type: "allow", route: "browser-agent", via: "key", url };
    }
    const hm = HOOK.exec(req.url.split("?")[0]);
    if (hm) {                                                // a webhook: the local token, OR the signed-in console (identity + second factor + CSRF guard)
      if (req.method !== "POST") return deny(req, "token", false);
      if (localToken(req)) return { type: "allow", route: "hook", hook: hm[1], via: "token", url };
      if (!authorized(req)) return deny(req, "identity");
      if (!step.valid(req)) return deny(req, "stepup");
      if (!writeAllowed(req)) return deny(req, "csrf");           // the second factor was fine; the same-origin / X-Pi-Web / JSON guard is what failed
      return { type: "allow", route: "hook", hook: hm[1], via: "tailnet", url };
    }
    if (!authorized(req)) return deny(req, "identity");
    if (!url) return { type: "deny", status: 400 };
    const p = url.pathname;
    // A plain-http visit that came in through `tailscale serve --http=80` goes to the https address instead of being served a second time (tailscale serve cannot redirect by itself).
    // Only when PI_WEB_HTTPS_ORIGIN is set, only for requests that carry the Tailscale identity (the host's own loopback calls do not), and the target is that fixed origin + the path.
    if (HTTPS_ORIGIN && req.headers["tailscale-user-login"] && !isHttps(req) && req.url.startsWith("/")) return { type: "redirect", status: 308, location: HTTPS_ORIGIN + req.url };
    if (p === "/unlock") return { type: "allow", route: "unlock", via: "tailnet", url };
    if (p === "/api/stepup") return { type: "allow", route: "stepup", via: "tailnet", url };
    if (step.enabled() && !step.valid(req) && !OPEN_BEFORE_UNLOCK.test(p)) {   // second factor not passed yet
      if (req.method === "GET" && /text\/html/.test(String(req.headers.accept || ""))) return { type: "unlock", status: 303, location: "/unlock" };
      return { type: "locked", status: 401 };
    }
    const route = p === "/2fa" ? "2fa" : p.startsWith("/api/passkey/") ? "passkey" : "app";
    return { type: "allow", route, via: "tailnet", url };
  }

  // The same questions, in the same order, for a WebSocket upgrade. /ws and /term-ws need identity, the second factor and a same-origin Origin.
  // (There used to be a /bridge socket for a pi started in a terminal; pi chats are gone, so it is refused like any other unknown path.)
  // A refused identity writes the same "blocked" audit event as a refused HTTP request.
  function checkUpgrade(req) {
    const url = parse(req); if (!url) return deny(req, "path", false);
    const p = url.pathname;
    if (!authorized(req)) return deny(req, "identity");
    if (!step.valid(req)) return deny(req, "stepup");
    if (!originOk(req)) return deny(req, "origin");              // a signed-in, unlocked browser whose Origin is not ours (a hostile page): audited like the rest
    if (p !== "/ws" && p !== "/term-ws") return deny(req, "path");
    return { type: "allow", route: p === "/ws" ? "ws" : "term-ws", via: "tailnet", url };
  }

  function reply(res, d) {
    if (d.type === "deny") { res.statusCode = d.status; return res.end(d.status === 400 ? "bad request" : "forbidden"); }
    if (d.type === "redirect" || d.type === "unlock") { res.statusCode = d.status; res.setHeader("Location", d.location); res.setHeader("Cache-Control", "no-store"); return res.end(); }
    if (d.type === "locked") return sendJson(res, d.status, { ok: false, locked: true, error: "locked: open Byx and enter your code" });
    throw new Error("gate.reply: nothing to say for a decision of type " + d.type);
  }
  // For a ws upgrade: the raw refusal on the socket.
  function refuseSocket(socket) { socket.write("HTTP/1.1 403 Forbidden\r\n\r\n"); socket.destroy(); }

  // ---- the pages the gate owns
  // A passkey is tied to the site's hostname. Only tailnet https names (*.ts.net) or hosts you list in PI_WEB_HOSTS are accepted, so a spoofed Host header can't pick the RP ID.
  function pkCtx(req) {
    const host = String(req.headers.host || "").toLowerCase(), name = host.replace(/:\d+$/, "");
    if (!/^[a-z0-9.-]+$/.test(name) || !(PK_HOSTS.includes(name) || /\.ts\.net$/.test(name))) return null;
    return { rpId: name, origins: ["https://" + host] };
  }
  const pageHeaders = (res, code, csp = PAGE_CSP) => { res.statusCode = code; res.setHeader("Content-Type", "text/html; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Referrer-Policy", "same-origin"); res.setHeader("Content-Security-Policy", csp); };
  const waitMsg = (lk) => "Too many failed attempts. Try again in " + Math.max(1, Math.ceil(lk / 60000)) + " min.";

  // JSON endpoints behind /api/passkey/*. Same CSRF guard as every other state-changing endpoint.
  function handlePasskeyApi(req, res, pathname) {
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "POST only" });
    if (!writeAllowed(req)) return sendJson(res, 403, { ok: false, error: "forbidden" });
    const ctx = pkCtx(req); if (!ctx) return sendJson(res, 400, { ok: false, error: "Passkeys only work on the secure https address of this server (the one ending in .ts.net)." });
    readBody(req, { limit: 20000 }).then((m) => {
      const who = step.ident(req), secure = isHttps(req), lk = step.lockedFor(req);
      try {
        if (pathname === "/api/passkey/auth-options") { if (lk > 0) return sendJson(res, 429, { ok: false, error: waitMsg(lk) }); return sendJson(res, 200, { ok: true, ...passkeys.authOptions(who, ctx) }); }
        if (pathname === "/api/passkey/auth") {
          if (lk > 0) return sendJson(res, 429, { ok: false, error: waitMsg(lk) });
          let r; try { r = passkeys.authenticate(who, m, ctx); } catch (e) { step.noteFailure(req); log("passkey: sign-in refused for " + who + ": " + e.message); return sendJson(res, 401, { ok: false, error: "Passkey not accepted: " + String(e.message).slice(0, 120) }); }
          step.noteSuccess(req, "passkey", r.name); res.setHeader("Set-Cookie", step.issue(req, secure)); return sendJson(res, 200, { ok: true });
        }
        // Adding or removing a passkey changes who can sign in, so it is refused while this caller is locked out after failed attempts.
        if (pathname === "/api/passkey/reg-options") { if (lk > 0) return sendJson(res, 429, { ok: false, error: waitMsg(lk) }); return sendJson(res, 200, { ok: true, ...passkeys.registrationOptions(who, ctx) }); }
        if (pathname === "/api/passkey/register") { if (lk > 0) return sendJson(res, 429, { ok: false, error: waitMsg(lk) }); const r = passkeys.register(who, m, ctx); res.setHeader("Set-Cookie", step.issue(req, secure)); return sendJson(res, 200, { ok: true, name: r.name }); }
        if (pathname === "/api/passkey/remove") { passkeys.remove(String(m.id || ""), who); const c = step.issue(req, secure); if (c) res.setHeader("Set-Cookie", c); return sendJson(res, 200, { ok: true }); }
      } catch (e) { return sendJson(res, 400, { ok: false, error: String(e.message || e).slice(0, 160) }); }
      return sendJson(res, 404, { ok: false, error: "unknown" });
    }, (e) => replyError(res, e));
  }

  function handleUnlock(req, res) {
    const page = (code, extra) => { pageHeaders(res, code); const mt = step.methods(); return res.end(renderUnlock({ pending: step.pending(), broken: step.broken() || passkeys.broken(), passkey: mt.passkey, totp: mt.totp || mt.totpPending, ...extra })); };
    if (req.method === "GET") return page(200, {});
    if (req.method !== "POST") { res.statusCode = 405; return res.end(); }
    if (!formSameOrigin(req)) return page(403, { message: "Blocked: request did not come from this page. Reload the page and try again." });
    readBody(req, { limit: 500, as: "form" }).then((form) => {
      const r = step.attempt(req, form.get("code") || "");
      if (r.ok) { res.setHeader("Set-Cookie", step.issue(req, isHttps(req))); res.setHeader("Cache-Control", "no-store"); res.statusCode = 303; res.setHeader("Location", "/"); return res.end(); }
      if (r.reason === "locked") return page(429, { message: "Too many wrong codes. Try again in " + Math.max(1, Math.ceil(r.retryMs / 60000)) + " min." });
      if (r.reason === "replay") return page(401, { message: "That code was already used. Wait for the next one." });
      if (r.reason === "off" || r.reason === "broken") return page(409, {});
      return page(401, { message: "That code is not right." });
    }, (e) => replyError(res, e));
  }

  // Security page: shows a QR for the authenticator app, creates / replaces / cancels the pending secret. Behind the same gates as everything
  // else, so once two-step sign-in is on you must be unlocked to see or change it. Nothing it does takes effect until a code from the new secret is entered.
  function handle2fa(req, res, msg = "") {
    const page = (code, message = "") => { const seed = step.pendingSeed(), state = step.enabled() ? "on" : seed ? "pending" : "off";
      pageHeaders(res, code);
      return res.end(renderTwofa({ state, seed, name: (process.env.COMPUTERNAME || "server").toLowerCase(), message: message || msg, passkeys: passkeys.list(), totpOn: step.methods().totp })); };
    if (req.method === "GET") return page(200);
    if (req.method !== "POST") { res.statusCode = 405; return res.end(); }
    if (!formSameOrigin(req)) return page(403, "Blocked: request did not come from this page. Reload the page and try again.");
    readBody(req, { limit: 500, as: "form" }).then((form) => {
      const action = form.get("action");
      try {
        if (action === "create" || action === "reset") { step.createPending(); log("step-up: new pending secret created from the Security page"); audit.emit({ type: "pending_secret", action, ident: step.ident(req) }); return page(200, action === "reset" ? "New QR made. Your current authenticator keeps working until you confirm the new one." : ""); }
        if (action === "cancel") { step.cancelPending(); audit.emit({ type: "pending_secret", action, ident: step.ident(req) }); return page(200, "Cancelled. Nothing changed."); }
      } catch (e) { return page(500, "Could not save the secret safely, so nothing was changed: " + String(e.message || e).slice(0, 160)); }
      return page(400, "Unknown action.");
    }, (e) => replyError(res, e));
  }

  // Serves what the gate owns, for a request checkHttp allowed. Returns true when it did (the caller stops), false when the route is the app's.
  function serve(req, res, d) {
    if (d.route === "unlock") { handleUnlock(req, res); return true; }
    if (d.route === "stepup") { sendJson(res, 200, { ok: true, enabled: step.enabled(), unlocked: step.valid(req), pending: step.pending(), methods: step.methods() }); return true; }
    if (d.route === "2fa") { handle2fa(req, res); return true; }
    if (d.route === "passkey") { handlePasskeyApi(req, res, d.url.pathname); return true; }
    return false;
  }

  return { checkHttp, checkUpgrade, reply, refuseSocket, serve, writeAllowed, formSameOrigin, isHttps, isLoopback, tokenOk, authorized, step, passkeys, audit };
}

module.exports = { createGate, createAuditBuffer, isHttps, isLoopback, OPEN_BEFORE_UNLOCK, PAGE_CSP };
