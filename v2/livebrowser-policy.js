"use strict";
// What the live browser may load. Two levels:
//   checkUrl      - a page the agent or the person asks to open: http or https only, no credentials in the address, and nothing that reaches pi-web itself.
//   checkRequest  - every request the page makes (the browser pauses each one and asks): the same host rules, but data:, blob: and about: are fine for a page's own use.
// "Reaching pi-web itself" means: this machine's own tailnet name (*.ts.net) and tailnet addresses (100.64.0.0/10), because `tailscale serve` would attach the
// host's identity to such a request; and this computer's loopback on a port pi-web (or the browser's own debugging port) listens on. Other loopback ports stay
// open on purpose: an agent testing the app it is building needs to reach http://localhost:3000.
// Honest limit: a name that merely resolves to 127.0.0.1 is not caught by the port rule (the browser does not tell us the address it connected to). pi-web's own gate
// still refuses a loopback request that has no tailnet identity and no token, so that is a second wall, not the first.

const MAX_URL = 2000;
const LOOPBACK = /^(localhost|localhost\.localdomain|ip6-localhost|0\.0\.0\.0|\[::1?\]|\[::ffff:7f[0-9a-f]{2}:[0-9a-f]{1,4}\]|127(\.\d{1,3}){3})$/;

function ipv4(host) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  return m ? m.slice(1).map(Number) : null;
}

/** Why this host is off limits, or "" when it is fine. `opts`: { blockedPorts: number[], blockedHosts: string[] (lower case, no port) }. */
function hostRefusal(u, opts = {}) {
  let host = u.hostname.toLowerCase().replace(/\.$/, "");
  const port = Number(u.port || (u.protocol === "https:" ? 443 : 80));
  if (host.endsWith(".ts.net") || host === "ts.net") return "tailnet names (*.ts.net) are not reachable from the live browser";
  if ((opts.blockedHosts || []).includes(host)) return "that address is pi-web's own";
  const v4 = ipv4(host);
  if (v4) {
    if (v4[0] === 100 && v4[1] >= 64 && v4[1] <= 127) return "tailnet addresses (100.64.0.0/10) are not reachable from the live browser";
    if (v4[0] === 169 && v4[1] === 254) return "link-local addresses (169.254.x.x) are not reachable from the live browser";
  }
  if (LOOPBACK.test(host) && (opts.blockedPorts || []).includes(port)) return "that port belongs to pi-web or the browser's own tools";
  return "";
}

function checkUrl(raw, opts = {}) {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return { ok: false, error: "an address is required" };
  if (s.length > MAX_URL) return { ok: false, error: "that address is too long" };
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : "https://" + s); } catch { return { ok: false, error: "that is not a web address" }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: "only http and https addresses can be opened (not " + u.protocol.replace(":", "") + ":)" };
  if (u.username || u.password) return { ok: false, error: "addresses with a user name or password in them are refused" };
  const why = hostRefusal(u, opts);
  if (why) return { ok: false, error: why, blocked: true };
  return { ok: true, url: u.href };
}

function checkRequest(raw, opts = {}) {
  let u; try { u = new URL(String(raw)); } catch { return { ok: false, error: "bad address" }; }
  if (u.protocol === "data:" || u.protocol === "blob:" || u.protocol === "about:" || u.protocol === "chrome-error:" || u.protocol === "ws:" || u.protocol === "wss:") {
    if (u.protocol === "ws:" || u.protocol === "wss:") { const why = hostRefusal(u, opts); return why ? { ok: false, error: why } : { ok: true }; }
    return { ok: true };
  }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: "only http and https" };
  const why = hostRefusal(u, opts);
  return why ? { ok: false, error: why } : { ok: true };
}

module.exports = { checkUrl, checkRequest, hostRefusal, MAX_URL };
