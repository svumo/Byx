"use strict";
// Which Claude account each chat runs on. The pi extension's /acc command writes ONE global file (~/.pi/agent/account.json), which is wrong as soon as two chats
// run on different accounts at once. pi-web therefore remembers the account itself, per chat: the account picked when the chat was created, or typed with
// `/acc <name>` later, is kept on the session and (once the chat has a session file) saved by that file so it survives a restart and a resume.
// Chats from before this existed, and chats nobody ever switched, have no entry: the caller then falls back to the global file and marks it "not known".
const fs = require("fs"), path = require("path");

const clean = (a) => String(a == null ? "" : a).replace(/[^\w.-]/g, "").slice(0, 20);
// "/acc spare" (nothing else on the line). Returns the cleaned account, or "" when the text is not an account switch.
const parseSwitch = (text) => { const m = /^\/acc[ \t]+([\w.-]{1,20})[ \t]*$/.exec(String(text || "")); return m ? clean(m[1]) : ""; };

function createSessionAccounts({ file, log = () => {} }) {
  let map = {};
  try { const j = JSON.parse(fs.readFileSync(file, "utf8")); if (j && typeof j === "object" && !Array.isArray(j)) for (const [k, v] of Object.entries(j)) if (clean(v)) map[String(k)] = clean(v); } catch { /* none yet */ }
  const save = () => { try { fs.mkdirSync(path.dirname(file), { recursive: true }); const tmp = file + "." + process.pid + ".tmp"; fs.writeFileSync(tmp, JSON.stringify(map)); fs.renameSync(tmp, file); } catch (e) { log("session accounts: could not save: " + e.message); } };
  return {
    // Set on a session object `s` ({ file?, account? }). Returns true when it changed.
    set(s, account) {
      const a = clean(account); if (!a || !s) return false;
      const changed = s.account !== a; s.account = a;
      if (s.file && map[s.file] !== a) { map[s.file] = a; save(); }
      return changed;
    },
    // A resumed chat gets its saved account back.
    restore(s) { if (s && s.file && !s.account && map[s.file]) s.account = map[s.file]; return s && s.account || ""; },
    // The chat's session file became known: save what we already learned.
    fileKnown(s) { if (s && s.file && s.account && map[s.file] !== s.account) { map[s.file] = s.account; save(); } },
    get: (file2) => map[file2] || "",
    _map: () => ({ ...map }),
  };
}

module.exports = { createSessionAccounts, parseSwitch, clean };
