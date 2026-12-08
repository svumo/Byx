#!/usr/bin/env node
// Manage Byx's second factor from the machine it runs on (over ssh if need be).
//   node server/totp-setup.js            create a NEW secret as "pending", print it. It is NOT enforced yet, and Byx stays CLOSED (no second factor = nobody gets in). The first code is typed on
//                                 the setup page, which only opens on this computer (the address is printed in the Byx console when it starts); that switches the second factor on.
//   node server/totp-setup.js status     off / pending / on
//   node server/totp-setup.js disable    delete the secret (and any pending one): second factor off. This is the lock-out recovery.
//   node server/totp-setup.js rotate     replace the active secret with a new pending one; the old one stays in force until the first code of the new one
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { b32encode } = require("./stepup");
const { writeSecretFile } = require("./secure-file");
const PLAT = require("../src/platform/index.ts");
// BYX_TOTP, else ~/.byx-totp on a Server and <data>/totp on the desktop profile (src/platform/dirs.ts), the file the running engine reads
const OWN = (() => { try { return PLAT.defaultDirs(process.env).own; } catch (e) { console.error("byx: " + e.message); process.exit(1); } })();
const FILE = process.env.BYX_TOTP || OWN.totp, PEND = FILE + ".pending";
const cmd = process.argv[2] || "create";
const state = () => (fs.existsSync(FILE) ? (fs.existsSync(PEND) ? "on (a replacement is pending)" : "on") : fs.existsSync(PEND) ? "pending (not enforced yet)" : "off");
if (cmd === "status") { console.log("second factor: " + state()); process.exit(0); }
if (cmd === "disable") { for (const f of [FILE, PEND]) { try { fs.unlinkSync(f); } catch {} } console.log("second factor: off (secret files removed)"); process.exit(0); }
if (cmd === "create" && fs.existsSync(FILE)) { console.error("A second factor is already ON. Use `rotate` to replace it, or `disable` to remove it."); process.exit(1); }
if (cmd !== "create" && cmd !== "rotate") { console.error("usage: node server/totp-setup.js [create|rotate|status|disable]"); process.exit(1); }
const seed = b32encode(crypto.randomBytes(20));
try { writeSecretFile(PEND, seed + "\n"); } catch (e) { console.error("could not restrict permissions on the secret, so it was NOT saved: " + e.message); process.exit(1); }      // owner + SYSTEM only, set before the seed is written (secure-file.js)
const label = encodeURIComponent("byx:" + (PLAT.hostname() || "server").toLowerCase());      // os.hostname(): COMPUTERNAME on Windows, the host name elsewhere
console.log("New secret saved as pending (nothing is enforced yet; until it is switched on Byx stays closed to everyone).\n");
console.log("1. In your authenticator app add a time-based key (\"enter a setup key\") with:");
console.log("     key:    " + seed.match(/.{1,4}/g).join(" "));
console.log("     name:   Byx   type: time-based, 6 digits, 30 s (the defaults)");
console.log("   or open this link on the phone that has the app:\n     otpauth://totp/" + label + "?secret=" + seed + "&issuer=byx\n");
console.log("2. " + (fs.existsSync(FILE) ? "Open Byx, you will see the unlock page at /unlock. Type the current code. That replaces the old authenticator." : "On THIS computer open the setup address printed in the Byx console (the line that starts SETUP REQUIRED; restart Byx if it has scrolled away) and type the current code. That switches the second factor on. It cannot be done from another device."));
console.log("\nEasier: with Byx running and no secret yet, the setup page itself shows a QR code to scan. Once it is on, the Security page (/2fa) can make a new QR from your phone (it asks for a fresh code first).");
console.log("Locked out later? On this machine run:  node server/totp-setup.js disable");
