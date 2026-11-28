"use strict";
// The note a NEW terminal starts with when it continues an earlier chat (read-only history under "Earlier chats", earlier-history.js).
// Plain text only: nothing here runs anything.

// The one shape every hand-off note has: a header line, then (when there is something to say) the last request, the last reply and a few recent turns, then a closing line.
// `recent` is a list of { who, text } oldest first; each text is cut so the note stays short whatever the old chat held.
function composeHandoff(header, { ask = "", said = "", recent = [], summary = "", closing = "Carry on from there (check the folder and git status for what was already done)." } = {}) {
  let out = header + "\n";
  if (summary) out += "\nSummary the old chat wrote when it compacted its own conversation:\n" + String(summary).slice(0, 3000) + "\n";
  if (recent.length) out += "\nRecent turns (oldest first):\n" + recent.map((r) => r.who + ": " + String(r.text).slice(0, 700)).join("\n") + "\n";
  if (ask) out += "\nLast request:\n" + ask.slice(0, 1500) + "\n";
  if (said) out += "\nYour last reply:\n" + said.slice(0, 1500) + "\n";
  return out + "\n" + closing;
}


// The note a NEW terminal starts with when it continues an earlier chat (read-only history under "Earlier chats").
// `chat` = { name, cwd, messages: [{ role, content }] } as earlier-history.js reads it; `o.n` = how many of the last turns to carry; `o.fellBack` = the chat's folder could not be used, so the terminal is in the home folder.
function earlierHandoffText(chat, { n = 8, fellBack = false } = {}) {
  const textOf = (m) => (typeof m.content === "string" ? m.content : (Array.isArray(m.content) ? m.content : []).map((b) => (b && b.type === "text" && b.text) || "").join(" ")).replace(/\s+/g, " ").trim();
  const turns = (chat.messages || []).filter((m) => (m.role === "user" || m.role === "assistant") && textOf(m)).map((m) => ({ who: m.role === "user" ? "You asked" : "Claude replied", text: textOf(m) }));
  const recent = turns.slice(-Math.max(1, n));
  const header = "[Byx earlier chat] You are continuing an earlier chat" + (chat.name ? " (" + String(chat.name).slice(0, 80) + ")" : "") + ", which is read-only history now. This is where it stood." +
    (chat.cwd ? "\nIt ran in " + String(chat.cwd).slice(0, 200) + (fellBack ? ", which is not a project Byx knows, so this terminal runs in the home folder instead. Find the right folder first if the work was elsewhere." : ".") : "");
  return composeHandoff(header, { recent });
}

// The note a NEW chat starts with when the person presses "Continue here in a new chat" on a record a Byx Desktop synced to this Server (v2/synced.js readChat).
// `chat` = { name, cwd, deviceName, messages } (the earlier-chat message shape); the record ran on another device; `fellBack`: that folder is not on this Server (or not one Byx may start in), so the chat runs in the home folder.
function syncedHandoffText(chat, { n = 8, fellBack = false } = {}) {
  const textOf = (m) => (typeof m.content === "string" ? m.content : (Array.isArray(m.content) ? m.content : []).map((b) => (b && b.type === "text" && b.text) || (b && b.type === "image" ? "[image]" : "")).join(" ")).replace(/\s+/g, " ").trim();      // a synced picture is named, never sent
  const turns = (chat.messages || []).filter((m) => (m.role === "user" || m.role === "assistant") && textOf(m)).map((m) => ({ who: m.role === "user" ? "You asked" : "The assistant replied", text: textOf(m) }));
  const header = "[Byx synced chat] You are continuing a chat that ran on another device" + (chat.deviceName ? " (" + String(chat.deviceName).slice(0, 60) + ")" : "") + (chat.name ? ", \"" + String(chat.name).slice(0, 80) + "\"" : "") +
    ". It was synced to this Server, where it is read-only; this new chat has none of its memory except what is written here. This is where it stood." +
    (chat.cwd ? "\nOn that device it ran in " + String(chat.cwd).slice(0, 200) + (fellBack ? "; that folder is not here (or is not a project Byx knows), so this chat runs in the home folder. Find the right folder first if the work is on this machine." : "; the same folder is on this Server and this chat runs there, but its files may differ from that device's.") : "");
  return composeHandoff(header, { recent: turns.slice(-Math.max(1, n)), closing: "Carry on from there (the files on that device are not here: check what this machine has first)." });
}

// The note a NEW chat starts with when a person carries a chat on (any of the three tools) to a new chat, on the same or another of their own accounts.
// `items` = the old chat's transcript items (v2/transcript.js shape, the same for Claude, Copilot and Codex); the newest compaction summary in them is carried too.
// `from` / `to` = { tool, account }: the tool's name and the account id. The old chat is not touched and stays where it is.
function carryOnText({ name = "", cwd = "", fellBack = false, from = {}, to = {}, items = [] } = {}, { n = 8 } = {}) {
  const textOf = (blocks) => (Array.isArray(blocks) ? blocks : []).map((b) => (b && b.type === "text" && b.text) || "").join(" ").replace(/\s+/g, " ").trim();
  const turns = []; let summary = "";
  for (const it of items || []) {
    if (!it) continue;
    if (it.type === "compact" && it.text) summary = it.text;
    else if (it.type === "message" && !it.sidechain && (it.role === "user" || it.role === "assistant")) { const text = textOf(it.blocks); if (text) turns.push({ who: it.role === "user" ? "You asked" : (from.tool || "The assistant") + " replied", text }); }
  }
  const same = from.account && from.account === to.account;
  const header = "[Byx new chat] You are carrying on a chat" + (name ? " (" + String(name).slice(0, 80) + ")" : "") + ". The old chat ran on " + (from.tool || "another tool") + (from.account ? " (account " + from.account + ")" : "") + " and stays open there, untouched." +
    " This new chat runs on " + (to.tool || "this tool") + (to.account ? " (account " + to.account + ")" : "") + (same ? "" : ", so it has none of the old chat's memory except what is written here") + ". This is where it stood." +
    (cwd ? "\nThe old chat ran in " + String(cwd).slice(0, 200) + (fellBack ? ", which is not a project Byx knows, so this chat runs in the home folder instead. Find the right folder first if the work was elsewhere." : ".") : "");
  return composeHandoff(header, { recent: turns.slice(-Math.max(1, n)), summary });
}

module.exports = { earlierHandoffText, composeHandoff, carryOnText, syncedHandoffText };
