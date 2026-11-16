// The changelog shown on #/changelog. The live list comes from the server (GET /api/v2/changelog: every merged PR, written at deploy time by
// scripts/gen-changelog.js). This file is the fallback when that is empty or unreachable, and its entries WIN for the same PR number, so a
// PR whose commit title reads badly can be given a better line here. Nothing needs adding here for a normal PR.
// kind: "new" (something you can use), "fix" (something that was wrong), "internal" (no visible change). `pr` is the GitHub PR number.

export const CHANGELOG = [
  { date: "2026-11-15", kind: "new", pr: 52, text: "Clicking a server in the sidebar opens its full check result instead of just jumping to Fleet." },
  { date: "2026-11-15", kind: "fix", pr: 51, text: "Workflow runs that were left \"running\" by a restart are now closed." },
  { date: "2026-11-15", kind: "new", pr: 49, text: "Servers are checked every 60 seconds. Failures are logged, and a red server shows the full error when clicked." },
  { date: "2026-11-15", kind: "new", pr: 48, text: "Quick change staged mode v2: cancel while it is planning, clearer options, a safer stage runner." },
  { date: "2026-11-15", kind: "fix", pr: 47, text: "Terminals press Enter only after the pasted text is on screen, and track the real process id." },
  { date: "2026-11-15", kind: "fix", pr: 46, text: "Fixed a lost-abort race that could hang the test suite." },
  { date: "2026-11-15", kind: "internal", pr: 45, text: "The access gate (identity, token, CSRF, audit events) now lives in one module." },
  { date: "2026-11-15", kind: "internal", pr: 44, text: "One code path for moving a terminal to another account, replacing three." },
  { date: "2026-11-15", kind: "internal", pr: 43, text: "Chat session registry, and data paths configurable with PI_WEB_DATA." },
  { date: "2026-11-15", kind: "new", pr: 41, text: "The classic console is gone. The chat now offers to move to another account at 93% usage." },
  { date: "2026-11-15", kind: "fix", pr: 35, text: "Chrome uses one fixed, locked profile folder per purpose, which stops the Windows account lockouts." },
  { date: "2026-11-15", kind: "fix", pr: 34, text: "A failed deploy now says why the tests failed, retries once, and shows the reason in the Quick change panel." },
  { date: "2026-11-15", kind: "new", pr: 33, text: "An Assistant button in the workflow builder header." },
  { date: "2026-11-15", kind: "new", pr: 32, text: "Quick change shows screenshots of the edited app in its response." },
  { date: "2026-11-15", kind: "fix", pr: 31, text: "Quick change: \"already in main\" now means main contains the branch." },
  { date: "2026-11-15", kind: "new", pr: 27, text: "Deploy marker: the app can say which commit is running, when it was deployed and when it last restarted." },
  { date: "2026-11-15", kind: "new", pr: 23, text: "Quick change preview runs on its own tailnet port, with a draggable pill." },
  { date: "2026-11-15", kind: "fix", pr: 21, text: "Phone layout fixes, checked at 390px: composer chips below, Quick change header, tap targets." },
  { date: "2026-11-15", kind: "new", pr: 20, text: "Security screen: unlock state, approvals, audit log, lock now, and an in-app panic switch." },
  { date: "2026-11-15", kind: "new", pr: 19, text: "Plain-http visits through tailscale serve redirect to the https address." },
  { date: "2026-11-15", kind: "new", pr: 17, text: "Each chat remembers its own Claude account instead of using one global account file." },
  { date: "2026-11-15", kind: "new", pr: 16, text: "Quick change can squash-merge after green CI and run the project's deploy command, with a fresh authenticator code on every ship." },
  { date: "2026-11-15", kind: "new", pr: 15, text: "Terminals: usage guard, per-account Chrome, pasted screenshots and bypass mode." },
  { date: "2026-11-15", kind: "new", pr: 14, text: "The new console (v2) is now the main console, served at /." },
  { date: "2026-11-15", kind: "new", pr: 13, text: "Workflows: gallery, builder, run detail, result screen, and the @ mention menu." },
  { date: "2026-11-15", kind: "new", pr: 12, text: "Quick change: a throwaway worktree and preview, shipped to merge-ready." },
  { date: "2026-11-15", kind: "new", pr: 10, text: "Tasks, New task, Needs you and Project settings." },
  { date: "2026-11-15", kind: "new", pr: 9, text: "Terminal-backed chat, approvals, account swap and push notifications." },
  { date: "2026-11-15", kind: "new", pr: 8, text: "Fleet, Library and the attach picker." },
  { date: "2026-11-15", kind: "new", pr: 5, text: "The v2 console: design tokens, shell, Sessions chat and new chat." },
  { date: "2026-11-15", kind: "new", pr: 1, text: "Workflow result screen, screenshots, follow-up rounds, and usage and cost tracking." },
  { date: "2026-11-14", kind: "new", text: "Phase 5: workflow steps run in terminals, and the run page links steps to their terminal and account." },
  { date: "2026-11-14", kind: "new", text: "Adopted the Example-brand design system: tokens, touch targets, security pages." },
  { date: "2026-11-14", kind: "new", text: "deploy.ps1: backup, health check and automatic rollback." },
  { date: "2026-11-14", kind: "new", text: "First commit." },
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
