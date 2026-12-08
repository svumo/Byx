"use strict";
// Secret redaction for Sync (spec 8, "Secret filtering"; the rules are research/12-sync-protocol-strawman.md section 9). ONE module for both sides:
// Byx Desktop's engine cleans every line with it before anything leaves the machine, and a Server runs the same rules again on every line that arrives
// (a backstop against an older Desktop or a ruleset it did not have). A match becomes "[redacted: <kind>]"; a captured prefix (a header name, a URL's user part,
// the NAME= of an env line) is kept. No hash of a secret is kept: hashes of short secrets can be brute-forced.
//
//   RULES                          the 17 text rules: [{ id, re, prefix? }] (applied in this order to every string value)
//   KEY_RULE                       the JSON key rule: a value under a key named like a secret ({"password": "..."}), applied while walking an object
//   RULES_VERSION                  goes in meta.json as redactRules; a newer ruleset applies to new chunks only (a re-send with new rules is a gen bump on the Desktop)
//   redactText(s)                  -> { text, hits }      hits: { <kind>: count }
//   redactValue(v)                 -> { value, hits, changed }   a parsed JSON value, walked (structural ids are left alone), never mutated
//   cleanLine(raw, { image })      the Desktop side: one source line (text) -> { line (JSON text, one line), hits, stub }; deterministic, so a resend makes the same bytes.
//                                  image(buf, mediaType) is called for each inline base64 picture and returns its SHA-256 (the picture goes up separately, deduplicated) or null (left out).
//                                  The inline pictures it knows (each replaced, the bytes never stay in the line): Claude Code's image source { type: "base64", media_type, data };
//                                  GitHub Copilot's session.binary_asset data { assetId, type: "image", mimeType, data } (the same shape as an MCP tool's image content, so a raw
//                                  MCP result is caught too); and a data:image/...;base64 URL (Codex's input_image image_url), whole or inside a longer string.
//                                  Encrypted reasoning goes too: signature and encrypted_content are dropped, Copilot's reasoningOpaque, encryptedContent and
//                                  reasoning_opaque become REASONING_MARK (so "redacted thinking" still shows on the Server).
//   recheckLine(line)              the Server side: one line as it arrived -> { ok, line, hits, code? }; the line is rewritten only when a rule hit (or an inline picture had to go),
//                                  so a clean line is stored byte for byte. code: "bad_line" (not one JSON object) | "line_too_large".
//   LINE_MAX, STRING_MAX           512 KiB per cleaned line, 64 KiB per string (a longer string keeps its head and a "[cut: N more characters]" marker)
//
// Known misses (the switch-on text says so): no entropy detector (it would flood on commit hashes, UUIDs and base64), passwords written as prose ("the password is
// hunter2"), custom token formats, a secret split across two strings. Paths, host names and user names are not stripped. Over-redacting is the safe direction.
const crypto = require("crypto");
const MASK = require("./credential-mask");      // Library > Credentials: a value Byx loaded for a chat, exactly (kind "credential"), before every other rule

