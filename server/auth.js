// Request authorisation for Byx. It listens on loopback only and is reached through `tailscale serve`, which sets
// Tailscale-User-Login (and X-Forwarded-For = the caller's tailnet IP) after authenticating the peer.
//
// A request is accepted only when ALL of these hold (SG-1):
//   1. it arrived on the loopback tailscale-serve path: the socket is loopback, there is no Tailscale-Funnel-Request header, and X-Forwarded-For
//      names one valid IP (the LAST entry: the proxy appends the real peer after anything the client sent);
//   2. `tailscale whois` for that IP returns a login, and it is the same login the Tailscale-User-Login header claims (the header alone proves nothing:
//      anything that can reach 127.0.0.1:8601 can type it);
//   3. that login is in `logins`, and if `devices` is non-empty the device name from whois is in it too.
// authorized.deviceIdentity(req) asks the same, but also takes a machine in `extraDevices()`: the tailnet names of paired Byx Desktops that are not in BYX_DEVICES
//   (devices.js). Only a paired device's own routes ask it (gate.js checkDevice, the device API); the browser console never does, so pairing never opens the console
//   to a machine BYX_DEVICES leaves out. A revoked device's name leaves that list at once.
// authorized.loginIdentity(req) asks 1 and 2 and the login only, never the device list: for the two pairing routes, where a Desktop on a machine that is not listed yet asks to be added.
// Every step fails closed. A whois answer is cached briefly (a good answer for a minute, a failure for ten seconds), so a burst of requests costs one lookup.
// The verified identity (login + device + ip) is kept for the request: authorized.identity(req). Lockouts and cookies are keyed on it, never on the raw headers.
// Every new (login, device) pair is logged once so you can see what is connecting and decide what to put in `devices`.
const { execFileSync } = require("child_process");
const net = require("net");
const { scrubEnv } = require("./child-env");
const PLAT = require("../src/platform/index.ts");
const { LOOPBACK, isLoopback } = require("../src/lib/net.ts");      // the one list of loopback socket addresses (gate.js reads the same one)

const shortName = (n) => String(n || "").toLowerCase().replace(/\.$/, "").split(".")[0];
const defaultBin = () => PLAT.tailscaleBin(process.env);      // TAILSCALE_BIN, else where tailscale is installed on this OS (src/platform)

// The caller's tailnet IP as tailscale serve reports it: the last X-Forwarded-For entry, if it is an IP. "" otherwise.
function peerIp(req) {
  const parts = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
  const ip = (parts[parts.length - 1] || "").replace(/^::ffff:/i, "");
  return net.isIP(ip) ? ip : "";
}
const viaLoopback = (req) => !!(req.socket && isLoopback(req.socket.remoteAddress));

// `tailscale whois --json <ip>` -> { login, device }. No shell (execFile), the IP is validated first so it can never be read as a flag, and the child gets a scrubbed environment.
// env.BYX_WHOIS_STUB (a node script standing in for tailscale) is honoured ONLY when NODE_ENV=test, so a production host cannot be pointed at a fake.
function tailscaleWhois(ip, bin = defaultBin(), env = process.env) {
  if (!net.isIP(String(ip))) throw new Error("not an IP address");
  const stub = env.NODE_ENV === "test" && env.BYX_WHOIS_STUB ? env.BYX_WHOIS_STUB : "";
  const args = ["whois", "--json", String(ip)];
  const out = stub ? execFileSync(process.execPath, [stub, ...args], { timeout: 3000, windowsHide: true, encoding: "utf8", env: { ...scrubEnv(env), ...(env.BYX_TEST_WHOIS ? { BYX_TEST_WHOIS: env.BYX_TEST_WHOIS } : {}) } })
    : execFileSync(bin, args, { timeout: 3000, windowsHide: true, encoding: "utf8", env: scrubEnv(env) });
  const j = JSON.parse(out);
  return { login: String((j.UserProfile && j.UserProfile.LoginName) || "").toLowerCase(), device: shortName(j.Node && (j.Node.ComputedName || j.Node.Name)) };
}

