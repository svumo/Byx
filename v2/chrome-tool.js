"use strict";
// The engine side of open_my_chrome (scripts/browser-mcp-chrome.js): a chat asks Byx to open its own account's Chrome profile. It comes in on the live browser's
// loopback route with the chat's key, which fixes the chat; the account is the one the engine has for that chat at the moment of the call. Nothing of Chrome's
// (profile, folder, email) goes back to the chat. Claude Code asks the person every time (an ask rule, server/terminals.js); as a second lock Chrome is opened
// only when Byx's permission hook reported that question for this chat (terminals takeAsked), once per question.
const { readBody } = require("../server/http-kit");

const TOOL_NAME = "mcp__byx-browser__open_my_chrome";
const PATH = "/api/browser-agent/open_my_chrome";
const HINT = " This chat also has open_my_chrome, which opens the real Google Chrome of the person: use it only when the person asks for their own Chrome.";
const TAIL = " If this chat has no Chrome tools yet, open its Terminal tab and run /chrome.";
const SAID = {
  connected: "Chrome is open and the Claude extension connected.",
  listed: "Chrome was asked to open. This account has a connected browser now.",
  already: "Chrome was asked to open. This account already had a connected browser.",
  not_yet: "Chrome was asked to open and no connection was seen yet.",
  signin: "The Claude extension asks for a new sign-in: ask the person to sign in to it.",
  no_extension: "That Chrome profile has no Claude extension. The person can get it from Settings, Accounts.",
  unchecked: "Chrome was asked to open. Byx could not check the connection.",
};

function createChromeTool({ offered, terms, chatOf, open, record = () => {}, limitMs = 45000 }) {
  const accountOf = (t) => t.account || "default";
  async function call(id) {
    const t = terms.get(id);
    if (!t || !t.p) return { ok: false, error: "No running chat for this request." };
    const account = accountOf(t);
    if (!offered(account)) return { ok: false, error: "No Chrome profile is set up for this chat's account. The person can set one up in Settings, Accounts." };
    const asked = terms.takeAsked(id);
    if (!asked) return { ok: false, error: "Byx did not see the permission question, so Chrome was not opened. Try again." };
    // During the first read, a Stop opens nothing. For the main turn's own call a new prompt or the turn's end does not either; a sub-agent goes on through those.
    // Only a newer mark is a Stop: an old one being cleared is not.
    const turn = t.turnStart, stop = t.interruptedAt || 0, mark = t.stoppedAt || 0, busy = t.status === "busy", main = asked !== "agent";
    let stopped = false;
    const same = () => {
      const now = terms.get(id);
      if (!(now && now.p && accountOf(now) === account)) return false;
      stopped = now.interruptedAt > stop || now.stoppedAt > mark || (main && (now.turnStart !== turn || (busy && now.status !== "busy")));
      return !stopped;
    };
    try { record({ kind: "account", what: "A chat asked to open Chrome for the account " + account, who: "a chat", res: "ok" }); } catch { /* the audit tap must never break an answer */ }
    let timer;
    const late = new Promise((resolve) => { timer = setTimeout(() => resolve({ code: "not_yet" }), limitMs); });
    const { code } = await Promise.race([open.open(account, "open", same), late]).finally(() => clearTimeout(timer));
    if (code === "changed" && stopped) return { ok: false, error: "The turn was stopped, so Chrome was not opened." };
    if (code === "changed") return { ok: false, error: "The chat's account changed, or its Chrome profile did, so Chrome was not opened." };
    return SAID[code] ? { ok: true, result: { message: SAID[code] + TAIL } } : { ok: false, error: "Chrome could not be opened. The person can try Open Chrome in Settings, Accounts." };
  }
  async function handle(req, res, { sendJson }) {
    if (req.method !== "POST") return sendJson(res, 405, { ok: false, error: "POST only" });
    const id = chatOf(req);
    if (!id) return sendJson(res, 403, { ok: false, error: "not allowed: restart the chat (stop it, then Resume) and try again" });
    // raw: an array or a number must be refused too, not read as {}
    let body; try { body = String(await readBody(req, { limit: 2000, as: "raw" })).trim(); } catch { body = null; }
    if (body !== "" && body !== "{}") return sendJson(res, 400, { ok: false, error: "This tool takes no arguments." });
    try { return sendJson(res, 200, await call(id)); }
    catch { return sendJson(res, 200, { ok: false, error: "Chrome could not be opened." }); }
  }
  /** The agent door (server.js): this tool's path is ours, every other one goes on to the live browser. */
  const route = (req, res, url, helpers, next) => (url.pathname === PATH ? handle(req, res, helpers) : next(req, res, url, helpers));
  return { handle, route };
}

module.exports = { createChromeTool, TOOL_NAME, PATH, HINT };
