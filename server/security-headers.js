"use strict";
// Security headers for EVERY response (server.js calls applySecurityHeaders first thing, before the gate), so a refusal, a redirect, a JSON answer and a page all carry them.
// A handler that needs something different (a page with its own CSP) sets the header again afterwards; setHeader replaces.
//   X-Content-Type-Options: nosniff              the browser may not guess a type
//   X-Frame-Options: DENY + frame-ancestors      nobody can frame the console (clickjacking)
//   Referrer-Policy: no-referrer                 the console's address never leaves in a Referer header
//   Cache-Control: no-store                      nothing here is cached by the browser or a proxy (API answers and pages alike)
//   Content-Security-Policy                      the default is "nothing may load" (API answers, errors); the console and pages set their own below
//   Cross-Origin-Opener-Policy / Resource-Policy same-origin
//   Permissions-Policy                           no camera, location, payment or USB for the console; the microphone for this origin only (voice input, web/src/ui/voiceButton.js)
//   Strict-Transport-Security                    only when the request came in over https (tailscale serve sets X-Forwarded-Proto)
//   applyCors                                    Access-Control-Allow-Origin for the Tauri app origin the gate allowed: the desktop profile's own UI, and on a Server a paired
//                                                Byx Desktop's requests only (gate.js checkDevice); a Server's console gets none
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
// The console. Scripts and styles are this origin only (no inline script, no eval); inline STYLE is allowed because the console sets style attributes. connect-src names this host's websockets
// explicitly (older Safari does not count ws:// as 'self').
const appCsp = (host) => "default-src 'self'; style-src 'self' 'unsafe-inline'; font-src 'self'; script-src 'self'; connect-src 'self'" + (/^[A-Za-z0-9.-]+(:\d{1,5})?$/.test(String(host || "")) ? " ws://" + host + " wss://" + host : "") +
  "; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'; object-src 'none'";
function applySecurityHeaders(req, res) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Security-Policy", API_CSP);
  res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
  res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(self), geolocation=(), payment=(), usb=()");
  if (String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim() === "https") res.setHeader("Strict-Transport-Security", "max-age=31536000");
}
// CORS, for Byx Desktop: the desktop engine's own UI (gate.js createLocalGate) runs on the Tauri app origin, which is cross-origin to http://127.0.0.1:<port>.
// The gate has already checked that `origin` is one of the app's own origins (local-auth.js). A Server calls it only for a paired Byx Desktop's requests from a Tauri origin
// (gate.js checkDevice: its preflight, its device routes and its token requests, with Authorization in Allow-Headers); the console never gets a CORS header.
// No credentials (no cookies on the desktop profile): the secret travels in X-Byx-Launch, which is why it has to be listed in Allow-Headers.
// Allow-Headers defaults to every header the console's transport sends (web/src/lib/transport.js and its callers); no Expose-Headers, the console reads no response header.
// privateNetwork: the webview's page is not on 127.0.0.1, so a Chromium webview (WebView2) may ask first whether a page may reach the local network (Private Network Access,
// "Access-Control-Request-Private-Network: true"); the app origin, already checked, is told yes. Nobody else ever gets a CORS header.
const CORS_HEADERS = "X-Byx-Launch, X-Byx, X-Csrf-Token, Content-Type";
function applyCors(res, origin, { preflight = false, privateNetwork = false, headers = CORS_HEADERS, methods = "GET, POST" } = {}) {
  res.setHeader("Access-Control-Allow-Origin", origin);
  res.setHeader("Vary", "Origin");
  if (preflight) { res.setHeader("Access-Control-Allow-Methods", methods); res.setHeader("Access-Control-Allow-Headers", headers); res.setHeader("Access-Control-Max-Age", "600"); }
  if (preflight && privateNetwork) res.setHeader("Access-Control-Allow-Private-Network", "true");
}
module.exports = { applySecurityHeaders, appCsp, API_CSP, applyCors, CORS_HEADERS };