function makeAuth({ logins, devices = [], extraDevices = () => [], whois, log = () => {}, ttlMs = 60 * 1000, failTtlMs = 10 * 1000, now = Date.now }) {
  const L = logins.map((s) => s.trim().toLowerCase()).filter(Boolean);
  const D = devices.map(shortName).filter(Boolean);
  const cache = new Map(); // ip -> { at, who }  (who === null: whois failed)
  const seen = new Set(), said = (k) => { if (seen.has(k)) return false; if (seen.size > 500) seen.clear(); seen.add(k); return true; };
  function who(ip) {
    const c = cache.get(ip);
    if (c && now() - c.at < (c.who ? ttlMs : failTtlMs)) return c.who;
    let w = null; try { w = whois(ip) || null; } catch { w = null; }
    if (w) w = { login: String(w.login || "").toLowerCase(), device: shortName(w.device) };
    if (cache.size > 1000) cache.clear();
    cache.set(ip, { at: now(), who: w });
    return w;
  }
  const verified = new WeakMap();                                  // req -> identity or null: one decision per request
  function identity(req) {
    if (verified.has(req)) return verified.get(req);
    const id = decide(req); verified.set(req, id); return id;
  }
  // The login half (steps 1 and 2): { login, device, ip } or null. The device list is not asked here.
  function verify(req) {
    const h = req.headers;
    const login = String(h["tailscale-user-login"] || "").trim().toLowerCase();
    if (!login || !L.includes(login)) return null;
    if (h["tailscale-funnel-request"] !== undefined) { if (said("funnel|" + login)) log("DENIED " + login + ": the request came through Tailscale Funnel (public internet), not the tailnet"); return null; }
    if (!viaLoopback(req)) { if (said("path|" + login)) log("DENIED " + login + ": identity headers on a connection that is not from the local tailscale serve proxy"); return null; }
    const ip = peerIp(req);
    if (!ip) return null;                                          // no way to tell who is calling
    const w = who(ip);
    if (!w || !w.login || w.login !== login) { if (said("whois|" + login + "|" + ip)) log("DENIED " + login + " (" + ip + "): tailscale whois " + (w ? "says this address belongs to someone else" : "has no answer for this address")); return null; }
    return { login, device: w.device || "", ip };
  }
  const extra = () => { try { return (extraDevices() || []).map(shortName).filter(Boolean); } catch { return []; } };
  function decide(req) {
    const v = verify(req); if (!v) return null;
    const { login, ip } = v, w = { device: v.device };
    const ok = !D.length || D.includes(w.device);
    if (said(login + "|" + w.device + "|" + ok)) log((ok ? "access " : "DENIED ") + login + " via " + (w.device || "unknown device") + " (" + ip + ")");
    return ok ? { login, device: w.device || "unknown", ip } : null;
  }
  // A paired device's routes: the console's identity, or the login half plus a machine pairing added (extraDevices).
  const deviceVerified = new WeakMap();
  function deviceIdentity(req) {
    if (deviceVerified.has(req)) return deviceVerified.get(req);
    let id = identity(req);
    if (!id) { const v = verify(req); id = v && v.device && extra().includes(v.device) ? { login: v.login, device: v.device, ip: v.ip } : null; }
    deviceVerified.set(req, id); return id;
  }
  const authorized = (req) => !!identity(req);
  authorized.identity = identity;
  authorized.deviceIdentity = deviceIdentity;
  const loginVerified = new WeakMap();
  authorized.loginIdentity = (req) => { if (loginVerified.has(req)) return loginVerified.get(req); const v = verify(req); const id = v ? { login: v.login, device: v.device || "unknown", ip: v.ip } : null; loginVerified.set(req, id); return id; };
  return authorized;
}

module.exports = { makeAuth, tailscaleWhois, shortName, peerIp, viaLoopback, LOOPBACK };
