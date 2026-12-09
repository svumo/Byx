"use strict";
// Web push for the v2 console: one VAPID key pair, per-login subscriptions, and notify() for "needs you" / "failed" / "review".
// Contract: v2/terminal-bridge.README.md ("Web push"). The `web-push` package is only needed to SEND; it is loaded lazily so a host that
// has not run `npm ci` yet still starts (push then reports available:false). A payload never contains transcript text.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { createRoutes } = require("../server/http-kit");
const { writeSecretFile } = require("../server/secure-file");
const { loginKey, NOTIFY_DEFAULTS } = require("./settings");
const MASK = require("../server/credential-mask");      // Library > Credentials: a value Byx loaded never goes into a notification as it is

const KIND_PREF = { needs_you: "needsYou", failed: "failed", review: "review", finished: "anyFinish", link: "needsYou" };      // link: a Byx Desktop asks to link (v2/security.js); it waits on you, so the "needs you" choice covers it (build choice)
const DEDUPE_MS = 60000, MAX_SUBS_PER_LOGIN = 10;
const b64url = (buf) => Buffer.from(buf).toString("base64url");
const B64U = /^[A-Za-z0-9_-]{8,200}$/;
// The server POSTs to whatever endpoint the browser gives it, so only the real browser push services are accepted (no SSRF to the LAN).
const PUSH_HOST = /^(?:[\w-]+\.)*(?:googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com|push\.apple\.com)$/i;
function okEndpoint(u) { try { const x = new URL(u); return x.protocol === "https:" && !x.username && !x.password && PUSH_HOST.test(x.hostname) && u.length <= 1000; } catch { return false; } }

// A P-256 key pair in the VAPID wire format: public = 65 byte uncompressed point, private = 32 byte scalar, both base64url.
function generateKeys() {
  const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const j = privateKey.export({ format: "jwk" });
  return { publicKey: b64url(Buffer.concat([Buffer.from([4]), Buffer.from(j.x, "base64url"), Buffer.from(j.y, "base64url")])), privateKey: j.d };
}

function validSubscription(s) {
  if (!s || typeof s !== "object") return null;
  const k = s.keys;
  if (typeof s.endpoint !== "string" || !k || typeof k !== "object" || !B64U.test(String(k.p256dh || "")) || !B64U.test(String(k.auth || ""))) return null;
  return { endpoint: s.endpoint, keys: { p256dh: String(k.p256dh), auth: String(k.auth) } };
}

