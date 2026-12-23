"use strict";
// What the person is shown when a step asks to use a tool: a command as a command, a file edit as the file and the change, anything else as JSON. Text past
// the limit is cut, and a cut question cannot be allowed: Allow would approve what nobody saw.
const MASK = require("../../server/credential-mask");
const LIMIT = 20000;
const json = (v) => { try { return JSON.stringify(v, null, 1) || ""; } catch { return "(cannot be shown)"; } };

function askView(tool, input) {
  const i = input && typeof input === "object" ? input : {};
  let parts = null, type = "json";
  const rest = (...known) => { const other = Object.fromEntries(Object.entries(i).filter(([k]) => !known.includes(k))); return Object.keys(other).length ? [["Also", json(other)]] : []; };
  if (/^(Bash|PowerShell|Monitor)$/.test(tool) && typeof i.command === "string") { type = "command"; parts = [["Command", i.command], ...rest("command", "description")]; }
  else if (tool === "Write" && typeof i.file_path === "string") { type = "edit"; parts = [["File", i.file_path], ["New content", String(i.content ?? "")], ...rest("file_path", "content")]; }
  else if (tool === "Edit" && typeof i.file_path === "string") { type = "edit"; parts = [["File", i.file_path], ["Replace", String(i.old_string ?? "")], ["With", String(i.new_string ?? "")], ...rest("file_path", "old_string", "new_string")]; }
  else if (tool === "NotebookEdit" && typeof i.notebook_path === "string") { type = "edit"; parts = [["File", i.notebook_path], ["New source", String(i.new_source ?? "")], ...rest("notebook_path", "new_source")]; }
  else parts = [["Input", json(input)]];
  let room = LIMIT, cut = false;
  const out = parts.map(([label, text]) => {
    const full = MASK.mask(String(text)), shown = full.slice(0, Math.max(0, room));      // masked first, then cut
    room -= shown.length; if (shown.length < full.length) cut = true;
    return { label, text: shown };
  });
  return { type, parts: out, cut };
}

module.exports = { askView, LIMIT };
