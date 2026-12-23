"use strict";
// Starting a Claude Code chat from an HTTP request: check the account, create the terminal, and once claude is ready type the first message in.
// Two doors use it (server.js): the host's own POST /api/new and the console's POST /api/terminals/new. Each door still decides its own folder rule and
// its own reply shape; this is the part they shared. (The console's v2 "new chat" in v2/terminal-bridge.js opCreate is a bigger operation on purpose:
// it also owns attachments, images, worktrees and undo, so it is not folded in here.)
//   const CHAT = createChatStarter({ terms, creatable, defaultAccount, log });      creatable: the accounts a chat may start on, a list or a function read on each start
//   CHAT.start({ cwd, name, model, permissionMode, account, message }) -> the terminal; throws { code: "unknown_account" } or what terminals.create throws
//   CHAT.MESSAGE_MAX            characters of first message kept
const MESSAGE_MAX = 100000;

function createChatStarter({ terms, creatable, defaultAccount = () => "", log = () => {} }) {
  function start({ cwd, name, model, permissionMode = "default", account, message, source = "ui" }) {
    const acct = account ? String(account) : defaultAccount() || "";
    const allowed = typeof creatable === "function" ? creatable() : creatable;
    if (acct && !allowed.includes(acct)) throw Object.assign(new Error("unknown account"), { code: "unknown_account" });
    const t = terms.create({ cwd, name, model, permissionMode, account: acct, source });
    const first = typeof message === "string" ? message.slice(0, MESSAGE_MAX) : "";
    if (first.trim()) {                                           // trust dialog etc. are handled by waitReady
      let held = false;      // once it was held back, a turn the person runs meanwhile does not use up the time a start gets
      const type = () => terms.waitReady(t, held ? { timeoutMs: 24 * 3600e3 } : {}).then(() => terms.submit(t.id, first, { mid: "first" })).catch((e) => { if (!e || (e.code !== "busy" && e.code !== "unseen")) throw e; held = true; return new Promise((r) => setTimeout(r, 500)).then(type); });      // busy: a question opened first; it waits for the answer
      type().catch((e) => log("terminal " + t.id + ": first message not sent: " + String((e && e.message) || e).slice(0, 200)));
    }
    return t;
  }
  return { start, MESSAGE_MAX };
}

module.exports = { createChatStarter, MESSAGE_MAX };
