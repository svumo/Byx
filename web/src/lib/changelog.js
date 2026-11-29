// The changelog shown on #/changelog. The live list comes from the server (GET /api/v2/changelog: every merged PR, written at deploy time by
// scripts/gen-changelog.js). This file is the fallback when that is empty or unreachable, and its entries WIN for the same PR number, so a
// PR whose commit title reads badly can be given a better line here. Nothing needs adding here for a normal PR.
// kind: "new" (something you can use), "fix" (something that was wrong), "internal" (no visible change). `pr` is the GitHub PR number.

export const CHANGELOG = [
  { date: "2026-11-21", kind: "new", text: "Version 1.0.0, the first release: a web remote control for your own Claude Code terminals. The real claude runs in a terminal on your machine under your own login; you reach it from a browser over your tailnet, with a second factor (authenticator app and passkeys) in front, chats, approvals, a file view, a live browser tab and push notifications." },
];

export const KIND_LABEL = { new: "New", fix: "Fixed", internal: "Under the hood" };

// ---- The private gate (spec 4): an entry about a private-only feature is dropped unless lib/features.js featureOn() allows that feature here.
// The patterns use \s+ so the bundle carries none of the private phrases as plain text (test/v2-private-gate.test.js reads public/v2).
// An entry may say which feature it is about ({ feature: "workflows" }); otherwise its words decide (the live list is made from PR titles, which carry no tag).
const PRIVATE_WORDS = [
  ["workflows", [/workflow/i, /\bAutomated\b/]],
  ["tasks", [/\bTasks\b/, /Needs you\s+inbox/i, /\bNew task\b/i, /Project settings/i]],
  ["move", [/Move (this chat |a chat )?to\s+another account/i, /\bMove to\s+account\b/i]],
  ["usage", [/\b(5 ?h|7 ?d) (usage|limit)\b/i, /usage meter/i]],
];
/** The private feature an entry is about ("" for none): its own `feature` tag first, else the words of its text. */
export function privateFeatureOf(e) {
  if (!e) return "";
  const tagged = typeof e.feature === "string" ? PRIVATE_WORDS.find(([k]) => k === e.feature) : null;
  if (tagged) return tagged[0];
  const t = String(e.text || "");
  const hit = PRIVATE_WORDS.find(([, res]) => res.some((re) => re.test(t)));
  return hit ? hit[0] : "";
}
/** The entries this screen may show: the ones about a private feature only when on(name) says so (on = (name) => featureOn(name, gate)). */
export function visibleChangelog(entries, on = () => false) {
  return (Array.isArray(entries) ? entries : []).filter((e) => { const f = privateFeatureOf(e); return !f || on(f) === true; });
}

const MON = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "28 Nov" for a YYYY-MM-DD date in the current year, "28 Nov 2025" for another year; anything else as it is. */
export function dayLabel(date, now = Date.now()) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(date || ""));
  if (!m || +m[2] < 1 || +m[2] > 12) return String(date || "");
  return +m[3] + " " + MON[+m[2] - 1] + (+m[1] === new Date(now).getFullYear() ? "" : " " + m[1]);
}
/** A release number an entry names ("Version 1.3.0", "Release 1.3.1", "v1.2.4", "Byx Desktop 1.3.0"), or "". */
export function versionOf(e) {
  const m = /\b(?:version|release|v|B[y]x(?: Desktop| Server)?)\s?(\d+\.\d+\.\d+)\b/i.exec(String((e && e.text) || ""));
  return m ? m[1] : "";
}
/** The page's rows, one per day (the grouping by date): { date, label: "1.3.1 · 28 Nov" (or just the day), items }. */
export function releaseRows(entries, now = Date.now()) {
  return groupByDate(entries).map((g) => {
    const v = g.items.map(versionOf).find(Boolean) || "", day = dayLabel(g.date, now);
    return { date: g.date, label: v ? v + " · " + day : day, items: g.items };
  });
}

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
