// Pure helpers of the Files tab (ui/files.js): relative paths, URLs, sizes, preview kinds. Tested in test/v2-filesview.test.js.
// Paths are always relative to the terminal's folder, with forward slashes: the server owns the real root and never tells the page an absolute path.
export const FILE_MIME = "application/x-byx-file";

export const joinPath = (dir, name) => (dir ? dir + "/" + name : name);
export const parentOf = (p) => { const i = String(p || "").lastIndexOf("/"); return i < 0 ? "" : p.slice(0, i); };
export function crumbs(p, rootName) {
  const out = [{ name: rootName || "Folder", path: "" }]; let acc = "";
  for (const seg of String(p || "").split("/").filter(Boolean)) { acc = joinPath(acc, seg); out.push({ name: seg, path: acc }); }
  return out;
}

export const listUrl = (id, p) => "/api/v2/term/" + encodeURIComponent(id) + "/files" + (p ? "?path=" + encodeURIComponent(p) : "");
export const changesUrl = (id) => "/api/v2/term/" + encodeURIComponent(id) + "/changes";
export const diffUrl = (id, p) => "/api/v2/term/" + encodeURIComponent(id) + "/diff?path=" + encodeURIComponent(p);
export const fileUrl = (id, p, raw) => "/api/v2/term/" + encodeURIComponent(id) + "/file?path=" + encodeURIComponent(p) + (raw ? "&raw=1" : "");

export function fmtSize(n) {
  if (typeof n !== "number" || !(n >= 0)) return "";
  if (n < 1024) return n + " B";
  const f = (v, unit) => (Math.round(v * 10) / 10) + " " + unit;
  return n < 1048576 ? f(n / 1024, "KB") : f(n / 1048576, "MB");
}

/** What the preview pane shows for a /file answer: markdown (by name), text, a picture (by the server's sniff: never an SVG), binary, or nothing. */
export function previewKind(f) {
  if (!f) return "none";
  if (f.kind === "image") return "image";
  if (f.kind === "binary") return "binary";
  if (f.kind === "text") return /\.(md|markdown)$/i.test(f.name || "") ? "markdown" : "text";
  return "none";
}

/** The composer text for a file: Claude Code's @path syntax; a path with a space is quoted. */
export const atPath = (p) => (/\s/.test(p) ? '@"' + p + '" ' : "@" + p + " ");

const WORDS = { too_broad: "This folder is too broad to browse (a home folder or a whole drive). Open a chat in a project folder.", denied: "That file or folder is not available here.", no_such_terminal: "That terminal is gone.", not_found: "Not found. It may have been moved or deleted.", too_large: "That picture is too big to show.", not_image: "That is not a picture the viewer can show.", bad_path: "That path is not allowed." };
export function errorText(r) {
  if (!r) return "The server did not answer.";
  return WORDS[r.code] || r.error || "The request failed.";
}
