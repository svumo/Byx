"use strict";
// SG-7 / SG-10: "may Byx (or the browser Byx runs) connect to this address?" in ONE place. The live browser (v2/livebrowser-policy.js) and the custom-provider endpoints
// (v2/custom-providers.js) both ask here, so there is one list of forbidden addresses.
//
// Forbidden: loopback (127/8, ::1), the unspecified address (0.0.0.0/8, ::), private ranges (10/8, 172.16/12, 192.168/16), link-local (169.254/16, fe80::/10, which holds cloud metadata),
// the tailnet and carrier-grade NAT range (100.64/10), unique-local IPv6 (fc00::/7), site-local, multicast and reserved addresses, IPv4 written inside IPv6 (::ffff:a.b.c.d, ::a.b.c.d,
// 64:ff9b::/96, 6to4), IPv4 written in the odd ways a browser still accepts (decimal 2130706433, hex 0x7f.1, octal 0177.0.0.1, short 127.1), and the names that mean "this machine or this
// network" (localhost, *.localhost, *.local, *.internal, *.lan, *.home.arpa, *.ts.net ...). A name that is none of those is looked up (DNS) and EVERY address it answers must be allowed.
//
//   literalReason(host, opts)           "" or why, without DNS (an IP in any spelling, or a forbidden name)
//   await inspectHost(host, opts)       { reason, addresses }: literalReason, then DNS, every answer checked
//   addressReason(ip, opts)             for an address the browser reports it connected to ("[::1]", "10.0.0.5")
//   opts: { allowLoopback (opt-in: only 127/8, ::1 and localhost may pass; every other range stays forbidden), lookup (async (host) => [{address}]), now, cacheMs }
const dns = require("dns");

// ---- IPv4: every spelling inet_aton accepts. Returns [a, b, c, d] or null.
function parseIPv4(host) {
  const parts = String(host).split(".");
  if (parts.length < 1 || parts.length > 4) return null;
  const vals = [];
  for (const p of parts) {
    let v;
    if (/^0x[0-9a-f]+$/i.test(p)) v = BigInt(p);
    else if (/^0[0-7]*$/.test(p)) v = p === "0" ? 0n : BigInt("0o" + p.slice(1) || "0");
    else if (/^[1-9][0-9]*$/.test(p)) v = BigInt(p);
    else return null;
    vals.push(v);
  }
  let n = 0n; const last = vals.length - 1;
  for (let i = 0; i < last; i++) { if (vals[i] > 255n) return null; n = (n << 8n) | vals[i]; }
  if (vals[last] >= 1n << BigInt(8 * (4 - last))) return null;
  n = (n << BigInt(8 * (4 - last))) | vals[last];
  return [Number((n >> 24n) & 255n), Number((n >> 16n) & 255n), Number((n >> 8n) & 255n), Number(n & 255n)];
}

// ---- IPv6 (brackets and a zone id are dropped). Returns eight 16-bit numbers or null.
function parseIPv6(host) {
  let s = String(host).replace(/^\[|\]$/g, "").replace(/%.*$/, "").toLowerCase();
  if (!s.includes(":")) return null;
  const tail = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) { const v4 = parseIPv4(tail[1]); if (!v4 || tail[1].split(".").length !== 4) return null; s = s.slice(0, -tail[1].length) + ((v4[0] << 8) | v4[1]).toString(16) + ":" + ((v4[2] << 8) | v4[3]).toString(16); }
  const halves = s.split("::"); if (halves.length > 2) return null;
  const groups = (t) => (t === "" ? [] : t.split(":"));
  const head = groups(halves[0]), rest = halves.length === 2 ? groups(halves[1]) : [];
  if (halves.length === 1 && head.length !== 8) return null;
  if (halves.length === 2 && head.length + rest.length > 7) return null;
  const all = halves.length === 1 ? head : [...head, ...Array(8 - head.length - rest.length).fill("0"), ...rest];
  if (all.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return all.map((g) => parseInt(g, 16));
}

