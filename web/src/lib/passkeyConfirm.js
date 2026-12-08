// A passkey as a fresh confirmation in the console (approving a Byx Desktop's link: ui/security.js; the server side is stepup.js confirmPasskey). Plain WebAuthn,
// the same shapes as public/passkey.js: the server's options come as base64url text, the browser wants ArrayBuffers, and the answer goes back as base64url.

/** base64url text -> ArrayBuffer. @param {string} s */
export function toBuf(s) {
  let t = String(s || "").replace(/-/g, "+").replace(/_/g, "/"); while (t.length % 4) t += "=";
  const b = atob(t), a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a.buffer;
}
/** ArrayBuffer -> base64url text. @param {ArrayBuffer | ArrayBufferView} buf */
export function toB64u(buf) {
  const u = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(/** @type {ArrayBufferView} */ (buf).buffer, /** @type {ArrayBufferView} */ (buf).byteOffset, /** @type {ArrayBufferView} */ (buf).byteLength);
  let s = ""; for (const x of u) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
/**
 * The server's options (approve-options) as navigator.credentials.get wants them. userVerification is always "required": the server refuses an assertion without it.
 * @param {{ challenge: string, rpId?: string, timeout?: number, allowCredentials?: { type: string, id: string }[] }} o
 */
export function getOptions(o) {
  return { challenge: toBuf(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: "required", allowCredentials: (o.allowCredentials || []).map((c) => ({ type: c.type || "public-key", id: toBuf(c.id) })) };
}
/** The browser's assertion as the server's JSON. @param {any} cred */
export const assertionJson = (cred) => ({ id: cred.id, response: { clientDataJSON: toB64u(cred.response.clientDataJSON), authenticatorData: toB64u(cred.response.authenticatorData), signature: toB64u(cred.response.signature) } });
/** Can this page ask for a passkey at all (a secure page with WebAuthn)? */
export const passkeySupported = () => typeof window !== "undefined" && !!(window.isSecureContext && window.PublicKeyCredential && navigator.credentials);
/** The words for a browser refusal. @param {any} e */
export const passkeyError = (e) => (e && e.name === "NotAllowedError" ? "The passkey was cancelled or timed out. Try again." : (e && e.message) || "The passkey did not work.");
