#!/usr/bin/env node
"use strict";
// Answers permission cards through Byx, the way a person pressing the card's button does: one /ws (the console's socket), every terminal in --ids opened with
// v2_term_open, and when one says needs_you with numbered options it sends v2_term_answer with the option a person would press to let the work go on
// ("Yes, and don't ask again ..." when there is one, else "Yes", else the first). Never a bypass: it only answers what Byx shows on the card.
// Each card and its answer go to <root>/out/approvals.jsonl (the time from the card appearing to Byx acknowledging the answer included).
//   node scripts/stress/approve.js --ids t1,t2 [--root <dir>]     (runs until killed; a terminal id added to <root>/out/approve.ids is opened too)
const fs = require("fs"), path = require("path"), WebSocket = require("ws");
const argv = process.argv.slice(2), opt = {}; for (let i = 0; i < argv.length; i += 2) opt[argv[i].replace(/^--/, "")] = argv[i + 1];
const ROOT = path.resolve(opt.root || path.join(__dirname, "..", "..", ".."));
const OUT = path.join(ROOT, "out"), LOG = path.join(OUT, "approvals.jsonl"), IDS = path.join(OUT, "approve.ids");
const ses = JSON.parse(fs.readFileSync(path.join(ROOT, "inst", opt.session || "session.json"), "utf8"));
const ids = new Set(String(opt.ids || "").split(",").filter(Boolean));
const log = (o) => fs.appendFileSync(LOG, JSON.stringify({ t: Date.now(), ...o }) + "\n");
function pick(options) {
  const o = (options || []).filter((x) => x && Number.isInteger(x.n));
  return o.find((x) => /^yes/i.test(x.label) && /don.t ask again|always|for this session|all edits/i.test(x.label)) || o.find((x) => /^yes/i.test(String(x.label))) || o[0] || null;
}
let ws, csrf = "", opened = new Set();
const answered = new Map();      // id -> needs.at answered
const current = new Map();       // id -> the needs object Byx shows now
const asked = new Map();         // rid -> id of the terminal an answer went to
function go() {
  ws = new WebSocket("ws://127.0.0.1:" + ses.port + "/ws", { headers: { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.1.1.1", origin: "http://127.0.0.1:" + ses.port, host: "127.0.0.1:" + ses.port, cookie: ses.cookie } });
  opened = new Set();
  ws.on("message", (d) => {
    let m; try { m = JSON.parse(String(d)); } catch { return; }
    if (m.type === "csrf") { csrf = m.token; openAll(); return; }
    if (m.type === "v2_term_ack" && m.rid) { asked.delete(m.rid); log({ ack: m.id, ok: m.ok !== false, error: m.error || null, rid: m.rid }); return; }
    if (m.type === "v2_term_error" && asked.has(m.rid)) {
      const id = asked.get(m.rid); asked.delete(m.rid); log({ error: m.error || null, code: m.code || null, id, rid: m.rid });
      if (m.code === "no_prompt") { answered.delete(id); consider(id); }      // nothing was pressed: answer it again when it still shows
      return;
    }
    const s = m.summary || m;
    const id = m.id || s.id; if (!id || !ids.has(id) || !s.status) return;
    if (s.status === "needs_you" && s.needs && s.needs.at) current.set(id, s.needs); else current.delete(id);
    consider(id);
  });
  ws.on("close", () => setTimeout(go, 1000)); ws.on("error", () => {});
}
function consider(id) {
  const nd = current.get(id); if (!nd || answered.get(id) === nd.at) return;
  answered.set(id, nd.at);
  if (nd.kind === "startup" || !pick(nd.options)) { log({ id, needs: nd.kind || "permission", unanswered: true, q: String(nd.question || nd.message || "").slice(0, 160), options: (nd.options || []).map((x) => x.n + " " + x.label) }); return; }
  setTimeout(() => {      // a person's reaction time, roughly; the list may be another one by then (the hook's answers first, the terminal's own once read), so what shows now is answered
    const now = current.get(id), o = now && pick(now.options);
    if (!o || now.at !== nd.at || ws.readyState !== 1) { if (answered.get(id) === nd.at) answered.delete(id); if (now && now.at !== nd.at) consider(id); return; }
    const rid = "a" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6); asked.set(rid, id);
    ws.send(JSON.stringify({ type: "v2_term_answer", id, choice: "option", n: o.n, label: o.label, ...(now.sig ? { sig: now.sig } : {}), csrf, rid }));
    log({ id, kind: now.kind || "permission", via: now.via || "screen", tool: now.tool || null, q: String(now.question || now.message || "").slice(0, 160), answer: o.n + " " + o.label, waitedMs: Date.now() - now.at, rid });
  }, 800);
}
function openAll() { for (const id of ids) if (!opened.has(id) && ws.readyState === 1) { ws.send(JSON.stringify({ type: "v2_term_open", id, limit: 5, csrf })); opened.add(id); } }
setInterval(() => { try { for (const id of fs.readFileSync(IDS, "utf8").split(/[\s,]+/).filter(Boolean)) ids.add(id); } catch { /* none */ } openAll(); }, 3000);
go();
