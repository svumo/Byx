"use strict";
// Security screen backend (canvas: Security.dc.html). Three things, all behind the identity and step-up gates server.js applies before V2.handleApi:
//   GET  /api/v2/security        who is unlocked until when, the audit log, what was decided today, the panic checklist
//   POST /api/v2/security/lock   lock THIS browser now (clears its step-up cookie)
//   POST /api/v2/security/panic  { confirm: "cut off access" }: lock every device, stop every agent, close every connection (see server.js panicNow)
// The audit log is an append-only JSON-lines file (data/audit.jsonl) of things that matter: unlock/lock, shipping a quick change, approvals and rejections, panic.
// Entries are { at, kind, what, who, res }. Text from outside (task titles, request text) is cut to one short line and never rendered as markup by the UI.
const fs = require("fs"), path = require("path");
const { clearCookie } = require("../stepup");
const { isHttps } = require("../gate");

const KEEP = 2000, ONE = (s, n = 140) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const RES = ["ok", "blocked", "rejected", "rolled back", "failed", "info"];

const CHECKLIST = [
  { id: "agents", title: "Agents and terminals are stopped", note: "Done by the panic switch. Terminals can be resumed later." },
  { id: "unlock", title: "Every unlocked device is locked again", note: "Done by the panic switch. Everyone has to unlock again." },
  { id: "network", title: "Take pi-web off the network", note: "On the host: powershell -File panic.ps1 (add -DryRun to preview). It removes the tailscale serve entries and stops the scheduled task." },
  { id: "claude", title: "Sign the Claude accounts out and in again", note: "For spare, work and personal: claude auth logout, then claude auth login. This ends any copied session." },
  { id: "keys", title: "Rotate keys the host could read", note: "GitHub token (gh auth), any API keys in project .env files, SSH keys in ~/.ssh, and the pi-web token file." },
  { id: "totp", title: "Replace your authenticator and passkeys", note: "Security in the drawer, or /2fa: Reset makes a new QR. Remove passkeys you no longer trust." },
  { id: "tailscale", title: "Check the tailnet", note: "Remove devices you do not know from the Tailscale admin page, and expire their keys." },
  { id: "back", title: "Bring it back", note: "Enable-ScheduledTask pi-web; Start-ScheduledTask pi-web, then add the tailscale serve entries again (see SECURITY.md)." },
];

