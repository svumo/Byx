#!/usr/bin/env node
// Manage pi-web's second factor from the machine it runs on (over ssh if need be).
//   node totp-setup.js            create a NEW secret as "pending", print it. pi-web stays open as before until you enter the first
//                                 code at /unlock (that switches step-up on). Safe: cannot lock you out.
//   node totp-setup.js status     off / pending / on
//   node totp-setup.js disable    delete the secret (and any pending one): second factor off. This is the lock-out recovery.
//   node totp-setup.js rotate     replace the active secret with a new pending one; the old one stays in force until the first code of the new one
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { b32encode, lockDownFile } = require("./stepup");
const HOME = process.env.USERPROFILE || process.env.HOME;
const FILE = process.env.PI_WEB_TOTP || path.join(HOME, ".pi-web-totp"), PEND = FILE + ".pending";
const cmd = process.argv[2] || "create";
function lockDown(f) { // owner + SYSTEM only (same as the token file); see stepup.js for why it goes by SID
  try { lockDownFile(f); } catch (e) { try { fs.unlinkSync(f); } catch {} console.error("could not restrict permissions on the secret, so it was NOT saved: " + e.message); process.exit(1); }
}
const state = () => (fs.existsSync(FILE) ? (fs.existsSync(PEND) ? "on (a replacement is pending)" : "on") : fs.existsSync(PEND) ? "pending (not enforced yet)" : "off");
if (cmd === "status") { console.log("second factor: " + state()); process.exit(0); }
if (cmd === "disable") { for (const f of [FILE, PEND]) { try { fs.unlinkSync(f); } catch {} } console.log("second factor: off (secret files removed)"); process.exit(0); }
if (cmd === "create" && fs.existsSync(FILE)) { console.error("A second factor is already ON. Use `rotate` to replace it, or `disable` to remove it."); process.exit(1); }
if (cmd !== "create" && cmd !== "rotate") { console.error("usage: node totp-setup.js [create|rotate|status|disable]"); process.exit(1); }
const seed = b32encode(crypto.randomBytes(20));
fs.writeFileSync(PEND, seed + "\n", { mode: 0o600 }); lockDown(PEND);
const label = encodeURIComponent("pi-web:" + (process.env.COMPUTERNAME || "server").toLowerCase());
console.log("New secret saved as pending (nothing is enforced yet).\n");
console.log("1. In your authenticator app add a time-based key (\"enter a setup key\") with:");
console.log("     key:    " + seed.match(/.{1,4}/g).join(" "));
console.log("     name:   pi-web   type: time-based, 6 digits, 30 s (the defaults)");
console.log("   or open this link on the phone that has the app:\n     otpauth://totp/" + label + "?secret=" + seed + "&issuer=pi-web\n");
console.log("2. Open pi-web, you will see the unlock page at /unlock. Type the current code. That switches the second factor on.");
console.log("\nEasier: open the Security page in pi-web (/2fa) for a QR code to scan, and to reset it from your phone.");
console.log("Locked out later? On this machine run:  node totp-setup.js disable");
