// Passkey buttons for the unlock page and the Security page. Plain WebAuthn, no libraries. Served before unlock (it holds no secrets).
(function () {
  "use strict";
  const toBuf = (s) => { s = s.replace(/-/g, "+").replace(/_/g, "/"); while (s.length % 4) s += "="; const b = atob(s), a = new Uint8Array(b.length); for (let i = 0; i < b.length; i++) a[i] = b.charCodeAt(i); return a.buffer; };
  const toB64u = (b) => { let s = ""; for (const x of new Uint8Array(b)) s += String.fromCharCode(x); return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); };
  const say = (t, bad) => { const m = document.getElementById("pk-msg"); if (!m) return; m.textContent = t; m.className = bad ? "bad" : "note"; m.hidden = !t; };
  // The per-session CSRF token (empty before sign-in: signing in with a passkey needs none, registering or removing one does).
  let csrf = "";
  async function token() { if (csrf) return csrf; try { const r = await fetch("/api/stepup", { credentials: "same-origin", cache: "no-store" }); const j = await r.json(); csrf = (j && j.csrf) || ""; } catch { /* the call below fails and says so */ } return csrf; }
  async function post(p, body) {
    await token();
    const r = await fetch(p, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Byx": "1", "X-Csrf-Token": csrf }, body: JSON.stringify(body || {}) });
    let j = {}; try { j = await r.json(); } catch {}
    if (!r.ok || j.ok === false) throw Object.assign(new Error(j.error || "Request failed (" + r.status + ")"), { needsPasskey: j.needsPasskey === true });
    return j;
  }
  const supported = () => !!(window.isSecureContext && window.PublicKeyCredential && navigator.credentials);
  const friendly = (e) => (e && e.name === "NotAllowedError" ? "Cancelled or timed out. Try again." : e && e.name === "InvalidStateError" ? "That passkey is already registered here." : (e && e.message) || String(e));

  async function assertion(o) {
    const cred = await navigator.credentials.get({ publicKey: { challenge: toBuf(o.challenge), rpId: o.rpId, timeout: o.timeout, userVerification: o.userVerification, allowCredentials: o.allowCredentials.map((c) => ({ type: c.type, id: toBuf(c.id) })) } });
    return { id: cred.id, response: { clientDataJSON: toB64u(cred.response.clientDataJSON), authenticatorData: toB64u(cred.response.authenticatorData), signature: toB64u(cred.response.signature) } };
  }
  async function login() {
    await post("/api/passkey/auth", await assertion(await post("/api/passkey/auth-options")));
    location.href = "/";
  }
  // Adding a sign-in method takes a fresh check (gate.js): a code from the authenticator app, or a passkey you already have.
  const confirmEnrol = async () => { say("First confirm with a passkey you already have..."); return assertion(await post("/api/passkey/enrol-options")); };
  async function register() {
    const nameEl = document.getElementById("pk-name"), name = nameEl ? nameEl.value.trim() : "";
    const codeEl = document.getElementById("pk-code"), code = codeEl ? codeEl.value.trim() : "";
    let o;
    try { o = await post("/api/passkey/reg-options", code ? { code } : {}); }
    catch (e) {
      if (!e.needsPasskey) throw e;
      o = await post("/api/passkey/reg-options", { passkey: await confirmEnrol() });
      say("Now save the new passkey...");
    }
    const cred = await navigator.credentials.create({ publicKey: { challenge: toBuf(o.challenge), rp: o.rp, user: { id: toBuf(o.user.id), name: o.user.name, displayName: o.user.displayName }, pubKeyCredParams: o.pubKeyCredParams, timeout: o.timeout, attestation: o.attestation, authenticatorSelection: o.authenticatorSelection, excludeCredentials: o.excludeCredentials.map((c) => ({ type: c.type, id: toBuf(c.id) })) } });
    await post("/api/passkey/register", { id: cred.id, name, response: { clientDataJSON: toB64u(cred.response.clientDataJSON), attestationObject: toB64u(cred.response.attestationObject) } });
    location.reload();
  }
  const armed = new Map();                                          // two taps to remove, no confirm() dialog
  async function remove(btn) {
    const id = btn.dataset.id;
    if (!armed.get(id)) { armed.set(id, setTimeout(() => { armed.delete(id); btn.textContent = "Remove"; }, 4000)); btn.textContent = "Tap again to remove"; return; }
    clearTimeout(armed.get(id)); armed.delete(id);
    // Removing takes the same fresh check as adding (gate.js): the code box, or a passkey you already have.
    const codeEl = document.getElementById("pk-code"), code = codeEl ? codeEl.value.trim() : "";
    try { await post("/api/passkey/remove", code ? { id, code } : { id }); }
    catch (e) { if (!e.needsPasskey) throw e; await post("/api/passkey/remove", { id, passkey: await confirmEnrol() }); }
    location.reload();
  }

  const buttons = [...document.querySelectorAll("[data-passkey]")];
  if (!buttons.length) return;
  // One-line self-check on the Security page: passkey managers (Dashlane, 1Password, Bitwarden...) work by replacing the browser's passkey call,
  // so a function that is no longer "[native code]" means an extension is active on THIS page.
  const add = document.getElementById("pk-add");
  if (add && add.parentNode) {
    let patched = false; try { patched = !/\[native code\]/.test(Function.prototype.toString.call(navigator.credentials.create)); } catch {}
    const env = document.createElement("p"); env.id = "pk-env"; env.className = "fine";
    env.textContent = !window.isSecureContext ? "Check: this page is not secure (open the https address), so passkeys are off."
      : !window.PublicKeyCredential ? "Check: this browser has no passkey support."
      : patched ? "Check: a passkey extension is active on this page (good: it should offer to save the passkey)."
      : "Check: no passkey extension is active on this page, so your browser's own dialog will appear and Dashlane will not be offered. Try a normal (non-private) window, set the Dashlane extension's site access to \"on all sites\", and make sure passkeys are on in Dashlane's settings.";
    add.parentNode.insertBefore(env, add.nextSibling);
  }
  if (!supported()) {
    buttons.forEach((b) => { b.disabled = true; });
    say("Passkeys only work on the secure address (https://" + location.hostname + (location.port && location.port !== "80" ? ":8443" : "") + "), and in a browser or app with passkey support.", true);
  }
  document.addEventListener("submit", async (ev) => {
    const form = ev.target.closest("form[data-enrol]"); if (!form) return;
    ev.preventDefault(); const b = form.querySelector("button"); if (b.disabled) return; b.disabled = true;
    try { form.elements.passkey.value = JSON.stringify(await confirmEnrol()); form.submit(); }
    catch (e) { say(friendly(e), true); b.disabled = false; }
  });
  document.addEventListener("click", async (ev) => {
    const b = ev.target.closest("[data-passkey]"); if (!b || b.disabled) return;
    ev.preventDefault(); const kind = b.dataset.passkey, label = b.textContent; b.disabled = true; say("");
    try { if (kind === "login") { b.textContent = "Waiting for your passkey..."; say("Follow the prompt from your passkey app..."); await login(); } else if (kind === "register") { say("Follow the prompt from your passkey app..."); await register(); } else if (kind === "remove") await remove(b); }
    catch (e) { say(friendly(e), true); } finally { b.disabled = false; if (kind !== "remove") b.textContent = label; }
  });
})();
