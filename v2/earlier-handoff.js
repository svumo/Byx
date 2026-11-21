"use strict";
// The note a NEW terminal starts with when it continues an earlier chat (read-only history under "Earlier chats", earlier-history.js).
// Plain text only: nothing here runs anything.

// The one shape every hand-off note has: a header line, then (when there is something to say) the last request, the last reply and a few recent turns, then a closing line.
// `recent` is a list of { who, text } oldest first; each text is cut so the note stays short whatever the old chat held.
function composeHandoff(header, { ask = "", said = "", recent = [], closing = "Carry on from there (check the folder and git status for what was already done)." } = {}) {
  let out = header + "\n";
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

module.exports = { earlierHandoffText, composeHandoff };
