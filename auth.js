// Request authorisation for pi-web. It listens on loopback only and is reached through `tailscale serve`, which sets
// Tailscale-User-Login (and X-Forwarded-For = the caller's tailnet IP) after authenticating the peer.
//   1. login must be in `logins`
//   2. if `devices` is non-empty, the caller's DEVICE (looked up with `tailscale whois`) must be in it too. Fails closed.
// Every new (login, device) pair is logged once so you can see what is connecting and decide what to put in `devices`.
const { execFileSync } = require("child_process");

const shortName = (n) => String(n || "").toLowerCase().replace(/\.$/, "").split(".")[0];

function tailscaleWhois(ip, bin) {
  const out = execFileSync(bin, ["whois", "--json", ip], { timeout: 3000, windowsHide: true, encoding: "utf8" });
  const j = JSON.parse(out);
  return { login: String((j.UserProfile && j.UserProfile.LoginName) || "").toLowerCase(), device: shortName(j.Node && (j.Node.ComputedName || j.Node.Name)) };
}

function makeAuth({ logins, devices = [], whois, log = () => {}, ttlMs = 5 * 60 * 1000, now = Date.now }) {
  const L = logins.map((s) => s.trim().toLowerCase()).filter(Boolean);
  const D = devices.map(shortName).filter(Boolean);
  const cache = new Map(); // ip -> { at, who }
  const seen = new Set();
  function who(ip) {
    const c = cache.get(ip);
    if (c && now() - c.at < ttlMs) return c.who;
    let w = null; try { w = whois(ip); } catch { w = null; }
    cache.set(ip, { at: now(), who: w });
    return w;
  }
  return function authorized(req) {
    const login = String(req.headers["tailscale-user-login"] || "").toLowerCase();
    if (!login || !L.includes(login)) return false;
    const ip = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
    if (!D.length) { // device allowlist off: still note which device it was, when we can tell
      if (ip && !seen.has(login + "|" + ip)) { seen.add(login + "|" + ip); const w = who(ip); log("access " + login + " via " + (w ? w.device : "unknown device") + " (" + ip + ")"); }
      return true;
    }
    if (!ip) return false;                      // no way to identify the device: deny
    const w = who(ip);
    if (!w || w.login !== login) return false;  // whois failed, or the IP belongs to someone else: deny
    const ok = D.includes(w.device);
    const k = login + "|" + w.device + "|" + ok; if (!seen.has(k)) { seen.add(k); log((ok ? "access " : "DENIED ") + login + " via " + w.device + " (" + ip + ")"); }
    return ok;
  };
}

module.exports = { makeAuth, tailscaleWhois, shortName };
