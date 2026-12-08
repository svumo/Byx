// The Security page (/2fa): set up, scan, replace the authenticator. Plain HTML + forms, no script (the CSP forbids inline script anyway).
const qrcode = require("../vendor/qrcode-generator");
const { MARK_IMG, byxHtml } = require("./brand-svg");      // an <img>, not inline svg: this page's tests rely on "no <svg unless a QR was just made"
const esc = (s) => String(s).replace(/[&<>"'`]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" }[c]));

// An SVG QR code (white background, black modules, 4-module quiet zone as the spec asks) drawn as ONE path so it stays small and crisp.
function qrSvg(text, px = 240) {
  const q = qrcode(0, "M"); q.addData(String(text)); q.make();
  const n = q.getModuleCount(), m = 4; let d = "";
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += "M" + (c + m) + " " + (r + m) + "h1v1h-1z";
  const s = n + 2 * m;
  return '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + s + " " + s + '" width="' + px + '" height="' + px + '" role="img" aria-label="QR code with the authenticator setup key" shape-rendering="crispEdges"><rect width="' + s + '" height="' + s + '" fill="white"/><path d="' + d + '" fill="black"/></svg>';
}
const otpauthUri = (seed, name) => "otpauth://totp/" + encodeURIComponent("byx:" + name) + "?secret=" + seed + "&issuer=byx&algorithm=SHA1&digits=6&period=30";