// sender(subscription, payloadString, options) -> Promise; throws an error with .statusCode when the push service refuses. Default: web-push.
// local: the desktop profile (src/profile.ts). No Web Push at all: no VAPID keys, no subscriptions, no push service is ever called. notify() checks this computer's own
// prefs (the "local" login) and hands the payload once to sender(null, payload, options), which tells the app's shell (a v2_notify message, see v2/index.js).
function createPush({ dataDir, getPrefs = () => ({ ...NOTIFY_DEFAULTS }), sender = null, local = false, allowEndpoint = okEndpoint, now = Date.now, log = () => {}, subject = process.env.BYX_PUSH_SUBJECT || "mailto:byx@localhost.invalid" }) {
  if (local && typeof sender !== "function") throw new Error("push: the local mode needs a sender");
  const vapidFile = path.join(dataDir, "push-vapid.json"), subsFile = path.join(dataDir, "push-subs.json");
  let vapid = null, subs = null, lib, libErr = null;
  const recent = new Map();                                      // tag -> time last sent

  const writeJson = (file, v) => writeSecretFile(file, JSON.stringify(v, null, 2));       // the VAPID private key and the browsers' push endpoints: owner-only (secure-file.js)
  function keys() {                                              // generated on first use; only the public half ever leaves this module
    if (vapid) return vapid;
    try { const j = JSON.parse(fs.readFileSync(vapidFile, "utf8")); if (B64U.test(j.publicKey) && B64U.test(j.privateKey)) return (vapid = { publicKey: j.publicKey, privateKey: j.privateKey }); } catch (e) { if (e.code !== "ENOENT") log("push: could not read " + vapidFile + ": " + e.message); }
    vapid = generateKeys(); writeJson(vapidFile, vapid); log("push: generated a new VAPID key pair"); return vapid;
  }
  function allSubs() {
    if (subs) return subs;
    subs = Object.create(null);
    try { const raw = JSON.parse(fs.readFileSync(subsFile, "utf8")); for (const [login, list] of Object.entries(raw || {})) { const ok = (Array.isArray(list) ? list : []).map(validSubscription).filter(Boolean); if (ok.length) subs[login] = ok; } }
    catch (e) { if (e.code !== "ENOENT") log("push: could not read " + subsFile + ": " + e.message); }
    return subs;
  }
  const saveSubs = () => writeJson(subsFile, allSubs());
  const count = (login) => (allSubs()[loginKey(login)] || []).length;
  function webpush() {
    if (lib !== undefined) return lib;
    try { lib = require("web-push"); } catch (e) { lib = null; libErr = e.message; log("push: the web-push package is not installed (run npm ci): " + e.message); }
    return lib;
  }
  const available = () => !!sender || !!webpush();
  async function send(sub, payload) {
    if (sender) return sender(sub, payload, { TTL: 3600, urgency: "high" });
    const w = webpush(); if (!w) throw new Error("web-push is not installed");
    const k = keys(); return w.sendNotification(sub, payload, { TTL: 3600, urgency: "high", vapidDetails: { subject, publicKey: k.publicKey, privateKey: k.privateKey } });
  }

  function subscribe(login, subscription) {
    if (local) return { ok: false, error: "no web push on this computer" };
    const s = validSubscription(subscription); if (!s) return { ok: false, error: "bad subscription" };
    if (!allowEndpoint(s.endpoint)) return { ok: false, error: "that push service is not accepted" };
    const all = allSubs(), k = loginKey(login), list = (all[k] || []).filter((x) => x.endpoint !== s.endpoint);
    list.push(s); all[k] = list.slice(-MAX_SUBS_PER_LOGIN);
    for (const [other, l] of Object.entries(all)) if (other !== k) { const f = l.filter((x) => x.endpoint !== s.endpoint); if (f.length) all[other] = f; else delete all[other]; }   // one browser = one person
    saveSubs(); return { ok: true, subscribed: true };
  }
  /** "Cut off access" (server.js panicNow): every device stops getting notifications, so a lost phone is not told about your chats any more (threat model T14). Returns how many were removed. */
  function forgetAll() {
    const all = allSubs(), n = Object.values(all).reduce((a, l) => a + l.length, 0);
    for (const k of Object.keys(all)) delete all[k];
    if (n) saveSubs();
    return n;
  }
  function unsubscribe(login, endpoint) {
    const all = allSubs(), k = loginKey(login), list = all[k] || [], f = list.filter((x) => x.endpoint !== String(endpoint || ""));
    if (f.length !== list.length) { if (f.length) all[k] = f; else delete all[k]; saveSubs(); }
    return { ok: true };
  }

  // Sends to every login whose prefs allow this kind. The same tag is not sent twice within a minute. -> { sent, failed, skipped? }
  async function notify({ kind, title, body = "", tag = "", url = "/v2/#/tasks/needs-you" } = {}) {
    const pref = KIND_PREF[kind]; if (!pref || !title) return { sent: 0, failed: 0, skipped: "bad notification" };
    title = MASK.mask(String(title)); body = MASK.mask(String(body));
    const key = tag || kind + ":" + title, t = now();
    if (recent.has(key) && t - recent.get(key) < DEDUPE_MS) return { sent: 0, failed: 0, skipped: "duplicate" };
    for (const [k, at] of recent) if (t - at >= DEDUPE_MS) recent.delete(k);
    const wants = (l) => { try { return !!{ ...NOTIFY_DEFAULTS, ...getPrefs(l) }[pref]; } catch { return !!NOTIFY_DEFAULTS[pref]; } };
    if (local) {
      // the overall switch (Settings › Notifications › System notifications, notify.system): off means no native notification at all, whatever the choices say.
      // It is the person's own on/off, kept in settings; whether the OS lets Byx show notifications is a separate thing the OS decides (and the page says so).
      const systemOn = (() => { try { return (getPrefs("") || {}).system !== false; } catch { return true; } })();
      if (!systemOn) return { sent: 0, failed: 0, skipped: "system notifications off" };
      if (!wants("")) return { sent: 0, failed: 0, skipped: "turned off" };
      try { await sender(null, JSON.stringify({ title: String(title).slice(0, 100), body: String(body).slice(0, 200), url, tag: key, kind }), { local: true }); recent.set(key, t); return { sent: 1, failed: 0 }; }      // only a delivered one holds back its repeats
      catch (e) { if (!e || e.code !== "no_window") log("push: local notify failed: " + String((e && e.message) || e).slice(0, 80)); return { sent: 0, failed: 1 }; }
    }
    const logins = Object.keys(allSubs()).filter(wants);
    if (!logins.length) return { sent: 0, failed: 0, skipped: "nobody subscribed" };
    recent.set(key, t);
    return deliver(logins, JSON.stringify({ title: String(title).slice(0, 100), body: String(body).slice(0, 200), url, tag: key, kind }));
  }
  async function deliver(logins, payload) {
    const all = allSubs(); let sent = 0, failed = 0, dirty = false;
    for (const l of logins) for (const s of [...(all[l] || [])]) {
      try { await send(s, payload); sent++; }
      catch (e) {
        failed++; const code = e && e.statusCode;
        if (code === 404 || code === 410) { all[l] = (all[l] || []).filter((x) => x.endpoint !== s.endpoint); if (!all[l].length) delete all[l]; dirty = true; }
        else log("push: send failed (" + (code || String((e && e.message) || e).slice(0, 80)) + ")");
      }
    }
    if (dirty) saveSubs();
    return { sent, failed };
  }
  async function test(login) {
    const k = loginKey(login); if (!(allSubs()[k] || []).length) return { sent: 0, failed: 0 };
    return deliver([k], JSON.stringify({ title: "Byx", body: "Notifications are on for this device.", url: "/v2/", tag: "test:" + now(), kind: "test" }));
  }

  // ---- HTTP (mounted by v2/index.js under /api/v2/push/*, after the identity gates; POSTs need writeAllowed)
  const api = createRoutes();                                    // the helpers (sendJson, needPost, readJson, loginOf) arrive with each call, as ctx
  const keyOrStatus = (req, res, url, m, { sendJson, loginOf }) => {
    if (!available()) return sendJson(res, 503, { ok: false, error: "push is not installed on this server (run npm ci)" });
    const publicKey = keys().publicKey;
    if (url.pathname.endsWith("/key")) return sendJson(res, 200, { ok: true, publicKey });
    const login = loginOf(req);
    return sendJson(res, 200, { ok: true, publicKey, subscriptions: count(login), prefs: { ...NOTIFY_DEFAULTS, ...getPrefs(login) } });
  };
  api.get("/api/v2/push/key", keyOrStatus); api.get("/api/v2/push/status", keyOrStatus);
  api.post("/api/v2/push/subscribe", async (req, res, url, _m, { readJson, loginOf, sendJson }) => { const m = await readJson(req, 8192), r = subscribe(loginOf(req), m.subscription); return sendJson(res, r.ok ? 200 : 400, r); });
  api.post("/api/v2/push/unsubscribe", async (req, res, url, _m, { readJson, loginOf, sendJson }) => { const m = await readJson(req, 8192); return sendJson(res, 200, unsubscribe(loginOf(req), m.endpoint)); });
  api.post("/api/v2/push/test", async (req, res, url, _m, { readJson, loginOf, sendJson }) => { await readJson(req, 8192); const r = await test(loginOf(req)); return sendJson(res, 200, { ok: true, ...r }); });
  async function handleApi(req, res, url, ctx) {
    if (!local && await api.handle(req, res, url, ctx)) return;      // the local mode has no Web Push routes: every /api/v2/push/* path is a 404

    return ctx.sendJson(res, 404, { ok: false, error: "not found" });
  }

  return { notify, subscribe, unsubscribe, forgetAll, test, handleApi, count, local, publicKey: () => keys().publicKey, available, _recent: recent, get libError() { return libErr; } };
}

module.exports = { createPush, generateKeys, validSubscription, okEndpoint, KIND_PREF };
