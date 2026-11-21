// The changelog shown on #/changelog. The live list comes from the server (GET /api/v2/changelog: every merged PR, written at deploy time by
// scripts/gen-changelog.js). This file is the fallback when that is empty or unreachable, and its entries WIN for the same PR number, so a
// PR whose commit title reads badly can be given a better line here. Nothing needs adding here for a normal PR.
// kind: "new" (something you can use), "fix" (something that was wrong), "internal" (no visible change). `pr` is the GitHub PR number.

export const CHANGELOG = [
  { date: "2026-11-21", kind: "new", text: "Version 1.0.0, the first release: a web remote control for your own Claude Code terminals. The real claude runs in a terminal on your machine under your own login; you reach it from a browser over your tailnet, with a second factor (authenticator app and passkeys) in front, chats, approvals, a file view, a live browser tab and push notifications." },
];

export const KIND_LABEL = { new: "New", fix: "Fixed", internal: "Under the hood" };

/** [{ date, items: [entry] }] in the order the entries are written (newest first). */
export function groupByDate(entries = CHANGELOG) {
  const out = [];
  for (const e of entries) {
    const last = out[out.length - 1];
    if (last && last.date === e.date) last.items.push(e); else out.push({ date: e.date, items: [e] });
  }
  return out;
}

/** The live entries with this file's wording laid over any PR it also describes. No live entries (older deploy, server down): this file alone. */
export function mergeChangelog(live, bundled = CHANGELOG) {
  if (!Array.isArray(live) || !live.length) return bundled;
  const by = new Map(bundled.filter((e) => e.pr).map((e) => [e.pr, e]));
  return live.map((e) => { const b = e.pr && by.get(e.pr); return b ? { ...e, kind: b.kind, text: b.text } : e; });
}
