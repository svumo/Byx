"use strict";
// Quick change preview proxy: the preview runs on 127.0.0.1:8650-8669 of THIS machine, so a phone cannot reach it. This serves it through pi-web
// at /api/v2/quick/<id>/preview/..., i.e. behind the same identity and step-up gates as everything else.
//
// The preview is code the model just changed, so it is NOT trusted with pi-web's origin:
//  - every response carries `Content-Security-Policy: sandbox ...` WITHOUT allow-same-origin, so the page gets an opaque origin: it cannot read pi-web's
//    cookies or storage and cannot make credentialed requests to /api/v2 (SameSite=Strict cookies are not sent from an opaque origin);
//  - the preview's own Set-Cookie and CSP headers are dropped; the browser's cookies and auth headers are never sent to it;
//  - GET and HEAD only (build choice): a state-changing request cannot be driven through this route by another site;
//  - the port comes from the change record (resolve), never from the request.
// Limits (build choice, documented in quick.README.md): root-absolute URLs in HTML and CSS are rewritten to the proxy prefix; absolute paths inside JavaScript,
// WebSockets (so no Vite HMR) and storage (opaque origin) do not work. It is a way to LOOK at the change from a phone, not a second app host.
const http = require("http");

const MAX_REWRITE = 5 * 1024 * 1024;
const FORWARD = ["accept", "accept-language", "range", "user-agent"];
const SANDBOX = "sandbox allow-scripts allow-forms allow-popups allow-modals; frame-ancestors 'none'";

function rewriteHtml(s, prefix) { return s.replace(/(\s(?:src|href|action|poster|data-src)\s*=\s*["'])\/(?!\/)/gi, "$1" + prefix + "/"); }
function rewriteCss(s, prefix) { return s.replace(/(url\(\s*["']?)\/(?!\/)/gi, "$1" + prefix + "/").replace(/(@import\s+["'])\/(?!\/)/gi, "$1" + prefix + "/"); }

function createPreviewProxy({ resolve, timeoutMs = 30000, request = http.request }) {
  // handle(req, res, id, rest, search): rest is the part of the path after /preview/ (no leading slash), search is "?..." or "".
  function handle(req, res, id, rest, search) {
    const fail = (code, msg) => { if (res.headersSent) { try { res.end(); } catch { /* gone */ } return; } res.statusCode = code; res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff"); res.end(JSON.stringify({ ok: false, error: msg })); };
    if (req.method !== "GET" && req.method !== "HEAD") { res.setHeader("Allow", "GET, HEAD"); return fail(405, "the preview is view-only here (GET and HEAD)"); }
    const target = resolve(id); if (!target || !Number.isInteger(target.port) || target.port < 1024 || target.port > 65535) return fail(404, "this change has no running preview");
    const prefix = "/api/v2/quick/" + id + "/preview";
    const headers = { host: "127.0.0.1:" + target.port, "accept-encoding": "identity", connection: "close" };
    for (const k of FORWARD) if (req.headers[k]) headers[k] = String(req.headers[k]).slice(0, 500);
    const path = "/" + String(rest || "").replace(/^\/+/, "") + (search || "");
    if (/[\r\n\0]/.test(path)) return fail(400, "bad path");
    const up = request({ host: "127.0.0.1", port: target.port, method: req.method, path, headers, timeout: timeoutMs }, (r) => {
      const type = String(r.headers["content-type"] || ""), isHtml = /^text\/html/i.test(type), isCss = /^text\/css/i.test(type);
      const out = {};
      for (const [k, v] of Object.entries(r.headers)) {
        if (["set-cookie", "set-cookie2", "content-security-policy", "content-security-policy-report-only", "strict-transport-security", "transfer-encoding", "connection", "keep-alive", "x-frame-options", "access-control-allow-origin", "access-control-allow-credentials", "alt-svc"].includes(k)) continue;
        if ((isHtml || isCss) && (k === "content-length" || k === "etag" || k === "last-modified")) continue;
        out[k] = v;
      }
      if (out.location) { const l = String(out.location); out.location = /^\/(?!\/)/.test(l) ? prefix + l : l.startsWith("http://127.0.0.1:" + target.port + "/") ? prefix + l.slice(("http://127.0.0.1:" + target.port).length) : "about:blank#blocked"; }
      out["content-security-policy"] = SANDBOX; out["x-content-type-options"] = "nosniff"; out["cache-control"] = "no-store"; out["referrer-policy"] = "no-referrer";
      if (!(isHtml || isCss) || req.method === "HEAD") { res.writeHead(r.statusCode || 502, out); return r.pipe(res); }
      const chunks = []; let n = 0, over = false;
      r.on("data", (d) => { n += d.length; if (n > MAX_REWRITE) { over = true; r.destroy(); up.destroy(); } else chunks.push(d); });
      r.on("close", () => { if (over) return fail(502, "the preview page is too big to show here"); });
      r.on("end", () => {
        if (over) return;
        const body = (isHtml ? rewriteHtml : rewriteCss)(Buffer.concat(chunks).toString("utf8"), prefix);
        out["content-length"] = Buffer.byteLength(body); res.writeHead(r.statusCode || 502, out); res.end(body);
      });
    });
    up.on("timeout", () => { up.destroy(new Error("timeout")); });
    up.on("error", (e) => fail(/timeout/.test(e.message) ? 504 : 502, /timeout/.test(e.message) ? "the preview did not answer in time" : "the preview is not reachable"));
    res.on("close", () => { try { up.destroy(); } catch { /* done */ } });
    up.end();
  }
  return { handle };
}

module.exports = { createPreviewProxy, rewriteHtml, rewriteCss, SANDBOX };
