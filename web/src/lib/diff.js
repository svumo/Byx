// Line diff for the result screen (pure). Common head and tail are trimmed, the changed middle uses an LCS table, and a very large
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

/** The diff as display rows with 3 lines of context; runs of unchanged lines become { gap: n }. Rows: { t, s, n } (n = line number in the file shown). */
export function hunks(a, b, context = 3) {
  const d = diffLines(a, b), keep = new Array(d.length).fill(false);
  d.forEach((x, i) => { if (x.t !== " ") for (let k = Math.max(0, i - context); k <= Math.min(d.length - 1, i + context); k++) keep[k] = true; });
  const rows = []; let ln = 0, rn = 0, gap = 0;
  d.forEach((x, i) => {
    if (x.t !== "+") ln++;
    if (x.t !== "-") rn++;
    if (keep[i]) { if (gap) { rows.push({ gap }); gap = 0; } rows.push({ t: x.t, s: x.s, n: x.t === "-" ? ln : rn }); } else gap++;
  });
  if (gap) rows.push({ gap });
  return rows;
}
export const changed = (rows) => rows.some((r) => r.t === "+" || r.t === "-");
