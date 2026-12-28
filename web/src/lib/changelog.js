// The changelog shown on #/changelog. The live list comes from the server (GET /api/v2/changelog: every merged PR, written at deploy time by
// scripts/gen-changelog.js). This file is the fallback when that is empty or unreachable, and its entries WIN for the same PR number, so a
// PR whose commit title reads badly can be given a better line here. Nothing needs adding here for a normal PR.
// kind: "new" (something you can use), "fix" (something that was wrong), "internal" (no visible change). `pr` is the GitHub PR number.

import { PRIVATE_FEATURES } from "./features.js";

export const CHANGELOG = [
  { date: "2026-12-28", kind: "new", text: "Version 2.12.0: see the sub-agents and background jobs a Claude Code chat is running, and open a sub-agent to read what it does. Two Byx Servers under one host name no longer lock each other out; after updating a Server, unlock it once more in each browser." },
  { date: "2026-12-28", kind: "new", text: "Version 2.11.0: pin chats to the top of the sidebar. Chats show one plain line per job, and Learning says in plain words what each step did. Messages you send while Claude works go into Claude Code's own queue. The iPhone keyboard no longer covers the message box. Also new: Settings > Crosstalk (2.10.0)." },
  { date: "2026-12-27", kind: "new", text: "Version 2.10.0: Settings > Crosstalk installs the optional Crosstalk plugin in your Claude accounts, so one chat can message another. It works with normal Claude plans and API accounts, is off until you install it, and each account can stop near its limit." },
  { date: "2026-12-26", kind: "fix", text: "Version 2.9.1: the card that asks for permission is tidier in a narrow window, with its answers on one line and shorter wording. The terminal keeps its spacing when the font arrives late, and the filled rows in Fleet have a gap between them." },
  { date: "2026-12-25", kind: "new", text: "Version 2.9.0: messages stay with their own chat and are sent once, also after a lost connection. Set up Chrome matches a Chrome profile to each Claude account. Activity cards fold, and iPhone fields no longer zoom the page. Update your Servers to 2.9.0 too." },
  { date: "2026-12-24", kind: "fix", text: "Version 2.8.1: My setup can adopt a big skill (up to 5,000 files and 200 MB) without freezing the app, and says \"too big\" where Adopt would be refused. A password after a flag on an MCP server's command line is shown as dots and never copied. The Quick window starts on the Claude model you picked." },
  { date: "2026-12-24", kind: "internal", text: "Version 2.8.0: this release reorganises code under the hood. Nothing looks or works differently. The desktop app's engine start and stop, terminal screen reading, the console's start-up code and the per-CLI code each moved into parts of their own." },
  { date: "2026-12-24", kind: "fix", text: "Version 2.7.1: a chat with background work still running no longer shows as Idle. In My setup, a big skill that several accounts link to no longer shows \"Differs\" against itself, the map header says things once, and the store is the app's own folder." },
  { date: "2026-12-24", kind: "new", text: "Version 2.7.0: My setup, the new first tab of the Library. One scan, after you say yes, finds the skills, MCP servers, instructions, commands, agents and memory your Claude Code and Codex accounts already have. Adopt puts an item in one store that every account uses, and every change has an Undo." },
  { date: "2026-12-24", kind: "new", text: "Version 2.6.0: Workflows, off until you turn it on in Settings. A short list of AI steps, approvals and checks that you start by hand. It runs on your own Claude API key or a custom provider, never on a plan login, and pauses to ask you at a spending limit you set." },
  { date: "2026-12-23", kind: "new", text: "Version 2.5.0: adding an account works first time. One sign-in per account, its model list right after sign-in, and the account on every page and linked Desktop at once. New in Shared setup: Project memory, so every Claude account knows the same things about each project." },
  { date: "2026-12-23", kind: "new", text: "Version 2.4.0: chats show each edit, read, search and tool on its own row, the model picker keeps itself up to date, and permission questions offer the terminal's own answers. On iPhone the chat stays on screen above the keyboard, and queued messages are safer: they never answer a question by themselves." },
  { date: "2026-12-22", kind: "new", text: "Version 2.3.2: phone chat tabs, a new Details panel, and redone Fleet, Library and Memory pages (all from 2.3.0). Queued messages are sent while you are in another chat, and a chat still working on a goal or loop is no longer closed as idle." },
  { date: "2026-12-22", kind: "new", text: "Version 2.3.1: phone chat tabs, a new Details panel, and redone Fleet, Library and Memory pages (all from 2.3.0). A chat still working on a goal or loop is no longer closed as idle, and a linked server's pages come first in the sidebar with their own icons." },
  { date: "2026-12-21", kind: "new", text: "Version 2.3.0: phone chat tabs, a Details panel with Files, Browser and Chats (also in split view), background work counts as running, a Terminal tab that keeps its last row in view, and redone Fleet, Library and Memory pages." },
  { date: "2026-12-21", kind: "new", text: "Version 2.2.1: the app opens faster, above all on a phone; New chat goes straight to an Open chats button once you are set up; and your open chat tabs match between your phone and your computer." },
  { date: "2026-12-16", kind: "new", text: "Version 2.2.0: Auto in the permission picker, a colour for each Space, New chat in right-click menus and straight into a Space, an optional chime when a chat finishes, New chat on a Linked Server with that Server's accounts and models, and the desktop app tells you when a new version is out." },
  { date: "2026-12-15", kind: "fix", text: "Version 2.1.1: every project in your project folders is listed, also on a big or slow disk, and the help pages say exactly what chat history is read." },
  { date: "2026-12-14", kind: "new", text: "Version 2.1.0: the first run finds your local projects, git or not, from your folders and chat history; Browse… opens your system's folder window; Spaces group chats your way; Move to project can make a new project." },
  { date: "2026-12-13", kind: "new", text: "Version 2.0.2: a machine tree in Fleet with folders, right-click menus, chat preview, a way back to your chat, and a tidier sidebar and chat header." },
  { date: "2026-12-09", kind: "new", text: "Version 2.0.1: a switch in Settings to allow Bypass perms on the desktop app, and security fixes for passkeys, the live browser and saved provider keys." },
  { date: "2026-12-07", kind: "new", text: "Version 2.0.0, the first public release: your own Claude Code, GitHub Copilot and OpenAI Codex, in a desktop app or on your own server." },
];

export const KIND_LABEL = { new: "New", fix: "Fixed", internal: "Under the hood" };

// ---- The capability gate: an entry about a feature only some engines have is dropped unless lib/features.js featureOn() allows that feature here.
/** What marks an entry as being about a gated feature, as [capability, RegExp[]]: the public build adds none. An entry may also say it itself ({ feature: name }),
 *  which counts first (the live list is made from PR titles, which carry no tag). @type {[string, RegExp[]][]} */
export const FEATURE_WORDS = [];
/** The gated feature an entry is about ("" for none): its own `feature` tag first, else the words of its text. */
export function privateFeatureOf(e) {
  if (!e) return "";
  if (PRIVATE_FEATURES.includes(e.feature)) return e.feature;
  const t = String(e.text || "");
  const hit = FEATURE_WORDS.find(([, res]) => res.some((re) => re.test(t)));
  return hit ? hit[0] : "";
}
/** The entries this screen may show: the ones about a gated feature only when on(name) says so (on = (name) => featureOn(name, gate)). */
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
