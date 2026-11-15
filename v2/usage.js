"use strict";
// One server-side poll of every account's usage (about once a minute), cached and pushed to all screens, plus the swap suggestion.
// `load()` returns the same sections the existing "usage" ws message uses (usage-popup/data.ts loadUsage): [{ id, title, subtitle?, meters: [{ label, percent, resetAt? }], error? }].
// Nothing here talks to Anthropic itself; if load() throws the last good numbers stay and are marked stale.

const num = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);

// Section -> account row the UI can use directly.
//   id: "spare" | "work" | "personal" | "glm" | "github";  kind: "claude" | "glm" | "github" | "other"
//   pct5h/resetAt: the short window (Claude "5h"; for other providers the first meter);  pct7d/resetAt7d: the weekly one when there is one
function normalize(sections) {
  return (Array.isArray(sections) ? sections : []).filter((s) => s && typeof s.id === "string").map((s) => {
    const m = /^claude-(.+)$/.exec(s.id);
    const kind = m ? "claude" : s.id === "glm" ? "glm" : s.id === "github" ? "github" : "other";
    const meters = (Array.isArray(s.meters) ? s.meters : []).map((x) => ({ label: String(x.label || ""), percent: num(x.percent), ...(num(x.resetAt) ? { resetAt: x.resetAt } : {}) })).filter((x) => x.percent !== null);
    const five = meters.find((x) => /^5\s*h/i.test(x.label)) || meters.find((x) => /session|five/i.test(x.label)) || meters[0] || null;
    const week = meters.find((x) => /^7\s*d$/i.test(x.label)) || meters.find((x) => /week/i.test(x.label)) || null;
    const row = { id: m ? m[1] : s.id, kind, name: String(s.title || s.id), pct5h: five ? Math.round(five.percent) : null, pct7d: week ? Math.round(week.percent) : null, meters };
    if (s.subtitle) row.subtitle = String(s.subtitle);
    if (five && five.resetAt) row.resetAt = five.resetAt;
    if (week && week.resetAt) row.resetAt7d = week.resetAt;
    if (s.error) row.error = String(s.error).slice(0, 200);
    return row;
  });
}

// When the account a chat is on is at or over `threshold`, suggest the account of the same kind with the most headroom
// (it must itself be under the threshold, have numbers and no error). -> { from, to, fromPct, toPct, reason } or null.
function suggestSwap(accounts, { current, threshold = 90 } = {}) {
  const list = Array.isArray(accounts) ? accounts : [];
  const cur = list.find((a) => a.id === current);
  if (!cur || cur.pct5h === null || cur.pct5h === undefined || cur.pct5h < threshold) return null;
  const to = list.filter((a) => a.id !== cur.id && a.kind === cur.kind && !a.error && a.pct5h !== null && a.pct5h !== undefined && a.pct5h < threshold)
    .sort((a, b) => a.pct5h - b.pct5h || a.id.localeCompare(b.id))[0];
  if (!to) return null;
  return { from: cur.id, to: to.id, fromPct: cur.pct5h, toPct: to.pct5h, reason: cur.id + " is at " + cur.pct5h + "% of its 5h limit; " + to.id + " has " + (100 - to.pct5h) + "% free" };
}

// Every row carries its own suggestion (or null), so the page never repeats the rule: `suggest: { from, to, fromPct, toPct, reason } | null`.
const withSuggest = (rows) => rows.map((a) => ({ ...a, suggest: suggestSwap(rows, { current: a.id }) }));

function createUsagePoller({ load, intervalMs = 60000, now = Date.now, onUpdate = () => {}, log = () => {}, setTimer = setInterval, clearTimer = clearInterval }) {
  let state = { accounts: [], at: 0, stale: true }, timer = null, inflight = null;
  const get = () => ({ accounts: state.accounts.map((a) => ({ ...a, meters: a.meters.map((m) => ({ ...m })) })), at: state.at, stale: state.stale });
  function poll() {
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        const accounts = withSuggest(normalize(await load()));
        state = { accounts, at: now(), stale: false };
        try { onUpdate(get()); } catch (e) { log("usage onUpdate: " + e.message); }
      } catch (e) { state = { ...state, stale: true }; log("usage poll failed: " + String((e && e.message) || e).slice(0, 200)); }
      finally { inflight = null; }
    })();
    return inflight;
  }
  function start() { if (timer) return; poll(); timer = setTimer(poll, intervalMs); if (timer && timer.unref) timer.unref(); }
  function stop() { if (timer) { clearTimer(timer); timer = null; } }
  return { start, stop, poll, get };
}

module.exports = { normalize, suggestSwap, withSuggest, createUsagePoller };
