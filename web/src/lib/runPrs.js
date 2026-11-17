// The pull requests a workflow run opened, from its steps' outputs: a PR step's { pr: { number, url, branch } }, a fan-in's
// { items: [{ pr }] }, and the merge step's { merged: { prs: [number] } } (which marks them merged). GitHub links only, newest number last.
const GH = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/;

export function runPrs(run) {
  const byNum = new Map(), merged = new Set();
  const add = (p) => { if (p && typeof p.url === "string" && GH.test(p.url) && Number.isInteger(+p.number)) byNum.set(+p.number, { number: +p.number, url: p.url, branch: typeof p.branch === "string" ? p.branch : "" }); };
  for (const n of Object.values((run && run.nodes) || {})) {
    const o = n && n.output;
    if (!o || typeof o !== "object") continue;
    add(o.pr);
    if (Array.isArray(o.items)) for (const it of o.items) add(it && it.pr);
    if (o.merged && Array.isArray(o.merged.prs)) for (const x of o.merged.prs) merged.add(+x);
  }
  return [...byNum.values()].sort((a, b) => a.number - b.number).map((p) => ({ ...p, merged: merged.has(p.number) }));
}
