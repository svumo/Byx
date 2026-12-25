"use strict";
// Loaded into a server with --require by test/read-only-lists.test.js: it keeps count, in <home>/counted, of how often the shared folder's real path is asked for (once each time the places a Read only
// device is not shown are worked out), and a folder named zqshut cannot be listed, as one the system refuses (macOS privacy settings; chmod would do nothing for root, nor on Windows).
const fs = require("fs"), path = require("path"); let n = 0;
const real = fs.realpathSync.native, list = fs.readdirSync, file = path.join(process.env.HOME, "counted");
fs.realpathSync.native = (p, ...a) => { if (String(p) === process.env.BYX_SHARED) fs.writeFileSync(file, String(++n)); return real(p, ...a); };
fs.readdirSync = (p, ...a) => { if (path.basename(String(p)).startsWith("zqshut")) throw Object.assign(new Error("EPERM"), { code: "EPERM" }); return list(p, ...a); };
