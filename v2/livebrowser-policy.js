"use strict";
// What the live browser may load (SG-7). Every address is judged by the shared netguard.js:
//   checkUrl / checkUrlAsync          a page the agent or the person asks to open: http or https only, no credentials in the address, and a host that is a PUBLIC address.
//   checkRequest / checkRequestAsync  every request the page makes (the browser pauses each one and asks, and that includes every hop of a redirect, because a redirect is a new request):
//                                     the same host rules, but data:, blob: and about: are fine for a page's own use.
// The Async versions also RESOLVE the name (DNS) and refuse it when any answer is a loopback, private, link-local, tailnet (100.64/10), unique-local or IPv4-mapped-private address.
// The sync versions refuse everything that can be seen without DNS (an IP in any spelling, localhost, *.local, *.internal, *.ts.net ...) and are used by tests and as the first gate.
// Also refused: chrome:, file:, devtools:, view-source:, javascript:, ftp:, chrome-extension: and every other scheme; the browser's own remote-debugging port; Byx's own port and
// its https name (opts.blockedPorts / opts.blockedHosts).
// Opt-in (BYX_BROWSER_ALLOW_LOCALHOST=1 on the host, opts.allowLoopback): this computer's own loopback may be opened, so an agent can test the app it is building on localhost:3000. Only loopback
// is opened; private, link-local and tailnet ranges stay forbidden, and so do Byx's port and the debugging port.
// Honest limit: DNS can answer differently when the browser asks than when we did (rebinding). Chrome reports the address it really connected to, and livebrowser.js checks that too
// (remoteAddressRefusal) and drops the page, but the request itself has already been sent by then.
const NET = require("../server/netguard");

const MAX_URL = 2000;

const portOf = (u) => Number(u.port || (u.protocol === "https:" || u.protocol === "wss:" ? 443 : 80));
const isLoopbackHost = (host) => { const r = NET.literalReason(host, { allowLoopback: true }), strict = NET.literalReason(host, {}); return !r && !!strict && /this computer itself/.test(strict); };

/** Why this host is off limits (no DNS), or "" when it is fine so far. `opts`: { allowLoopback, blockedPorts: number[], blockedHosts: string[] (lower case, no port) }. */
function hostRefusal(u, opts = {}) {
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  if ((opts.blockedHosts || []).includes(host)) return "that address is Byx's own";
  const why = NET.literalReason(host, { allowLoopback: !!opts.allowLoopback });
  if (why) return why.includes("not reachable") || why.includes("your own network") || why.includes("this computer") ? "that address is not reachable from the live browser (" + why + ")" : why;
  if ((opts.blockedPorts || []).includes(portOf(u)) && isLoopbackHost(host)) return "that port belongs to Byx or the browser's own tools";
  return "";
}

function parse(raw) {
  const s = typeof raw === "string" ? raw.trim() : "";
  if (!s) return { error: "an address is required" };
  if (s.length > MAX_URL) return { error: "that address is too long" };
  let u;
  try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : "https://" + s); } catch { return { error: "that is not a web address" }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { error: "only http and https addresses can be opened (not " + u.protocol.replace(":", "") + ":)" };
  if (u.username || u.password) return { error: "addresses with a user name or password in them are refused" };
  return { u };
}

function checkUrl(raw, opts = {}) {
  const p = parse(raw); if (p.error) return { ok: false, error: p.error };
  const why = hostRefusal(p.u, opts);
  if (why) return { ok: false, error: why, blocked: true };
  return { ok: true, url: p.u.href };
}

// After DNS: every address the name answers must be allowed, and a loopback answer may not be on a protected port.
async function resolvedRefusal(u, opts) {
  const host = u.hostname.toLowerCase().replace(/\.$/, "");
  const r = await NET.inspectHost(host, { allowLoopback: !!opts.allowLoopback, lookup: opts.lookup, now: opts.now, cacheMs: opts.cacheMs });
  if (r.reason) return "that address is not reachable from the live browser (" + r.reason + ")";
  if ((opts.blockedPorts || []).includes(portOf(u)) && r.addresses.some((a) => NET.ipReason(a, {}) && /this computer itself/.test(NET.ipReason(a, {})))) return "that port belongs to Byx or the browser's own tools";
  return "";
}

