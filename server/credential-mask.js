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
//   active()                       whether any value is known (a fast path for the callers: no work at all until a credential is loaded)
//   streamMasker()                 { push(chunk) -> what may be shown now, flush() -> what was held back, pending() }: holds back the end of a chunk that could be the start of a value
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
// The longest end of s that is the start of a value (and not the whole value): it is held back until the next chunk says whether the value goes on.
function heldTail(s) {
  let best = 0;
  for (const f of forms) {
    for (let k = Math.min(f.s.length - 1, s.length); k > best; k--) if (s.endsWith(f.s.slice(0, k))) { best = k; break; }
  }
  return best;
}
/** @returns {{ push(chunk: string): string, flush(): string, pending(): boolean, heldLength(): number }} */
function streamMasker() {
  let held = "";
  return {
    push(chunk) {
      const s = held + String(chunk == null ? "" : chunk); held = "";
      if (!forms.length) return s;
      const m = mask(s), k = heldTail(m.slice(-Math.max(1, longest)));
      if (!k) return m;
      held = m.slice(m.length - k); return m.slice(0, m.length - k);
    },
    flush() { const s = held; held = ""; return mask(s); },
    pending: () => held.length > 0,
    heldLength: () => held.length,
  };
}
function _reset() { byValue = new Map(); forms = []; longest = 0; }

module.exports = { add, mask, maskDeep, active, streamMasker, label, MIN_LEN, _reset };
