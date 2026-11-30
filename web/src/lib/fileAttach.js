// Files in a chat message (any type, not only pictures): the limits the page shows, the words for a file that can't go, and the upload itself.
// A picture the composer can shrink (PNG, JPEG, WebP, GIF, up to 4) still goes inline as before (lib/imageShrink.js); everything else is uploaded first to
// POST /api/v2/term-files (the engine keeps it in the chat's own folder, src/terminals/bridge/files.ts) and the message carries its id. The CLI is told the path.
// Limits (build choice, the server's own numbers): 25 MB a file, 10 files a message.
import { localNet } from "./net.js";

export const MAX_FILE_BYTES = 25 * 1024 * 1024, MAX_FILES = 10;
/** The line the composer shows under its file chips and in the Attach menu. */
export const LIMIT_WORDS = "Any file up to 25 MB";

/** "12.4 MB" / "830 KB" / "12 bytes" (the same words as the server). @param {number} n */
export function sizeWords(n) {
  if (n >= 1024 * 1024) return Math.round((n / (1024 * 1024)) * 10) / 10 + " MB";
  if (n >= 1024) return Math.round(n / 1024) + " KB";
  return n + (n === 1 ? " byte" : " bytes");
}
/** A picture the composer shrinks and sends inline (the four kinds the server takes as images). @param {{ type?: string }} f */
export const isPicture = (f) => !!f && /^image\/(png|jpeg|webp|gif)$/i.test(f.type || "");
/** Why this file can't be attached, in plain words, or "". @param {{ name?: string, size?: number }} f */
export function fileProblem(f) {
  const name = (f && f.name) || "That file";
  if (!f || !f.size) return name + " is empty.";
  if (f.size > MAX_FILE_BYTES) return name + " is " + sizeWords(f.size) + ". Files can be up to " + sizeWords(MAX_FILE_BYTES) + ".";
  return "";
}
/**
 * The files of a paste or a drop: DataTransfer.files, else the items of kind "file" (a file copied in Explorer arrives as one of these in some browsers).
 * @param {any} dt @returns {File[]}
 */
export function filesOf(dt) {
  if (!dt) return [];
  const list = [...(dt.files || [])].filter(Boolean);
  if (list.length) return list;
  return [...(dt.items || [])].filter((i) => i && i.kind === "file" && typeof i.getAsFile === "function").map((i) => i.getAsFile()).filter(Boolean);
}
/** Does this drag carry files from the desktop (not text, not a row of the Files tab)? @param {any} dt */
export const dragHasFiles = (dt) => !!dt && [...(dt.types || [])].includes("Files");

/**
 * Upload one file for a chat ("t<N>", or "new" from New chat). onProgress(0..1). Returns { done, abort }: done resolves { ok: true, file: { id, name, size } }
 * or { ok: false, error } in plain words, never rejects.
 * net: where the chat runs (lib/net.js: this computer's engine, or a Linked Server for a chat there).
 * @param {string} chat @param {File} file @param {(f: number) => void} [onProgress] @param {import("./net.js").Net} [net]
 */
export function uploadFile(chat, file, onProgress, net = localNet) {
  const { upload, getCsrf, refreshCsrf } = net;
  let stopped = false, abort = () => {};
  const once = () => {
    const u = upload("/api/v2/term-files?chat=" + encodeURIComponent(chat) + "&name=" + encodeURIComponent(file.name || "file"), file, {
      headers: { "content-type": "application/octet-stream", "x-byx": "1", "x-csrf-token": getCsrf() },
      onProgress: onProgress ? (s, t) => onProgress(t ? Math.min(1, s / t) : 0) : undefined,
    });
    abort = u.abort; return u.done;
  };
  const done = (async () => {
    if (!getCsrf()) await refreshCsrf();
    let r = stopped ? { status: 0, json: null } : await once();
    if (r.status === 403 && !stopped) { await refreshCsrf(); if (!stopped) r = await once(); }      // the token changes with every unlock: ask again once, as postJson does
    return r;
  })().then((r) => {
    if (r.status === 200 && r.json && r.json.ok && r.json.file) return { ok: true, file: r.json.file };
    if (stopped) return { ok: false, error: "Upload stopped." };
    if (r.status === 413) return { ok: false, error: (r.json && r.json.error) || (file.name + " is too big. Files can be up to " + sizeWords(MAX_FILE_BYTES) + ".") };
    if (r.status === 0) return { ok: false, error: "The upload of " + (file.name || "the file") + " did not reach the server. Check the connection and try again." };
    return { ok: false, error: (r.json && r.json.error) || "The server did not take " + (file.name || "the file") + "." };
  });
  return { done, abort: () => { stopped = true; abort(); } };
}
/** The chip's ✕ on a file that was uploaded but not sent: the server deletes its copy (best effort). @param {string} id */
export const removeUpload = (/** @type {string} */ id, net = localNet) => net.postJson("/api/v2/term-files/remove", { id }).catch(() => null);