function createSecurity({ dataDir, stepUp, sendJson, needPost, readJson, loginOf = () => "", panic = null, log = () => {}, now = Date.now, bcast = () => {}, aboutFile = path.join(__dirname, "..", "deployed.json"), uptime = () => process.uptime() }) {
  const file = path.join(dataDir, "audit.jsonl");
  // What is running: scripts/deploy.ps1 writes deployed.json (commit, subject, time) after a healthy restart; the server adds when THIS process started. Missing or unreadable marker = null.
  function aboutInfo() {
    let d = null;
    try { const j = JSON.parse(fs.readFileSync(aboutFile, "utf8")); if (j && typeof j === "object") d = { commit: String(j.commit || "").replace(/[^0-9a-f]/gi, "").slice(0, 40), subject: String(j.subject || "").slice(0, 140), at: Number.isFinite(+j.at) && +j.at > 0 ? +j.at : null, restarted: j.restarted !== false }; } catch { /* no marker yet */ }
    return { deployed: d, startedAt: Math.round(now() - uptime() * 1000) };
  }
  let entries = null;
  const load = () => {
    if (entries) return entries;
    entries = [];
    try { for (const line of fs.readFileSync(file, "utf8").split("\n")) { if (!line) continue; try { const e = JSON.parse(line); if (e && typeof e.at === "number" && e.what) entries.push(e); } catch { /* skip a torn line */ } } } catch { /* none yet */ }
    if (entries.length > KEEP) { entries = entries.slice(-KEEP); try { fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join("\n") + "\n"); } catch { /* keep going */ } }
    return entries;
  };
  function record({ kind = "event", what, who = "", res = "ok" }) {
    const e = { at: now(), kind: ONE(kind, 20), what: ONE(what), who: ONE(who, 80), res: RES.includes(res) ? res : "info" };
    if (!e.what) return null;
    load().push(e); if (entries.length > KEEP + 100) entries = entries.slice(-KEEP);
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.appendFileSync(file, JSON.stringify(e) + "\n"); } catch (er) { log("audit: could not write: " + er.message); }
    return e;
  }
  // A tap on the server's broadcast: turns the events that matter into audit lines. Everything else is ignored.
  function observe(m) {
    if (!m || typeof m !== "object") return;
    // Quick change broadcasts { event: <display text>, code: <what happened> }. Only the code decides what is audited; the text is for people and may change freely.
    if (m.type === "quick_update" && m.change && typeof m.code === "string") {
      const c = m.change, pr = c.ship && c.ship.pr ? " #" + c.ship.pr.number : "", code = m.code;
      if (code === "shipping") record({ kind: "quick", what: "Quick change on " + c.project + " is shipping", who: (c.ship && c.ship.by) || "", res: "info" });
      else if (code === "merged" || code === "deployed") record({ kind: "quick", what: "PR" + pr + " squash-merged to main" + (code === "deployed" ? " and deployed" : ""), who: "Quick change · " + c.project, res: "ok" });
      else if (code === "ship_failed") record({ kind: "quick", what: "Quick change on " + c.project + " stopped: " + ONE(c.reason, 80), who: "Quick change", res: "failed" });
      else if (code === "ready") record({ kind: "quick", what: "PR" + pr + " is ready, not merged", who: "Quick change · " + c.project, res: "info" });
    }
    if (m.type === "task_update" && m.task && m.event && m.event.type === "answered") {
      const t = String(m.event.text || "");
      if (/^(Approved|Rejected)$/.test(t)) record({ kind: "decision", what: (t === "Approved" ? "Approved " : "Rejected ") + ONE(m.task.title || "a task", 90), who: "you", res: t === "Approved" ? "ok" : "rejected" });
      else if (/^Permission: /.test(t)) record({ kind: "decision", what: "Command permission for " + ONE(m.task.title || "a task", 70) + ": " + ONE(t.slice(12), 30), who: "you", res: /deny/.test(t) ? "rejected" : "ok" });
    }
  }
  // The typed events the access gate emits (gate.js, stepup.js, passkeys.js): { type, ident?, ... }. Nothing parses log text any more.
  // A refusal for the same caller and reason is written at most once a minute, so a script hammering the door cannot flood the log.
  // Enrolling an authenticator ("totp_enrolled": the first code from a pending secret) is deliberately NOT an unlock.
  const lastBlocked = new Map(), loginOfIdent = (id) => String(id || "").split("|")[0];
  const BLOCKED_WHAT = { identity: "Sign-in from an unknown device or login", token: "Local API call refused: wrong or missing token, or not from this machine", stepup: "Request refused: second factor not passed", csrf: "Request refused: it failed the same-origin / request-header guard", origin: "Connection refused: not from one of our pages (wrong or missing Origin)", path: "Connection refused: not a socket path pi-web serves" };
  function observeEvent(e) {
    if (!e || typeof e !== "object") return null;
    switch (e.type) {
      case "unlocked": return record({ kind: "unlock", what: "Unlocked" + (e.method === "passkey" ? " with passkey" + (e.name ? " " + e.name : "") : " with a code") + " for " + Math.round((+process.env.PI_WEB_STEP_HOURS || 24)) + " hours", who: loginOfIdent(e.ident), res: "ok" });
      case "lockout": return record({ kind: "unlock", what: "Too many wrong codes: locked for a few minutes", who: loginOfIdent(e.ident), res: "blocked" });
      case "global_lockout": return record({ kind: "unlock", what: "Too many wrong codes from everywhere: locked for 15 minutes", who: "everyone", res: "blocked" });
      case "revoke_all": return record({ kind: "unlock", what: "All unlock cookies were revoked", who: "you", res: "ok" });
      case "totp_enrolled": return record({ kind: "setup", what: e.replaced ? "Authenticator replaced (first code from the new one accepted)" : "Authenticator turned on (first code accepted)", who: loginOfIdent(e.ident), res: "ok" });
      case "pending_secret": return record({ kind: "setup", what: e.action === "cancel" ? "A pending authenticator was cancelled" : "A new authenticator QR was made, not active until its first code is entered", who: loginOfIdent(e.ident), res: "info" });
      case "passkey_registered": return record({ kind: "setup", what: "Passkey added: " + ONE(e.name, 40) + " (" + (+e.count || 0) + " in total)", who: loginOfIdent(e.ident), res: "ok" });
      case "passkey_removed": return record({ kind: "setup", what: "Passkey removed (" + (+e.count || 0) + " left)", who: loginOfIdent(e.ident), res: "ok" });
      case "blocked": {
        const k = ONE(e.who, 80) + "|" + (e.why || "identity"), t = now(); if (lastBlocked.has(k) && t - lastBlocked.get(k) < 60000) return null;
        lastBlocked.set(k, t); if (lastBlocked.size > 200) lastBlocked.clear();
        return record({ kind: "access", what: BLOCKED_WHAT[e.why] || BLOCKED_WHAT.identity, who: ONE(e.who, 80) || "unknown", res: "blocked" });
      }
      default: return null;
    }
  }
  const dayStart = () => { const d = new Date(now()); d.setHours(0, 0, 0, 0); return d.getTime(); };
  function unlockInfo(req) {
    const enabled = !!(stepUp && stepUp.enabled()), unlocked = enabled ? !!stepUp.valid(req) : false;
    const exp = enabled && unlocked && stepUp.expiryOf ? stepUp.expiryOf(req) : 0;
    return { enabled, unlocked, until: exp || null, methods: stepUp && stepUp.methods ? stepUp.methods() : {} };
  }

  async function handleApi(req, res, url) {
    const p = url.pathname;
    try {
      if (p === "/api/v2/security") {
        if (req.method !== "GET") return sendJson(res, 405, { ok: false, error: "GET only" });
        const all = load(), t0 = dayStart();
        return sendJson(res, 200, { ok: true, unlock: unlockInfo(req), audit: all.slice(-60).reverse(), handled: all.filter((e) => e.at >= t0 && (e.kind === "decision" || e.kind === "quick") && e.res !== "info").slice(-30).reverse(), checklist: CHECKLIST, panicReady: typeof panic === "function", about: aboutInfo() });
      }
      if (p === "/api/v2/security/lock") {
        if (!needPost(req, res)) return;
        record({ kind: "unlock", what: "Locked this browser", who: loginOf(req) || "you", res: "ok" });
        res.setHeader("Set-Cookie", clearCookie(isHttps(req)));
        return sendJson(res, 200, { ok: true });
      }
      if (p === "/api/v2/security/panic") {
        if (!needPost(req, res)) return;
        if (typeof panic !== "function") return sendJson(res, 501, { ok: false, error: "the panic switch is not wired on this server", code: "unsupported" });
        const b = await readJson(req, 2048);
        if (String(b.confirm || "").trim().toLowerCase() !== "cut off access") return sendJson(res, 400, { ok: false, error: 'type "cut off access" to confirm', code: "confirm_required" });
        record({ kind: "panic", what: "Panic switch pressed: access cut off", who: loginOf(req) || "you", res: "ok" });
        let actions; try { actions = await panic({ by: loginOf(req) }); } catch (e) { record({ kind: "panic", what: "Panic switch hit an error: " + ONE(e.message, 100), res: "failed" }); return sendJson(res, 500, { ok: false, error: "the panic switch failed part way: " + ONE(e.message, 160) }); }
        for (const a of actions || []) record({ kind: "panic", what: a, who: "panic switch", res: "ok" });
        res.setHeader("Set-Cookie", clearCookie(isHttps(req)));
        return sendJson(res, 200, { ok: true, actions: actions || [], checklist: CHECKLIST });
      }
      return sendJson(res, 404, { ok: false, error: "not found" });
    } catch (e) {
      const msg = ONE(e && e.message, 160);
      return sendJson(res, /^bad json|too large/.test(msg) ? 400 : 500, { ok: false, error: msg });
    }
  }
  const matches = (p) => p === "/api/v2/security" || p.startsWith("/api/v2/security/");
  return { matches, handleApi, record, observe, observeEvent, list: () => load().slice(), CHECKLIST };
}

module.exports = { createSecurity, CHECKLIST };