// state: "off" | "pending" | "on". seed is present when a pending secret exists (first set-up or a replacement).
function renderTwofa({ state, seed = null, name = "server", message = "", passkeys = [], totpOn = false }) {
  // A new QR (create / reset) needs a fresh code from the current authenticator (SG-5), so that form carries a code box when an authenticator is active.
  // With passkeys and no authenticator it needs a fresh passkey instead: public/passkey.js asks for it and fills the hidden field before the form is sent.
  const byPasskey = !totpOn && passkeys.length > 0;
  const post = (action, label, cls = "") => {
    const enrol = action === "reset" || action === "create";
    return '<form method="post" action="/2fa"' + (enrol && byPasskey ? " data-enrol" : "") + '><input type="hidden" name="action" value="' + action + '">' +
      (enrol && totpOn ? '<label for="c-' + action + '">Fresh code from your current authenticator</label><input id="c-' + action + '" name="code" inputmode="numeric" pattern="[0-9 ]*" maxlength="9" autocomplete="one-time-code" required>' : "") +
      (enrol && byPasskey ? '<input type="hidden" name="passkey" value="">' : "") +
      '<button class="' + cls + '" type="submit">' + esc(label) + "</button></form>";
  };
  let body = "";
  if (seed) {
    const uri = otpauthUri(seed, name), grouped = seed.match(/.{1,4}/g).join(" ");
    body += "<h2>" + (state === "on" ? "Replace your authenticator" : "Set up two-step sign-in") + "</h2>" +
      "<ol><li><b>Scan this</b> with your authenticator app (Google Authenticator, Microsoft Authenticator, Authy, 1Password, ...): add account, scan QR code.</li>" +
      "<li><b>Or on this phone:</b> tap <a class=\"btn\" href=\"" + esc(uri) + "\">Open in authenticator app</a>, or choose \"enter a setup key\" and type the key below.</li>" +
      "<li>Then type the 6-digit code it shows. " + (state === "on" ? "Your current authenticator keeps working until you do." : "That switches it on.") + "</li></ol>" +
      '<div class="qr">' + qrSvg(uri) + "</div>" +
      '<p class="key" aria-label="setup key">' + esc(grouped) + "</p><p class=\"fine\">Time-based, 6 digits, 30 seconds. Treat this key like a password.</p>" +
      '<form method="post" action="/unlock" autocomplete="off"><label for="c">Code from the app</label><input id="c" name="code" inputmode="numeric" pattern="[0-9 ]*" maxlength="9" autocomplete="one-time-code" required><button type="submit">Confirm</button></form>' +
      '<div class="row">' + post("reset", "Make a new QR", "ghost") + post("cancel", "Cancel", "ghost") + "</div>";
  } else if (state === "on") {
    body += "<h2>Two-step sign-in is ON</h2><p>Each device asks for " + (totpOn && passkeys.length ? "a code from your authenticator app or a passkey" : passkeys.length ? "a passkey" : "a code from your authenticator app") + " once every 24 hours.</p>" +
      (totpOn ? "<p>Got a new phone, or lost the app? Make a new QR, scan it, and confirm with the first code. Nothing changes until you confirm.</p>" + post("reset", "Reset the authenticator app / new phone") : "<p>Prefer a code from an authenticator app too?" + (byPasskey ? " You will be asked for one of your passkeys first." : "") + "</p>" + post("create", "Also set up an authenticator app", "ghost"));
  } else {
    body += "<h2>Two-step sign-in is OFF</h2><p>" + byxHtml("Byx") + " stays closed to everyone until it is set up. Setting it up is only possible on the computer that runs " + byxHtml("Byx") + ": open the setup address printed in its console.</p>";
  }
  // Passkeys (Dashlane, Face ID / Touch ID, Windows Hello, a security key): an alternative to the code, or in addition to it.
  const when = (iso) => (iso ? String(iso).slice(0, 10) : "never");
  body += "<h2>Passkeys</h2><p>Use a passkey from Dashlane, your phone's Face ID / fingerprint, Windows Hello or a security key instead of typing a code.</p>" +
    (passkeys.length ? '<ul class="pks">' + passkeys.map((p) => "<li><span><b>" + esc(p.name) + "</b><small>added " + esc(when(p.createdAt)) + " &middot; last used " + esc(when(p.lastUsed)) + '</small></span><button type="button" class="ghost sm" data-passkey="remove" data-id="' + esc(p.id) + '">Remove</button></li>').join("") + "</ul>" : '<p class="fine">No passkeys yet.</p>') +
    // Adding a passkey takes a fresh factor (gate.js): a code from the authenticator, or with the box left empty a passkey you already have (public/passkey.js asks for it).
    (totpOn ? '<label for="pk-code">' + (passkeys.length ? "Fresh code from your authenticator (or leave empty and use a passkey)" : "Fresh code from your current authenticator") + '</label><input id="pk-code" inputmode="numeric" pattern="[0-9 ]*" maxlength="9" autocomplete="one-time-code">'
      : passkeys.length ? '<p class="fine">You will be asked for one of your passkeys first.</p>' : "") +
    '<label for="pk-name">Name (optional, e.g. Dashlane)</label><input id="pk-name" class="sm" maxlength="40" autocomplete="off" placeholder="Dashlane">' +
    '<button type="button" id="pk-add" data-passkey="register">Add a passkey</button><p id="pk-msg" class="note" role="status" hidden></p>' +
    '<p class="fine">Passkeys only work on the secure address (https), not the plain http one. Choose Dashlane when your browser or phone asks where to save it.</p><script src="/passkey.js"></script>';
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">' +
    '<title>Security - Byx</title><link rel="icon" href="/icon-192.png"><link rel="manifest" href="/manifest.json">' +
    '<script src="/design/theme.js"></script><link rel="stylesheet" href="/design/tokens.css"><link rel="stylesheet" href="/design/pages.css"></head><body><main>' + MARK_IMG +
    '<a class="back" href="/">&larr; Back to ' + byxHtml("Byx") + '</a><h1>Security</h1>' + (message ? '<p class="note" role="status">' + byxHtml(esc(message)) + "</p>" : "") + body + "</main></body></html>";
}
// The first-run setup page (gate.js /setup, loopback only). state: "pending" (QR, key and the first-code form; `token` is sent back as a hidden field), "done", or "closed" (message only).
// Laid out as one card with a three-step header (Scan, Enter code, Done). All styling is in design/pages.css under body.setup (tokens only, no inline style).
function renderSetup({ state = "closed", seed = null, name = "server", token = "", message = "", next = "" }) {
  const step = state === "done" ? 3 : state === "pending" && seed ? 1 : 0;      // 0 = no step header (closed / error)
  const steps = ["Scan", "Enter code", "Done"];
  const header = step
    ? '<ol class="steps" aria-label="Setup progress">' + steps.map((label, i) => {
      const n = i + 1, cls = n < step || step === 3 ? "done" : n === step ? "now" : "";
      return '<li class="' + cls + '"' + (n === step || (step === 3 && n === 3) ? ' aria-current="step"' : "") + '><span class="dot">' + (cls === "done" || (step === 3 && n === 3) ? "&#10003;" : n) + "</span><span>" + label + "</span></li>";
    }).join("") + "</ol>"
    : "";
  let body = "";
  if (state === "pending" && seed) {
    const uri = otpauthUri(seed, name), grouped = seed.match(/.{1,4}/g).join(" ");
    body = "<h2>Turn on two-step sign-in</h2>" +
      "<p class=\"lead\">" + byxHtml("Byx") + " stays closed to everyone until this is done. It only works from this computer.</p>" +
      '<section class="panel"><h3><span class="num">1</span>Scan with your authenticator app</h3>' +
      '<p class="fine left">Google Authenticator, Microsoft Authenticator, Authy, 1Password, ... Add account, then scan.</p>' +
      '<div class="qr">' + qrSvg(uri) + "</div>" +
      '<p class="fine">Cannot scan? Choose &ldquo;enter a setup key&rdquo; and type this:</p>' +
      '<p class="key" aria-label="setup key">' + esc(grouped) + '</p><p class="fine">Time-based, 6 digits, 30 seconds. Treat this key like a password.</p></section>' +
      '<section class="panel"><h3><span class="num">2</span>Type the 6-digit code it shows</h3>' +
      '<form method="post" action="/setup" autocomplete="off"><input type="hidden" name="token" value="' + esc(token) + '"><label for="c" class="sr">Code from the app</label>' +
      '<input id="c" name="code" inputmode="numeric" pattern="[0-9 ]*" maxlength="9" placeholder="000 000" autocomplete="one-time-code" autofocus required><button type="submit">Turn on</button></form></section>';
  } else if (state === "done") {
    body = '<div class="success" aria-hidden="true">&#10003;</div><h2 class="center-text">Two-step sign-in is ON</h2>' +
      "<p class=\"lead center-text\">Now open " + byxHtml("Byx") + " from your phone or another computer on your tailnet. It will ask for a new code. The one you just used cannot be used twice, so wait for the next one.</p>";
    // `next` is the https address Byx is reached at (gate.js builds it from BYX_HTTPS_ORIGIN or the tailnet host name); only an https URL is ever used.
    if (/^https:\/\/[^\s"'<>]+$/.test(next)) body += '<p class="center-text"><a class="btn wide" href="' + esc(next) + '">Open ' + byxHtml("Byx") + '</a></p><p class="fine">Taking you there in a few seconds. If it does not open, publish Byx with the <code>tailscale serve</code> line printed in the console first.</p>';
    else next = "";
  }
  const refresh = state === "done" && next ? '<meta http-equiv="refresh" content="6;url=' + esc(next) + '">' : "";
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex">' + refresh +
    '<title>Set up Byx</title><link rel="icon" href="/icon-192.png"><script src="/design/theme.js"></script><link rel="stylesheet" href="/design/tokens.css"><link rel="stylesheet" href="/design/pages.css"></head><body class="setup"><main>' +
    '<header class="brand">' + MARK_IMG + '<div><h1>' + byxHtml("Byx") + '</h1><p class="eyebrow">First-time setup</p></div></header>' +
    '<div class="card">' + header + (message ? '<p class="note" role="status">' + byxHtml(esc(message)) + "</p>" : "") + body + "</div></main></body></html>";
}
module.exports = { renderTwofa, renderSetup, qrSvg, otpauthUri };
