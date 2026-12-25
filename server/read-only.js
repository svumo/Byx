"use strict";
// What a Read only paired device is sent of the things that are not a route's own (server/http-kit.js: a GET's readOnly): the rows of chats and the messages of /ws and /term-ws.
//   row(r)        a chat's row, summary or info: which credential was not loaded, and why, becomes how many were not
//   message(m)    a socket message: its rows as above, and the memory a chat is told of (attach_note, attach_pending) without the name of its folder
// The rest of a chat stays as it is. What needs no change is handed back as it came, the same object, so it is still turned into text once for all sockets (src/lib/wire.ts).
// server.js asks for these at every place it sends, by the device's scope at that moment (gate.js deviceScope).
const { withoutMemory, noteText } = require("../v2/attachments");

const row = (r) => {
  const n = r && Array.isArray(r.credentialNotes) ? r.credentialNotes.length : 0;
  return n ? { ...r, credentialNotes: [n === 1 ? "A credential was not loaded." : n + " credentials were not loaded."] } : r;
};
const note = (n) => { const changes = withoutMemory(n && n.changes); return changes === (n && n.changes) ? n : { ...n, changes, text: noteText(changes) }; };
const each = (list, f) => { const out = list.map(f); return out.some((x, i) => x !== list[i]) ? out : list; };

function message(m) {
  if (!m || typeof m !== "object") return m;
  if (m.type === "attach_note") return note(m);
  const put = (key, v) => { if (v !== m[key]) out = { ...out, [key]: v }; };
  let out = m;
  if (m.type === "attach_pending") put("pending", each(m.pending || [], note));
  for (const key of ["summary", "terminal", "info"]) if (m[key]) put(key, row(m[key]));
  if (Array.isArray(m.terminals)) put("terminals", each(m.terminals, row));
  return out;
}

module.exports = { row, message };
