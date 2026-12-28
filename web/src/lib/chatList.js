// The sidebar's chat list (the redesign, ui/sidebar.js): the chats in three groups, Running, Needs you and Recent, each one foldable (kept in this browser);
// the filter chips the search button shows (All, Running, Needs you, one per project); and the second line of a row: "demo · Running · 1 sub-agent".
// Pure (no DOM), unit-tested in test/v2-chat-list.test.js.
import { statusOf, recentChats } from "./group.js";
import { activityOf, runningText } from "./activity.js";
import { chatKey } from "./spaces.js";

export const GROUPS_CLOSED_KEY = "byx.v2.sidebar.chatGroupsClosed";      // the folded groups ("pinned", "running", "needs", "recent"), JSON array, kept in this browser
export const GROUPS = [["running", "Running"], ["needs", "Needs you"], ["recent", "Recent"]];

/** The group a chat goes in: running (also with only background work left, lib/activity.js), needs (waiting on you), or recent (the rest). */
export function groupOf(s) {
  const st = statusOf(s);
  return st === "running" ? "running" : st === "needs" ? "needs" : "recent";
}

/**
 * chats: the rows (sidebar sessions). keep(s): the filter (chips, search). -> [{ key, name, chats, more }] in GROUPS order, empty groups left out.
 * pinned (chatKey() values, lib/pins.js): those chats make a first group "Pinned", in pin order and never cut, and are in no other group.
 * Running and Needs you are newest first and never cut; Recent shows the `max` newest (more: how many past it), unless all is set.
 */
export function chatGroups(chats, { keep = () => true, max = 8, all = false, pinned = [] } = {}) {
  let pool = (chats || []).filter((s) => s && keep(s));
  const out = [], byKey = new Map(pool.map((s) => [chatKey(s), s])), top = [...new Set(pinned)].map((k) => byKey.get(k)).filter(Boolean);
  if (top.length) {
    out.push({ key: "pinned", name: "Pinned", chats: top, count: top.length, more: 0 });
    const taken = new Set(top);
    pool = pool.filter((s) => !taken.has(s));
  }
  for (const [key, name] of GROUPS) {
    const mine = pool.filter((s) => groupOf(s) === key);
    if (!mine.length) continue;
    const r = recentChats(mine, key === "recent" && !all ? max : mine.length);
    out.push({ key, name, chats: r.shown, count: mine.length, more: r.more });
  }
  return out;
}

/** The status words on a row's second line (and the phone tab sheet's): "Running · 1 sub-agent", "Needs you", "Idle" ... */
export function statusLine(s) {
  const st = statusOf(s);
  if (st === "running") return runningText(activityOf(s));
  return ({ needs: "Needs you", failed: "Failed", ready: "Ready", stopped: "Stopped", idle: "Idle" })[st] || "Idle";
}
/** A row's second line: the project (when it has one), then the status words. */
export const rowSub = (s, project) => [project || "", statusLine(s)].filter(Boolean).join(" \u00b7 ");

/** The filter chips: All, Running, Needs you, then one per project that has a chat ({ key: "p:<project key>", label }), in the order given. */
export function chatChips(projects) {
  const seen = new Set(), out = [{ key: "all", label: "All" }, { key: "running", label: "Running" }, { key: "needs", label: "Needs you" }];
  for (const p of projects || []) { if (!p || !p.key || seen.has(p.key)) continue; seen.add(p.key); out.push({ key: "p:" + p.key, label: p.name || p.key }); }
  return out;
}
/** Does chat s pass chip `chip`? projectKey(s): the key of its project ("" for none). */
export function chipKeeps(chip, s, projectKey) {
  if (!chip || chip === "all") return true;
  if (chip === "running" || chip === "needs") return groupOf(s) === chip;
  return chip.startsWith("p:") && projectKey(s) === chip.slice(2);
}

/** The folded groups kept in this browser -> a Set (a bad value: none folded). */
export function readClosed(raw) {
  try { const v = JSON.parse(raw || "[]"); return new Set(Array.isArray(v) ? v.filter((x) => x === "pinned" || GROUPS.some(([k]) => k === x)) : []); } catch { return new Set(); }
}
