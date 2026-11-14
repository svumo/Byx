// The one page served before the second factor is passed. Plain HTML form, no inline script (the CSP forbids it); styled by /design/pages.css.
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
function renderUnlock({ message = "", pending = false, broken = false, passkey = false, totp = true } = {}) {
  const pk = passkey ? '<button type="button" id="pk-login" data-passkey="login">Unlock with a passkey</button>' : "";
  const code = '<form method="post" action="/unlock" autocomplete="off">' +
      '<label for="c">' + (pending ? "Enter the first code from your authenticator app to switch on two-step sign-in" : "Enter the 6-digit code from your authenticator app") + "</label>" +
      '<input id="c" name="code" inputmode="numeric" pattern="[0-9 ]*" maxlength="9" autocomplete="one-time-code"' + (passkey ? "" : " autofocus") + ' required>' +
      '<button type="submit"' + (passkey ? ' class="ghost"' : "") + ">" + (pending ? "Turn on and unlock" : "Unlock") + "</button></form>";
  const body = broken
    ? '<p class="bad">A second-factor secret file is unreadable, so pi-web is locked. Fix or remove it on the server.</p>'
    : pk + (totp || !passkey ? (passkey ? '<p class="or">or</p>' : "") + code : "") +
      (passkey ? '<p id="pk-msg" class="note" hidden></p><script src="/passkey.js"></script>' : "");
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="robots" content="noindex"><title>Unlock pi-web</title><link rel="icon" href="/icon-192.png"><link rel="manifest" href="/manifest.json">' +
    '<script src="/design/theme.js"></script><link rel="stylesheet" href="/design/tokens.css"><link rel="stylesheet" href="/design/pages.css">' +
    '</head><body class="center"><main><h1>pi-web</h1>' + (message ? '<p class="bad" role="alert">' + esc(message) + "</p>" : "") + body + "</main></body></html>";
}
module.exports = { renderUnlock };