const RULES_VERSION = 1;
const LINE_MAX = 512 * 1024, STRING_MAX = 64 * 1024;
const mark = (kind) => "[redacted: " + kind + "]";
// A value that is a placeholder, a reference or already redacted: kept as it is (env-line and the key rule only).
const PLACEHOLDER = /^(?:\$\{?|<|%|\{\{|\[redacted)|^(?:x{3,}|\*{3,}|changeme|your[-_]|example|placeholder|dummy|test|redacted|null|none|true|false|undefined)/i;
const NUMERIC = /^[0-9][0-9_.,]*$/;
const keepValue = (v) => PLACEHOLDER.test(v) || NUMERIC.test(v);

// The 17 text rules. "prefix": the rule's first group is kept in front of the marker (and env-line keeps its quotes around it).
const RULES = Object.freeze([
  { id: "private-key", re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?(?:-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----|$)/g },      // a block cut short is redacted to the end of the string
  { id: "anthropic", re: /(?<![A-Za-z0-9_-])sk-ant-[A-Za-z0-9_-]{20,}/g },
  { id: "openai", re: /(?<![A-Za-z0-9_-])sk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{32,}/g },      // the lookbehind and the length keep "task-..." and "disk-..." out
  { id: "github", re: /(?<![A-Za-z0-9_])(?:gh[pousr]_[A-Za-z0-9]{36,255}|github_pat_[A-Za-z0-9_]{50,255})/g },
  { id: "gitlab", re: /(?<![A-Za-z0-9_-])glpat-[A-Za-z0-9_-]{20,}/g },
  { id: "aws-key-id", re: /(?<![A-Z0-9])(?:AKIA|ASIA|ABIA|ACCA)[A-Z0-9]{16}(?![A-Z0-9])/g },
  { id: "aws-secret", re: /(aws_secret_access_key\s*[=:]\s*["']?)[A-Za-z0-9/+=]{40}/gi, prefix: true },
  { id: "google-api", re: /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}/g },
  { id: "slack", re: /(?<![A-Za-z0-9-])xox[abposr]-[A-Za-z0-9-]{10,}|https?:\/\/hooks\.slack\.com\/services\/[A-Za-z0-9_/-]{8,}/g },
  { id: "stripe", re: /(?<![A-Za-z0-9_])(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}/g },
  { id: "package-registry", re: /(?<![A-Za-z0-9_])(?:npm_[A-Za-z0-9]{36}(?![A-Za-z0-9])|pypi-AgEIcHlwaS5vcmc[A-Za-z0-9_-]{50,}|hf_[A-Za-z0-9]{34,})/g },      // npm, PyPI and Hugging Face tokens
  { id: "tailscale", re: /(?<![A-Za-z0-9_-])tskey-[a-z]+-[A-Za-z0-9-]{10,}/g },
  { id: "jwt", re: /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g },
  { id: "bearer", re: /(\b(?:authorization|proxy-authorization)\s*[:=]\s*["']?(?:bearer|basic|token)\s+)[A-Za-z0-9._~+/=-]{16,}/gi, prefix: true },      // keeps the header name
  { id: "url-password", re: /(\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s:/@"']{1,64}:)[^\s@/"']{3,}(?=@)/gi, prefix: true },      // postgres://u:pw@h -> postgres://u:[redacted: url-password]@h
  { id: "otpauth", re: /(otpauth:\/\/[^\s"'?]*\?(?:[^\s"'#]*&)?secret=)[A-Z2-7=]{16,}/gi, prefix: true },      // authenticator seeds
  // Only UPPER_SNAKE names on a whole NAME=value line (export / set / $env: allowed in front); names that only describe a secret (..._PATH, ..._ID) are skipped, and so are
  // placeholder or numeric values (MAX_TOKENS=8000).
  { id: "env-line", re: /^(\s*(?:export\s+|set\s+|\$env:)?(?![A-Z0-9_]*_(?:DIR|PATH|FILE|URL|ID|HASH|NAME|LENGTH|SIZE|TTL|EXPIRES?|REASONS|HEADER|ENC)\b)[A-Z][A-Z0-9_]*(?:KEY|SECRET|TOKEN|PASSWORD|PASSWD|CREDENTIALS?|DSN|COOKIE)(?:_[A-Z0-9]+)*\s*=\s*)(["']?)([^\s"'#(),;]{8,})\2[ \t]*$/gm, env: true },
]);
// The key rule: an object key named like a secret, with a string value of 8 or more characters that is not a placeholder or a number.
const KEY_RULE = Object.freeze({ id: "key-name", re: /(?:^|[_-])(?:api[_-]?key|apikey|secret|client[_-]?secret|token|access[_-]?token|refresh[_-]?token|auth[_-]?token|password|passwd|private[_-]?key|access[_-]?key)$/i });
// Keys whose values are ids the readers need as they are (uuids, tool call ids): never redacted, never clipped.
const STRUCTURAL = new Set(["uuid", "parentUuid", "sessionId", "requestId", "id", "tool_use_id", "promptId", "messageId", "leafUuid", "call_id"]);
// Opaque values that are of no use to a reader on a Server: dropped. (Claude's thinking signature; Codex's reasoning and compaction items, and the blocks of
// Copilot's reasoningBlocks, keep their encrypted reasoning in encrypted_content.)
const OPAQUE = new Set(["signature", "encrypted_content"]);
// GitHub Copilot's encrypted reasoning, kept as a raw base64 blob of up to tens of KB on every assistant.message (data.reasoningOpaque, data.encryptedContent) and on
// its model.* lines (reasoning_opaque). Only the provider can read it, so it never goes to a Server as it is: the value becomes this short marker. The field is kept,
// not dropped, because Copilot's transcript reader (src/terminals/transcript/copilot.ts) shows "redacted thinking" when an assistant message has reasoningOpaque
// and no reasoningText, and the Server's read-only view of a synced chat should read the same. The marker is left as it is, so a cleaned line re-checks unchanged.
const REASONING_MARK = "[encrypted reasoning: omitted]";
const OPAQUE_REASONING = new Set(["reasoningOpaque", "encryptedContent", "reasoning_opaque"]);

const bump = (hits, kind, n = 1) => { hits[kind] = (hits[kind] || 0) + n; };
function redactText(s, hits = {}) {
  let text = String(s == null ? "" : s);
  if (!text) return { text, hits };
  if (MASK.active()) { const m = MASK.mask(text); if (m !== text) { bump(hits, "credential"); text = m; } }
  for (const r of RULES) {
    r.re.lastIndex = 0;
    if (!r.re.test(text)) continue;
    r.re.lastIndex = 0;
    text = text.replace(r.re, (...m) => {
      if (r.env) { const [whole, pre, q, val] = m; if (keepValue(val)) return whole; bump(hits, r.id); return pre + q + mark(r.id) + q; }
      bump(hits, r.id);
      return r.prefix ? m[1] + mark(r.id) : mark(r.id);
    });
  }
  return { text, hits };
}

const clip = (s) => (s.length > STRING_MAX ? s.slice(0, STRING_MAX) + "\n[cut: " + (s.length - STRING_MAX) + " more characters]" : s);
// A data: URL picture. Any image type and any case is caught (Codex's reader takes any image/*): one the Desktop does not send (not png, jpeg, gif or webp) is "omitted"
// by the image handler rather than left in the line as text. DATA_URL_IN finds one inside a longer string (a tool's text output, a file that was read).
const DATA_URL = /^data:(image\/[A-Za-z0-9+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i;
const DATA_URL_IN = /data:(image\/[A-Za-z0-9+.-]+);base64,([A-Za-z0-9+/=]{16,})/gi;
const imageNote = (b64, type, opts, state) => "[image: " + imageRef(Buffer.from(b64, "base64"), type.toLowerCase(), opts, state).note + "]";

// Walks a parsed JSON value. opts: { clipStrings, image(buf, type) -> sha | null | undefined (no image handling: base64 pictures are left out) }. Returns a NEW value.
function walk(v, hits, opts, key, state) {
  if (typeof v === "string") {
    if (key && STRUCTURAL.has(key)) return v;
    const du = /^data:image\//i.test(v) ? DATA_URL.exec(v) : null;
    if (du) { state.changed = true; return imageNote(du[2], du[1], opts, state); }
    let out = v;
    if (/data:image\//i.test(out)) out = out.replace(DATA_URL_IN, (m, type, b64) => imageNote(b64, type, opts, state));
    if (key && KEY_RULE.re.test(key) && v.length >= 8 && !keepValue(v)) { bump(hits, KEY_RULE.id); out = mark(KEY_RULE.id); }
    else out = redactText(out, hits).text;
    if (opts.clipStrings) out = clip(out);
    if (out !== v) state.changed = true;
    return out;
  }
  if (Array.isArray(v)) return v.map((x) => walk(x, hits, opts, "", state));
  if (v && typeof v === "object") {
    // an inline picture: { type: "base64", media_type, data } (Claude Code's image source)
    if (v.type === "base64" && typeof v.data === "string" && typeof v.media_type === "string") {
      state.changed = true;
      const r = imageRef(Buffer.from(v.data, "base64"), v.media_type, opts, state);
      return r.sha ? { type: "byx-image", sha256: r.sha, media_type: String(v.media_type).slice(0, 40), bytes: r.bytes } : { type: "omitted", media_type: String(v.media_type).slice(0, 40), bytes: r.bytes };
    }
    // an inline picture in GitHub Copilot's session.binary_asset line: data { assetId: "sha256:...", type: "image", mimeType, byteLength, data: base64, description? }
    // (an MCP tool's image content { type: "image", data, mimeType } has the same shape). It becomes the same byx-image (or omitted) reference as a Claude image source;
    // assetId is kept (it is the picture's own hash, which the tool result names in binaryResultsForLlm) and description goes through the text rules.
    if (v.type === "image" && typeof v.data === "string" && typeof v.mimeType === "string") {
      state.changed = true;
      const media = String(v.mimeType).slice(0, 40), r = imageRef(Buffer.from(v.data, "base64"), v.mimeType, opts, state);
      const out = r.sha ? { type: "byx-image", sha256: r.sha, media_type: media, bytes: r.bytes } : { type: "omitted", media_type: media, bytes: r.bytes };
      if (typeof v.assetId === "string") out.assetId = v.assetId.slice(0, 80);
      if (typeof v.description === "string") out.description = walk(v.description, hits, opts, "description", state);
      return out;
    }
    const out = {};
    for (const [k, x] of Object.entries(v)) {
      if (OPAQUE.has(k) && typeof x === "string") { if (x) state.changed = true; continue; }
      if (OPAQUE_REASONING.has(k) && typeof x === "string" && x) { if (x !== REASONING_MARK) state.changed = true; out[k] = REASONING_MARK; continue; }
      out[k] = walk(x, hits, opts, k, state);
    }
    return out;
  }
  return v;
}
function imageRef(buf, type, opts, state) {
  let sha = null;
  if (typeof opts.image === "function") { try { sha = opts.image(buf, type) || null; } catch { sha = null; } }
  if (sha) state.images.push(sha);
  return { sha, bytes: buf.length, note: sha ? "sha256:" + sha : "omitted" };
}
function redactValue(value, opts = {}) {
  const hits = {}, state = { changed: false, images: [] };
  const out = walk(value, hits, opts, "", state);
  return { value: out, hits, changed: state.changed, images: state.images };
}

const bytes = (s) => Buffer.byteLength(s, "utf8");
const stub = (j, n) => JSON.stringify({ ...(j && typeof j === "object" && !Array.isArray(j) ? { type: j.type, uuid: j.uuid, timestamp: j.timestamp } : {}), byxOmitted: "too-large", bytes: n });
// The Desktop's cleaning of one source line (strawman section 2). A line that is not JSON goes as { type: "byx-raw", text }.
function cleanLine(raw, { image } = {}) {
  const src = String(raw == null ? "" : raw).replace(/\r$/, "");
  let j; try { j = JSON.parse(src); } catch { j = undefined; }
  const hits = {};
  if (j === undefined || j === null || typeof j !== "object") {
    const text = clip(redactText(src, hits).text), line = JSON.stringify({ type: "byx-raw", text });
    return bytes(line) > LINE_MAX ? { line: stub(null, bytes(line)), hits, stub: true, images: [] } : { line, hits, stub: false, images: [] };
  }
  const r = redactValue(j, { clipStrings: true, image });
  Object.assign(hits, r.hits);
  const line = JSON.stringify(r.value), n = bytes(line);
  return n > LINE_MAX ? { line: stub(j, n), hits, stub: true, images: r.images } : { line, hits, stub: false, images: r.images };
}

// The Server's re-check of a line as it arrived. Strings are not clipped here (the Desktop did that; the line cap bounds what is stored).
function recheckLine(line) {
  const s = String(line == null ? "" : line);
  if (bytes(s) > LINE_MAX) return { ok: false, code: "line_too_large", hits: {} };
  if (/[\n\r]/.test(s)) return { ok: false, code: "bad_line", hits: {} };
  let j; try { j = JSON.parse(s); } catch { return { ok: false, code: "bad_line", hits: {} }; }
  if (!j || typeof j !== "object" || Array.isArray(j)) return { ok: false, code: "bad_line", hits: {} };
  const r = redactValue(j, {});
  if (!r.changed) return { ok: true, line: s, hits: r.hits, changed: false };
  const out = JSON.stringify(r.value);
  if (bytes(out) > LINE_MAX) return { ok: false, code: "line_too_large", hits: r.hits };
  return { ok: true, line: out, hits: r.hits, changed: true };
}

const countHits = (hits) => Object.values(hits || {}).reduce((a, b) => a + b, 0);
const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

module.exports = { RULES, KEY_RULE, RULES_VERSION, LINE_MAX, STRING_MAX, STRUCTURAL, REASONING_MARK, redactText, redactValue, cleanLine, recheckLine, countHits, sha256, mark };
