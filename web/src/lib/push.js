// Web push from the page: register the service worker, ask for permission, subscribe with the server's VAPID key and tell the server.
// Needs a secure context (the tailnet HTTPS address).
// `env` exists so the logic can be tested without a browser; the page never passes it.
//
// The console is served at /, so the worker (file /v2/sw.js, built from web/public/sw.js) is registered with scope "/". A worker script may
// only claim a wider scope than its folder when the server sends `Service-Worker-Allowed: /` for that one file (server.js does).
// Earlier builds registered it with scope "/v2/"; migrateOldPush() moves such a device over.
import { postJson, getJson } from "./socket.js";

export const SW_URL = "/v2/sw.js", SW_SCOPE = "/";
const isOldScope = (reg) => { try { return new URL(reg.scope, "http://x").pathname === "/v2/"; } catch { return false; } };

const defaults = () => ({ nav: typeof navigator !== "undefined" ? navigator : null, win: typeof window !== "undefined" ? window : null, post: postJson, get: getJson });

export function pushSupported(env = defaults()) {
  const { nav, win } = env;
  return !!(nav && "serviceWorker" in nav && win && "PushManager" in win && "Notification" in win && win.isSecureContext !== false);
}

// VAPID public key (base64url) -> Uint8Array for PushManager.subscribe
export function keyBytes(b64url) {
  const pad = "=".repeat((4 - (b64url.length % 4)) % 4), raw = atob((b64url + pad).replace(/-/g, "+").replace(/_/g, "/"));
  const out = new Uint8Array(raw.length); for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i); return out;
}

/** -> { ok:true } | { ok:false, error, code } where code is unsupported | denied | server | failed */
export async function enablePush(env = defaults()) {
  if (!pushSupported(env)) return { ok: false, code: "unsupported", error: "this browser or address cannot show notifications (it needs HTTPS)" };
  try {
    const perm = env.win.Notification.permission === "granted" ? "granted" : await env.win.Notification.requestPermission();
    if (perm !== "granted") return { ok: false, code: "denied", error: "notifications are blocked for this site" };
    const k = await env.get("/api/v2/push/key");
    if (!k || !k.ok || !k.publicKey) return { ok: false, code: "server", error: "the server cannot send notifications yet" };
    const reg = await env.nav.serviceWorker.register(SW_URL, { scope: SW_SCOPE });
    await env.nav.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(k.publicKey) });
    const r = await env.post("/api/v2/push/subscribe", { subscription: typeof sub.toJSON === "function" ? sub.toJSON() : sub });
    if (!(r && r.ok)) return { ok: false, code: "server", error: (r && r.error) || "the server refused the subscription" };
    await retireOldScope(env);                                   // only once the new subscription is saved, so a failed attempt leaves the old one working
    return { ok: true };
  } catch (e) { return { ok: false, code: "failed", error: String((e && e.message) || e) }; }
}

/** Drop registrations made at the old /v2/ scope: tell the server to forget their endpoint, unsubscribe, unregister. Never throws. */
async function retireOldScope(env) {
  try {
    const sw = env.nav.serviceWorker; if (typeof sw.getRegistrations !== "function") return 0;
    let n = 0;
    for (const old of (await sw.getRegistrations()).filter(isOldScope)) {
      const sub = await old.pushManager.getSubscription();
      if (sub) { try { await env.post("/api/v2/push/unsubscribe", { endpoint: sub.endpoint }); } catch { /* the server drops dead endpoints itself */ } try { await sub.unsubscribe(); } catch { /* gone anyway */ } }
      await old.unregister(); n++;
    }
    return n;
  } catch { return 0; }
}

/**
 * Boot-time move of a device that had notifications on at the old /v2/ scope: it re-subscribes at scope "/" (permission is already
 * granted, so no prompt) and the old registration is retired. An old registration with no subscription is just dropped.
 * -> { migrated: boolean, dropped?: number }
 */
export async function migrateOldPush(env = defaults()) {
  try {
    if (!pushSupported(env) || typeof env.nav.serviceWorker.getRegistrations !== "function") return { migrated: false };
    const old = (await env.nav.serviceWorker.getRegistrations()).filter(isOldScope);
    if (!old.length) return { migrated: false };
    let had = false; for (const o of old) if (await o.pushManager.getSubscription()) had = true;
    if (had && env.win.Notification.permission === "granted") { const r = await enablePush(env); return { migrated: !!r.ok }; }
    return { migrated: false, dropped: await retireOldScope(env) };
  } catch { return { migrated: false }; }
}

/** The page's registration (scope "/"), or null. */
export const currentRegistration = async (env = defaults()) => (await env.nav.serviceWorker.getRegistration(SW_SCOPE)) || null;

/** A message from the service worker -> the #/route to go to, or "" (only same-origin links that carry a route are followed). */
export function navTarget(data, origin) {
  if (!data || data.type !== "byx:navigate" || typeof data.url !== "string") return "";
  try { const u = new URL(data.url, origin); return u.origin === origin && u.hash.startsWith("#/") ? u.hash : ""; } catch { return ""; }
}

export async function disablePush(env = defaults()) {
  if (!pushSupported(env)) return { ok: true };
  try {
    const reg = await currentRegistration(env);
    const sub = reg && (await reg.pushManager.getSubscription());
    if (sub) { await env.post("/api/v2/push/unsubscribe", { endpoint: sub.endpoint }); await sub.unsubscribe(); }
    await retireOldScope(env);                                   // a leftover /v2/ registration must not keep a device subscribed
    return { ok: true };
  } catch (e) { return { ok: false, error: String((e && e.message) || e) }; }
}
