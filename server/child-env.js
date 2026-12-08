"use strict";
// The environment Byx hands to the programs it starts (the claude PTY, ssh, Chrome, git, tailscale).
// Byx's own settings and secrets must not leak into them: a terminal runs whatever the model decides to run, and "printenv" there would
// otherwise show where the second-factor files are, the allowed logins, any BYX_/BYX_ switch, and the live browser's per-chat key.
// scrubEnv() copies the environment and drops those names. Callers that NEED a variable in a child (the live browser's key for its own
// terminal, a provider's endpoint and key for its own terminal) add it back AFTER scrubbing, by name, on purpose.
// It is a denylist on purpose: the child still needs PATH, HOME, SSH_AUTH_SOCK, proxy settings and the like.
// What this cannot do: stop a child running as the same OS user from reading Byx's files (see docs/SECURITY-FIXES.md, residual risk).
const DROP = [
  /^BYX_/i,                                          // every Byx / Byx setting (BYX_TOTP, BYX_ALLOWED, BYX_BROWSER_KEY, BYX_ACCOUNTS, ...)
  /^TAILSCALE_/i, /^TS_AUTH/i,                         // the tailscale binary and any auth key the host keeps in its environment
  /TOTP/i, /PASSKEY/i, /SETUP_TOKEN/i, /CSRF/i,        // anything named like a second-factor secret
  /^XPC_SERVICE_NAME$/, /^INVOCATION_ID$/,             // the service markers (launchd's job label, systemd's unit id): a Byx started inside a terminal is not the service
];
const isByxName = (name) => DROP.some((re) => re.test(String(name)));
function scrubEnv(base = process.env) {
  const out = {};
  for (const [k, v] of Object.entries(base || {})) { if (v == null || isByxName(k)) continue; out[k] = String(v); }
  return out;
}
module.exports = { scrubEnv, isByxName };
