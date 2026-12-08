// Pure helpers behind Settings > Server usage (ui/usage.js): number formats, the points of a sparkline, merging the server's pushes into what the page holds,
// and the rows of the tables. No DOM, so they are unit-tested in node (test/v2-server-usage-data.test.js). The shapes are in src/sysstats/types.ts (UsageReply, Snapshot, MinutePoint).
import { meterLevel } from "./group.js";

/** How many points each history keeps on the page: an hour of minutes, five minutes of 5 s samples (the server keeps the same). */
export const MINUTES = 60, LIVE = 60;
const ok = (n) => typeof n === "number" && Number.isFinite(n);

/** Bytes as people read them: 512 B, 3.4 KiB, 12 MiB, 15.6 GiB. Not known: a dash. */
export function fmtBytes(n) {
  if (!ok(n)) return "–";
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let v = Math.max(0, n), i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return (i === 0 ? String(Math.round(v)) : v < 10 ? v.toFixed(1) : String(Math.round(v))) + " " + units[i];
}
/** A rate in bytes per second: "1.2 MiB/s". */
export const fmtRate = (n) => (ok(n) ? fmtBytes(n) + "/s" : "–");
/** A percentage, rounded: "34%". */
export const fmtPct = (n) => (ok(n) ? Math.round(n) + "%" : "–");
/** Uptime in seconds as the two largest units: "3d 4h", "4h 12m", "12m". */
export function fmtUptime(s) {
  if (!ok(s)) return "–";
  const m = Math.floor(Math.max(0, s) / 60), hr = Math.floor(m / 60), d = Math.floor(hr / 24);
  return d ? d + "d " + (hr % 24) + "h" : hr ? hr + "h " + (m % 60) + "m" : m + "m";
}

/** Bars and meters: amber from 75%, red from 90% (the meter's own rule); not known is plain. */
export const levelOf = (pct) => (ok(pct) ? meterLevel(pct) : "ok");

/**
 * The lines of a sparkline: values left to right across w x h, 0 at the bottom and max (default: the largest value, at least 1) at the top. A null splits the line,
 * so each run of known values is its own list of [x, y]. Only whole numbers come out, so the markup has no long decimals. Values above max sit on the top edge.
 */
export function sparkPoints(values, { w = 240, h = 40, max } = {}) {
  const vs = Array.isArray(values) ? values : [], top = ok(max) && max > 0 ? max : Math.max(1, ...vs.filter(ok));
  const step = vs.length > 1 ? w / (vs.length - 1) : 0, out = [];
  let run = null;
  vs.forEach((v, i) => {
    if (!ok(v)) { run = null; return; }
    if (!run) { run = []; out.push(run); }
    run.push([Math.round(i * step), Math.round(h - (Math.min(Math.max(v, 0), top) / top) * h)]);
  });
  return out;
}

/** One value per minute of the last hour, oldest first, placed by time: a minute the server has no point for is null (a gap, not a squeeze). */
export function minuteSeries(points, key, now, n = MINUTES) {
  const out = new Array(n).fill(null);
  // The newest slot is the newest point while it is fresh (under 90 s old), else the minute ending now (the sampler stopped: the line runs out before the edge).
  // Points are about 60 s apart give or take the timer, so a point's slot is its distance from that reference rounded to whole minutes: two points never share one.
  let newest = -Infinity; for (const p of points || []) if (p && p.t > newest) newest = p.t;
  const ref = now - newest < 90000 ? newest : now;
  for (const p of points || []) {
    const ago = Math.max(0, Math.round((ref - p.t) / 60000)), i = n - 1 - ago;
    if (i >= 0 && i < n && ok(p[key])) out[i] = p[key];
  }
  return out;
}

/** The page's copy of GET /api/v2/server-usage with a live snapshot pushed in: it becomes the current one and joins the live history (a repeat of the same moment replaces it). */
export function mergeLive(data, snapshot, cap = LIVE) {
  if (!data || !snapshot) return data;
  const live = ((data.history && data.history.live) || []).filter((s) => s.t !== snapshot.t && s.t < snapshot.t);
  const cur = data.snapshot && data.snapshot.t > snapshot.t ? data.snapshot : snapshot;
  return { ...data, snapshot: cur, now: Math.max(data.now || 0, snapshot.t), history: { minute: (data.history && data.history.minute) || [], live: [...live, snapshot].sort((a, b) => a.t - b.t).slice(-cap) } };
}
/** The same for a minute point: it joins the hour (one point per moment, oldest first, at most cap). */
export function mergeMinute(data, minute, cap = MINUTES) {
  if (!data || !minute) return data;
  const list = ((data.history && data.history.minute) || []).filter((p) => p.t !== minute.t);
  // now moves on to the point's time too: minuteSeries places points by now, and a live sample up to 5 s older would put this minute and the last one in the same slot
  return { ...data, now: Math.max(data.now || 0, minute.t || 0), history: { live: (data.history && data.history.live) || [], minute: [...list, minute].sort((a, b) => a.t - b.t).slice(-cap) } };
}

/** The top processes, busiest first: by CPU (then memory) or by memory (then CPU); the pid settles a tie so the order never jumps between samples. */
export function sortProcs(top, by = "cpu") {
  const c = (p) => (ok(p.cpu) ? p.cpu : 0), r = (p) => (ok(p.rss) ? p.rss : 0);
  return [...(top || [])].sort((a, b) => (by === "mem" ? r(b) - r(a) || c(b) - c(a) : c(b) - c(a) || r(b) - r(a)) || a.pid - b.pid);
}

/** Disk rows: used as a share of what you can use (used / (used + avail), as df counts it), the root first, then the fullest. */
export function diskRows(disks) {
  return (disks || []).map((d) => {
    const room = (d.used || 0) + (d.avail || 0), pct = room > 0 ? (d.used / room) * 100 : null;
    return { mount: d.mount, fs: d.fs, used: d.used, total: d.total, avail: d.avail, pct, level: levelOf(pct), inodesPct: ok(d.inodesPct) ? d.inodesPct : null };
  }).sort((a, b) => (b.mount === "/") - (a.mount === "/") || (b.pct || 0) - (a.pct || 0) || String(a.mount).localeCompare(String(b.mount)));
}

/** Pressure rows: CPU some, Memory some and full, IO some and full, each with the 10 s, 60 s and 300 s averages (percent of time stalled). Lines the kernel does not give are left out. */
export function psiRows(psi) {
  if (!psi) return [];
  const out = [];
  for (const [res, name] of [["cpu", "CPU"], ["memory", "Memory"], ["io", "IO"]]) {
    const k = psi[res]; if (!k) continue;
    for (const kind of ["some", "full"]) {
      const v = k[kind]; if (!Array.isArray(v)) continue;
      out.push({ name, kind, avg10: v[0], avg60: v[1], avg300: v[2], level: levelOf(v[0] * 2) });      // stalled half the time already reads as hot
    }
  }
  return out;
}
