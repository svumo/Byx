"use strict";
// BYX_FAKE_SETUP_STEP=1 on the fake server: /api/v2/setup as v2/setup-scan.js answers it, for the "Scan my setup" step on New chat (web/src/ui/setupStep.js).
// The consent is off at the start and kept in memory. The scan answers a made-up inventory (counts only matter to the step).
//   BYX_FAKE_SETUP_STEP=fail: the scan answers 500.   =read: a Read only device (counts only, a POST is refused).   =granted: the consent is already on.
//   GET /fake/setup-step?hold=1 keeps the next scan waiting (the "Scanning" picture); ?hold=0 lets it go. ?fail=1 makes the scan answer 500, ?fail=0 not.
//   ?reset=1 puts everything back to the start. Every GET /fake/setup-step answers what was posted so far.
const MODE = process.env.BYX_FAKE_SETUP_STEP || "";
const COUNTS = { skill: 12, instructions: 2, command: 4, agent: 1, mcp: 5, memory: 3, folder: 9 };
let granted = MODE === "granted", at = 0, inventory = null, hold = false, fail = MODE === "fail";
const waiting = [], posts = [];
const body = (req) => new Promise((res) => { let s = ""; req.on("data", (d) => { s += d; if (s.length > 65536) req.destroy(); }); req.on("end", () => { try { res(JSON.parse(s || "{}")); } catch { res({}); } }); req.on("error", () => res({})); });

/** true when the request was answered here. json(res, code, object) is the fake server's own. */
function handle(req, res, p, u, json) {
  if (p === "/fake/setup-step") {
    if (u.searchParams.get("reset") === "1") { granted = MODE === "granted"; at = 0; inventory = null; hold = false; fail = MODE === "fail"; posts.length = 0; for (const f of waiting.splice(0)) f(); }
    if (u.searchParams.has("fail")) fail = u.searchParams.get("fail") === "1";
    if (u.searchParams.has("hold")) { hold = u.searchParams.get("hold") === "1"; if (!hold) for (const f of waiting.splice(0)) f(); }
    json(res, 200, { ok: true, granted, hold, posts }); return true;
  }
  if (p !== "/api/v2/setup") return false;
  const consent = { granted, at, who: granted ? "you" : "" };
  if (req.method === "GET") {
    if (MODE === "read") json(res, 200, { ok: true, device: true, access: "read", consent: { granted }, scannedAt: 0, counts: null });
    else json(res, 200, { ok: true, consent, scannedAt: inventory ? inventory.scannedAt : 0, inventory });
    return true;
  }
  if (req.method !== "POST") { json(res, 405, { ok: false, error: "POST only" }); return true; }
  body(req).then(async (m) => {
    posts.push(m);
    if (MODE === "read") return json(res, 403, { ok: false, error: "This device can only read.", code: "read-only" });
    if (m.op === "consent" && typeof m.granted === "boolean") { granted = m.granted; at = granted ? Date.now() : 0; if (!granted) inventory = null; return json(res, 200, { ok: true, consent: { granted, at, who: granted ? "you" : "" } }); }
    if (m.op === "scan") {
      if (!granted) return json(res, 403, { ok: false, error: "Press Scan my setup first.", code: "consent" });
      if (hold) await new Promise((r) => waiting.push(r));
      if (fail) return json(res, 500, { ok: false, error: "internal error" });
      inventory = { scannedAt: Date.now(), accounts: [], store: { dir: "~/.byx/shared", exists: false, git: false, fixedByEnv: false }, sharedFolders: [], counts: COUNTS, items: [] };
      return json(res, 200, { ok: true, consent: { granted, at, who: "you" }, scannedAt: inventory.scannedAt, inventory });
    }
    return json(res, 400, { ok: false, error: "bad op: must be consent or scan", code: "bad" });
  });
  return true;
}
module.exports = { handle, COUNTS };
