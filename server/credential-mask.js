"use strict";
// Masking of credential values (Library > Credentials, credentials.js). Every value Byx resolved for a chat is kept here, in this process's memory only, and replaced by
// "[credential <name>]" wherever Byx shows or sends text: the socket messages to the page (src/lib/wire.ts, server.js), the HTTP answers (http-kit.js), the log
// (src/lib/log.ts), Sync (sync-redact.js), push and native notifications (v2/push.js), a chat's transcript items (src/terminals/bridge/transcript-tail.ts) and the
// terminal's raw output stream (src/terminals/pty-runner.ts, which also keeps a value cut across two chunks from slipping through: streamMasker below).
// Nothing here is ever written anywhere. A value stays masked until Byx stops (a chat that ends may have printed it into a file Byx shows later).
//
//   add(name, value) -> bool       start masking a value (false: too short to mask without wrecking ordinary text, see MIN_LEN)
//   mask(text)                     the text with every known value replaced (the value as it is, as it looks inside a JSON string, and with \r\n line ends)
//   maskDeep(v)                    the same over every string of a JSON-like value; the same object back when nothing changed
//   maskTerminal(text, { pad })    mask() for terminal text only: a value with escape sequences inside it (a redraw's cursor moves) is found too, and the whole stretch is
//                                  replaced. pad: the label is padded to the value's length, for screen rows. Never for JSON or logs: it joins text that is not adjacent
//   active()                       whether any value is known (a fast path for the callers: no work at all until a credential is loaded)
//   streamMasker()                 { push(chunk) -> what may be shown now, flush() -> what was held back, pending() }: holds back the end of a chunk that could be the start of
//                                  a value, or an unfinished escape sequence (terminal text: it masks with maskTerminal)
//   label(name)                    "[credential <name>]"
//   _reset()                       tests only
const MIN_LEN = 4;                                              // a value shorter than this is refused for loading (credentials.js), not masked: "1" would mask every 1
let byValue = new Map();                                       // value -> credential name
let forms = [];                                                // [{ s, rep }], longest first, so a value inside a longer one does not cut it in two
let longest = 0;

const label = (name) => "[credential " + String(name) + "]";
function rebuild() {
  const out = [];
  for (const [v, n] of byValue) {
    const rep = label(n), seen = new Set();
    for (const s of [v, JSON.stringify(v).slice(1, -1), v.replace(/\r?\n/g, "\r\n"), JSON.stringify(v.replace(/\r?\n/g, "\r\n")).slice(1, -1)]) if (s && !seen.has(s)) { seen.add(s); out.push({ s, rep }); }
  }
  forms = out.sort((a, b) => b.s.length - a.s.length);
  longest = forms.length ? forms[0].s.length : 0;
}
/** @param {string} name @param {string} value @returns {boolean} */
function add(name, value) {
  if (typeof value !== "string" || value.length < MIN_LEN || !name) return false;
  if (byValue.get(value) === String(name)) return true;
  byValue.set(value, String(name)); rebuild(); return true;
}
const active = () => forms.length > 0;
/** @param {string} text @returns {string} */
function mask(text) {
  if (!forms.length || typeof text !== "string" || !text) return text;
  let out = text;
  for (const f of forms) if (out.includes(f.s)) out = out.split(f.s).join(f.rep);
  return out;
}
/** @param {unknown} v @returns {unknown} */
function maskDeep(v) {
  if (!forms.length) return v;
  if (typeof v === "string") return mask(v);
  if (Array.isArray(v)) { let changed = false; const o = v.map((x) => { const y = maskDeep(x); if (y !== x) changed = true; return y; }); return changed ? o : v; }
  if (v && typeof v === "object") {
    let changed = false; const o = {};
    for (const [k, x] of Object.entries(v)) { const y = maskDeep(x); if (y !== x) changed = true; o[k] = y; }
    return changed ? o : v;
  }
  return v;
}
// A terminal's escape sequences: CSI, OSC, DCS, then the two-byte ones (and ESC ( B and the like). PART: what such a sequence looks like before its end has arrived.
const SEQ = /\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|P[\s\S]*?\x1b\\|(?![[\]P])[ -/]*[0-~])/y;
const PART = /^\x1b(?:\[[0-?]*[ -/]*|\][^\x07\x1b]*\x1b?|P[\s\S]*|[ -/]*)$/;
// s without its escape sequences. map[i]: where visible character i is in s. open: where an unfinished sequence at the end starts (s.length when there is none).
function visibleView(s) {
  let text = "", open = s.length;
  const map = [];
  for (let i = 0; i < s.length;) {
    if (s[i] === "\x1b") {
      SEQ.lastIndex = i;
      if (SEQ.test(s)) { i = SEQ.lastIndex; continue; }
      if (PART.test(s.slice(i))) { open = i; break; }
      i++; continue;
    }
    let end = s.indexOf("\x1b", i); if (end < 0) end = s.length;
    text += s.slice(i, end);
    while (i < end) map.push(i++);
  }
  return { text, map, open };
}
/** @param {string} text @param {{ pad?: boolean }} [o] @returns {string} */
function maskTerminal(text, { pad = false } = {}) {
  if (!forms.length || typeof text !== "string" || !text) return text;
  let out = pad ? text : mask(text);
  if (!pad && !out.includes("\x1b")) return out;
  let v = visibleView(out);
  for (const f of forms) {
    let at = v.text.indexOf(f.s);
    if (at < 0) continue;
    const rep = pad ? f.rep.padEnd(f.s.length) : f.rep;
    let res = "", from = 0;
    for (; at >= 0; at = v.text.indexOf(f.s, at + f.s.length)) { res += out.slice(from, v.map[at]) + rep; from = v.map[at + f.s.length - 1] + 1; }
    out = res + out.slice(from); v = visibleView(out);
  }
  return out;
}
// The end of s to hold back until the next chunk: from the start of a value that may go on (the longest such, escape sequences inside it aside), else from an unfinished
// escape sequence. length: how much of s that is; chars: how many characters of a value are in it. A stretch far longer than any value (a huge clipboard or picture
// sequence) is not held: a busy terminal would keep it back for good.
function heldTail(s) {
  const v = visibleView(s);
  let chars = 0;
  for (const f of forms) {
    for (let k = Math.min(f.s.length - 1, v.text.length); k > chars; k--) if (v.text.endsWith(f.s.slice(0, k))) { chars = k; break; }
  }
  const length = s.length - (chars ? v.map[v.text.length - chars] : v.open);
  return length > 2 * longest + 4096 ? { length: 0, chars: 0 } : { length, chars };
}
/** @returns {{ push(chunk: string): string, flush(): string, pending(): boolean, heldLength(): number }} */
function streamMasker() {
  let held = "", chars = 0;
  return {
    push(chunk) {
      const s = held + String(chunk == null ? "" : chunk); held = ""; chars = 0;
      if (!forms.length) return s;
      const m = maskTerminal(s), tail = heldTail(m);
      if (!tail.length) return m;
      chars = tail.chars; held = m.slice(m.length - tail.length); return m.slice(0, m.length - tail.length);
    },
    flush() { const s = held; held = ""; chars = 0; return maskTerminal(s); },
    pending: () => held.length > 0,
    /** how many characters of a value are held (escape sequences not counted): the runner waits longer for more of them */
    heldLength: () => chars,
  };
}
function _reset() { byValue = new Map(); forms = []; longest = 0; }

module.exports = { add, mask, maskDeep, maskTerminal, visibleView, active, streamMasker, label, MIN_LEN, _reset };