const isLoopbackV4 = (b) => b[0] === 127;
function v4Reason(b, o) {
  const [a, c] = b;
  if (a === 127) return o.allowLoopback ? "" : "loopback addresses (127.x.x.x) are this computer itself";
  if (a === 0) return "the unspecified address (0.x.x.x) is this computer itself";
  if (a === 10) return "private addresses (10.x.x.x) are your own network";
  if (a === 100 && c >= 64 && c <= 127) return "tailnet / carrier-grade NAT addresses (100.64.0.0/10) are your own network";
  if (a === 169 && c === 254) return "link-local addresses (169.254.x.x, including cloud metadata) are not reachable";
  if (a === 172 && c >= 16 && c <= 31) return "private addresses (172.16.0.0/12) are your own network";
  if (a === 192 && c === 168) return "private addresses (192.168.x.x) are your own network";
  if (a === 192 && c === 0 && b[2] === 0) return "reserved addresses (192.0.0.0/24) are not reachable";
  if (a === 198 && (c === 18 || c === 19)) return "benchmark addresses (198.18.0.0/15) are not reachable";
  if (a >= 224) return "multicast and reserved addresses (224.0.0.0 and up) are not reachable";
  return "";
}
function v6Reason(w, o) {
  const v4 = (x, y) => [x >> 8, x & 255, y >> 8, y & 255];
  if (w.every((x) => x === 0)) return "the unspecified address (::) is this computer itself";
  if (w.slice(0, 7).every((x) => x === 0) && w[7] === 1) return o.allowLoopback ? "" : "the loopback address (::1) is this computer itself";
  if (w.slice(0, 5).every((x) => x === 0) && (w[5] === 0xffff || w[5] === 0)) return v4Reason(v4(w[6], w[7]), o) || "";             // ::ffff:a.b.c.d and ::a.b.c.d
  if (w[0] === 0x64 && w[1] === 0xff9b && w.slice(2, 6).every((x) => x === 0)) return v4Reason(v4(w[6], w[7]), o) || "";            // NAT64
  if (w[0] === 0x2002) return v4Reason(v4(w[1], w[2]), o) || "";                                                                    // 6to4
  if (w[0] === 0x2001 && w[1] === 0) return "Teredo tunnel addresses are not reachable";
  if ((w[0] & 0xfe00) === 0xfc00) return "unique-local addresses (fc00::/7) are your own network";
  if ((w[0] & 0xffc0) === 0xfe80) return "link-local addresses (fe80::/10) are not reachable";
  if ((w[0] & 0xffc0) === 0xfec0) return "site-local addresses (fec0::/10) are not reachable";
  if ((w[0] & 0xff00) === 0xff00) return "multicast addresses are not reachable";
  return "";
}

/** Why an IP (any spelling) is forbidden, "" when it is a public address, null when the text is not an IP at all. */
function ipReason(text, opts = {}) {
  const s = String(text).trim();
  const w = s.includes(":") ? parseIPv6(s) : null; if (w) return v6Reason(w, opts);
  if (s.includes(":")) return "that is not a valid address";
  const b = parseIPv4(s); return b ? v4Reason(b, opts) : null;
}
const addressReason = (ip, opts = {}) => { const r = ipReason(ip, opts); return r === null ? "that is not an address" : r; };

const LOCAL_NAMES = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|private|home\.arpa|ts\.net)$/;
const LOCAL_EXACT = new Set(["ip6-localhost", "ip6-loopback", "instance-data", "metadata"]);
/** Without DNS: "" or why. Accepts a URL hostname (brackets included). */
function literalReason(host, opts = {}) {
  const h = String(host || "").trim().toLowerCase().replace(/\.+$/, "");
  if (!h) return "there is no host in that address";
  const ip = ipReason(h, opts); if (ip !== null) return ip;
  if (/^[0-9.x]+$/i.test(h) || /^0x[0-9a-f]+$/i.test(h)) return "that is a number written in a form that is not a public address";      // 1.2.3.4.5, 0xZZ, ...: no valid spelling, so refuse
  if (h === "localhost" || h.endsWith(".localhost")) return opts.allowLoopback ? "" : "localhost is this computer itself";
  if (/(^|\.)ts\.net$/.test(h)) return "tailnet names (*.ts.net) are your own network";
  if (LOCAL_EXACT.has(h) || LOCAL_NAMES.test(h)) return "names that mean this computer or your own network (" + (LOCAL_NAMES.exec(h) || [h])[0].replace(/^\./, "") + ") are not reachable";
  return "";
}

const sysLookup = async (host) => dns.promises.lookup(host, { all: true, verbatim: true });
const cache = new Map();      // host -> { at, out }: a page makes many requests to the same few hosts
/** literalReason, then DNS. Fails closed: a name that does not resolve, or that has even one forbidden answer, is refused. */
async function inspectHost(host, opts = {}) {
  const lit = literalReason(host, opts); if (lit) return { reason: lit, addresses: [] };
  const h = String(host).trim().toLowerCase().replace(/\.+$/, "").replace(/^\[|\]$/g, "");
  if (ipReason(h, opts) !== null) return { reason: "", addresses: [h] };      // an allowed IP literal needs no lookup
  const now = (opts.now || Date.now)(), ttl = opts.cacheMs == null ? 10000 : opts.cacheMs;
  const key = h + "|" + !!opts.allowLoopback, hit = opts.lookup ? null : cache.get(key);
  if (hit && now - hit.at < ttl) return hit.out;
  let list; try { list = await (opts.lookup || sysLookup)(h); } catch { return { reason: "that name could not be looked up", addresses: [] }; }
  const addrs = (Array.isArray(list) ? list : [list]).map((x) => (x && x.address) || "").filter(Boolean);
  if (!addrs.length) return { reason: "that name has no address", addresses: [] };
  let out = { reason: "", addresses: addrs };
  for (const a of addrs) { const r = ipReason(a, opts); if (r === null) { out = { reason: "that name answered with something that is not an address", addresses: addrs }; break; } if (r) { out = { reason: h + " points at a forbidden address: " + r, addresses: addrs }; break; } }
  if (!opts.lookup) { if (cache.size > 500) cache.clear(); cache.set(key, { at: now, out }); }
  return out;
}

module.exports = { parseIPv4, parseIPv6, ipReason, addressReason, literalReason, inspectHost, isLoopbackV4 };