async function checkUrlAsync(raw, opts = {}) {
  const c = checkUrl(raw, opts); if (!c.ok) return c;
  const why = await resolvedRefusal(new URL(c.url), opts);
  return why ? { ok: false, error: why, blocked: true } : c;
}

const PAGE_OWN = new Set(["data:", "blob:", "about:", "chrome-error:"]);
function checkRequest(raw, opts = {}) {
  let u; try { u = new URL(String(raw)); } catch { return { ok: false, error: "bad address" }; }
  if (PAGE_OWN.has(u.protocol)) return { ok: true };
  if (u.protocol === "ws:" || u.protocol === "wss:") { const why = hostRefusal(u, opts); return why ? { ok: false, error: why } : { ok: true }; }
  if (u.protocol !== "http:" && u.protocol !== "https:") return { ok: false, error: "only http and https" };
  if (u.username || u.password) return { ok: false, error: "addresses with a user name or password in them are refused" };
  const why = hostRefusal(u, opts);
  return why ? { ok: false, error: why } : { ok: true };
}
async function checkRequestAsync(raw, opts = {}) {
  const c = checkRequest(raw, opts); if (!c.ok || PAGE_OWN.has(new URL(String(raw)).protocol)) return c;
  const why = await resolvedRefusal(new URL(String(raw)), opts);
  return why ? { ok: false, error: why } : { ok: true };
}

/** The address Chrome says it really connected to (Network.responseReceived.response.remoteIPAddress). "" = fine or unknown (cached / data: responses carry none). */
function remoteAddressRefusal(ip, opts = {}, port = 0) {
  if (!ip) return "";
  const r = NET.addressReason(ip, { allowLoopback: !!opts.allowLoopback });
  if (r) return r;
  if (port && (opts.blockedPorts || []).includes(Number(port)) && /this computer itself/.test(NET.addressReason(ip, {}))) return "that port belongs to Byx or the browser's own tools";
  return "";
}

/** The address of the PAGE ITSELF (the top frame) after a navigation: only http(s), about:, a blob: of one, and Chrome's own error page. chrome:, file:, devtools:, view-source:,
 *  chrome-extension:, javascript: and data: are never left showing (livebrowser.js sends the browser back to about:blank). "" = fine. */
function topFrameRefusal(url) {
  const s = String(url || ""); if (!s) return "";
  let u; try { u = new URL(s); } catch { return "an address Chrome would not parse"; }
  if (u.protocol === "http:" || u.protocol === "https:" || u.protocol === "about:" || u.protocol === "chrome-error:" || (u.protocol === "blob:" && /^blob:https?:/i.test(s))) return "";
  return "the page moved to a " + u.protocol.replace(":", "") + ": address";
}

/** The handler for Fetch.requestPaused. Every paused request (first request, every redirect hop, every sub-resource, every frame) is judged here; anything that throws is refused.
 *  send(method, params) talks to Chrome; onBlock(url, why) is told about each refusal. */
function createRequestGuard({ opts, send, onBlock = () => {} }) {
  return async function onPaused(p) {
    const url = p && p.request && p.request.url, requestId = p && p.requestId;
    let r; try { r = await checkRequestAsync(url, typeof opts === "function" ? opts() : opts); } catch (e) { r = { ok: false, error: "could not check the address" }; }
    if (r.ok) return send("Fetch.continueRequest", { requestId });
    try { onBlock(url, r.error); } catch { /* a listener must not stop the refusal */ }
    return send("Fetch.failRequest", { requestId, errorReason: "BlockedByClient" });
  };
}

module.exports = { checkUrl, checkUrlAsync, checkRequest, checkRequestAsync, hostRefusal, remoteAddressRefusal, topFrameRefusal, createRequestGuard, MAX_URL };
