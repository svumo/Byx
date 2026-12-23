// Line diff for a file edit shown in a chat (pure). Common head and tail are trimmed, the changed middle uses an LCS table, and a very large
// change falls back to "remove all, add all" so the page never stalls on a big file.

/** -> [{ t: " " | "-" | "+", s: line }] */
export function diffLines(a, b) {
  const A = String(a || "").split("\n"), B = String(b || "").split("\n");
  if (A[A.length - 1] === "") A.pop();
  if (B[B.length - 1] === "") B.pop();
  let p = 0; while (p < A.length && p < B.length && A[p] === B[p]) p++;
  let s = 0; while (s < A.length - p && s < B.length - p && A[A.length - 1 - s] === B[B.length - 1 - s]) s++;
  const x = A.slice(p, A.length - s), y = B.slice(p, B.length - s), out = A.slice(0, p).map((l) => ({ t: " ", s: l }));
  if (x.length * y.length > 4e6) { for (const l of x) out.push({ t: "-", s: l }); for (const l of y) out.push({ t: "+", s: l }); }
  else {
    const w = y.length + 1, L = new Int32Array((x.length + 1) * w);
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) L[i * w + j] = x[i] === y[j] ? L[(i + 1) * w + j + 1] + 1 : Math.max(L[(i + 1) * w + j], L[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { out.push({ t: " ", s: x[i] }); i++; j++; }
      else if (j < y.length && (i === x.length || L[i * w + j + 1] > L[(i + 1) * w + j])) out.push({ t: "+", s: y[j++] });
      else out.push({ t: "-", s: x[i++] });
    }
  }
  for (const l of A.slice(A.length - s)) out.push({ t: " ", s: l });
  return out;
}

const DIFF_MAX = 60;      // lines shown in a step's diff box; the rest is one "N more lines" line (the Input below has all of it)
/**
 * The diff box of an edit step (spec 6.3), pure: Edit (old_string -> new_string), MultiEdit (each edit) and Write (the new file, all added).
 * Also Codex's apply_patch (its own patch text) and Copilot's edit and create.
 * -> { file, lines: [{ t: " " | "-" | "+", s }], more, added, removed } or null for any other tool or an input without the strings.
 */
export function stepDiff(name, input, max = DIFF_MAX) {
  const i = input && typeof input === "object" ? input : null;
  if (!i) return null;
  const file = String(i.file_path || i.path || i.notebook_path || "");
  let lines = null;
  if (name === "Edit" && typeof i.old_string === "string" && typeof i.new_string === "string") lines = diffLines(i.old_string, i.new_string);
  else if (name === "MultiEdit" && Array.isArray(i.edits)) lines = i.edits.filter((e) => e && typeof e.old_string === "string" && typeof e.new_string === "string").flatMap((e) => diffLines(e.old_string, e.new_string));
  else if (name === "Write" && typeof i.content === "string") lines = diffLines("", i.content);
  else if ((name === "edit" || name === "str_replace_editor") && typeof i.old_str === "string" && typeof i.new_str === "string") lines = diffLines(i.old_str, i.new_str);
  else if ((name === "create" || name === "str_replace_editor") && typeof i.file_text === "string") lines = diffLines("", i.file_text);
  else if (name === "apply_patch" && typeof (i.input || i.patch) === "string") lines = String(i.input || i.patch).split(/\r?\n/).filter((l) => l && !/^\*\*\* (Begin|End)/.test(l)).map((l) => (l[0] === "+" || l[0] === "-" ? { t: l[0], s: l.slice(1) } : { t: " ", s: l.replace(/^ /, "") }));
  if (!lines || !lines.length) return null;
  const changed = lines.filter((l) => l.t !== " ");
  if (!changed.length) return null;
  const shown = lines.length > max ? changed.slice(0, max) : lines;      // a long change shows only its changed lines
  return { file, lines: shown, more: Math.max(0, (lines.length > max ? changed.length : lines.length) - shown.length), added: changed.filter((l) => l.t === "+").length, removed: changed.filter((l) => l.t === "-").length };
}
