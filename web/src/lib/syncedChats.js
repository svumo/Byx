// Synced from devices: the read-only Session records paired Byx Desktops sent to this Server (GET /api/v2/synced, v2/synced.js) and what Fleet and the read-only view
// make of them. Pure helpers, no DOM, unit-tested in node.
import { baseName } from "./group.js";

export const SYNCED_ROUTE = "synced";
const SEP = "~";
/** One record's route id: "<device id>~<cli>~<sid>" (the three ids never hold a "~"). */
export const syncedId = (r) => (r ? [r.deviceId, r.cli, r.sid].join(SEP) : "");
export const syncedHash = (r) => "#/" + SYNCED_ROUTE + "/" + encodeURIComponent(syncedId(r));
/** A synced picture's URL (GET /api/v2/synced/image: console-only, by the device and the picture's SHA-256), or "" when either id is not well-formed. */
export const syncedImageSrc = (deviceId, sha) => (/^[A-Za-z0-9_-]{8,64}$/.test(String(deviceId || "")) && /^[0-9a-f]{64}$/.test(String(sha || "")) ? "/api/v2/synced/image?device=" + encodeURIComponent(deviceId) + "&sha=" + sha : "");
/** A route id back into its parts, or null when it is not one. */
export function parseSyncedId(id) {
  const p = String(id || "").split(SEP);
  if (p.length !== 3 || !/^[A-Za-z0-9_-]{8,64}$/.test(p[0]) || !/^(claude|codex|copilot)$/.test(p[1]) || !/^[0-9a-f-]{36}$/.test(p[2])) return null;
  return { deviceId: p[0], cli: p[1], sid: p[2] };
}

const str = (v, n) => String(v == null ? "" : v).slice(0, n);
const num = (v) => (Number.isFinite(+v) && +v > 0 ? +v : 0);
/** The server's answer -> { devices, records, accept? }: only well-formed rows; records newest first, each with its device's name. A desktop profile (no answer) is empty.
 *  accept (a Server only): the "Accept synced records" switch, { on, env } (env: BYX_SYNC decides, so the switch only shows it). */
export function cleanSynced(j) {
  if (!j || !j.ok) return { devices: [], records: [] };
  const devices = (Array.isArray(j.devices) ? j.devices : []).filter((d) => d && typeof d.id === "string" && d.id)
    .map((d) => ({ id: d.id, name: str(d.name, 80) || "Unknown device", os: str(d.os, 20), paired: d.paired === true, lastSync: num(d.lastSync), records: num(d.records), used: num(d.used), limit: num(d.limit), warn: d.warn === true }));
  const names = new Map(devices.map((d) => [d.id, d.name]));
  const records = (Array.isArray(j.records) ? j.records : []).filter((r) => r && names.has(r.deviceId) && /^(claude|codex|copilot)$/.test(r.cli) && typeof r.sid === "string")
    .map((r) => ({ deviceId: r.deviceId, deviceName: names.get(r.deviceId), cli: r.cli, sid: r.sid, name: str(r.name, 120), title: str(r.title, 200), cwd: str(r.cwd, 1000), model: str(r.model, 120), turns: num(r.turns), ended: r.ended === true, bytes: num(r.bytes), lastActiveAt: num(r.lastActiveAt), syncedAt: num(r.syncedAt) }))
    .sort((a, b) => (b.lastActiveAt || b.syncedAt) - (a.lastActiveAt || a.syncedAt));
  const accept = j.accept && typeof j.accept === "object" ? { accept: { on: j.accept.on !== false, env: j.accept.env === true } } : {};
  return { devices, records, ...accept };
}

export const syncedTitle = (r) => (r && (r.title || r.name || baseName(r.cwd))) || "Synced chat";
const CLI_NAME = { claude: "Claude Code", codex: "OpenAI Codex", copilot: "GitHub Copilot" };
export const cliName = (cli) => CLI_NAME[cli] || "Chat";

/** "2h ago" for the header tag ("just now" under a minute; "" without a time). */
export function agoText(ms, now = Date.now()) {
  ms = num(ms); if (!ms) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60); if (m < 60) return m + "m ago";
  const hr = Math.round(m / 60); if (hr < 24) return hr + "h ago";
  return Math.round(hr / 24) + "d ago";
}
/** "1.2 MB" (decimal, like the limits in Settings). */
export function sizeText(n) {
  n = num(n);
  if (n < 1000) return n + " B";
  const u = ["kB", "MB", "GB", "TB"]; let i = -1; do { n /= 1000; i++; } while (n >= 1000 && i < u.length - 1);
  return (n >= 10 ? Math.round(n) : Math.round(n * 10) / 10) + " " + u[i];
}
/** A device's line in Fleet: what state its Sync is in, in words. */
export function deviceHealth(d) {
  if (!d) return "";
  if (!d.paired) return "Device removed: its records stay here until you delete them";
  if (d.limit && d.used >= d.limit) return "Paused: its space here is full";
  if (d.warn) return "Over 80% of its space here";
  return "Syncing";
}
/** The records of one device, in the list's order. */
export const recordsOf = (records, deviceId) => (records || []).filter((r) => r.deviceId === deviceId);
