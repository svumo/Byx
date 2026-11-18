"use strict";
// A stand-in for the pi-web server, only for looking at the v2 terminal chat in a browser without a real Claude Code terminal
// (so no account usage is spent). It serves the built console (public/v2) and replays the captured fixtures in this folder over
// the same /ws messages the terminal bridge speaks (v2/terminal-bridge.README.md). Nothing here is used by the real server.
//   node test/fixtures/v2-term/fake-server.js [port]      (default 8618; run `npm run web:build` first)
const http = require("http"), fs = require("fs"), path = require("path");
const { WebSocketServer } = require("ws");
const T = require("../../../v2/transcript.js");

const PORT = +process.argv[2] || 8618, ROOT = path.join(__dirname, "..", "..", "..", "public");
const norm = T.createNormalizer(); norm.push(fs.readFileSync(path.join(__dirname, "transcript-real.jsonl"), "utf8"));
const real = norm.items();
const now = Date.now(), t0 = (m) => now - m * 60000;
const tool = (id, name, label, input, status = "done", out = "ok", decision = "once") => ({ type: "tool_use", id, name, label, input, status, result: status === "running" ? null : { text: out, isError: status === "error", decision } });
const asst = (id, at, blocks) => ({ type: "message", id, role: "assistant", at, model: "claude-sonnet-5-5", sidechain: false, blocks, usage: { input: 2, output: 80, cacheWrite: 900, cacheRead: 41000 } });
const user = (id, at, text) => ({ type: "message", id, role: "user", at, sidechain: false, blocks: [{ type: "text", text }] });

const long = [
  user("u1", t0(60), "Make the usage bars on Fleet thicker, then check it at 1280 wide."),
  asst("a1", t0(59), [{ type: "thinking", text: "The strip lives in web/src/ui/fleet.js. I should read it before touching the CSS." }, tool("k1", "Read", "web/src/ui/fleet.js", { file_path: "web/src/ui/fleet.js" }, "done", "...file text..."), tool("k2", "Grep", "meter", { pattern: "meter" }, "done", "web/src/components.css:41: .meter {")]),
  asst("a2", t0(58), [{ type: "text", text: "I changed the strip in `web/src/components.css` and I'm checking the layout now.\n\n| width | before | after |\n|---|---|---|\n| bar | 4px | 8px |" }, tool("k3", "Edit", "components.css", { file_path: "web/src/components.css", old_string: "height: 5px", new_string: "height: 8px" }, "done", "The file has been updated.")]),
  { type: "message", id: "s1", role: "assistant", at: t0(58), sidechain: true, blocks: [{ type: "text", text: "subagent chatter" }] },
  { type: "turn_end", id: "te1", at: t0(57), durationMs: 94000 },
  { type: "swap", id: "swap-1", at: t0(30), from: "spare", to: "work" },
  user("u2", t0(29), "Carry on, and run the tests."),
  asst("a3", t0(28), [tool("k4", "Bash", "npm test", { command: "npm test" }, "error", "not ok 14 - v2 web: accent keeps 4.5:1 contrast\nexpected 4.5, got 4.21", "once")]),
  asst("a4", t0(27), [{ type: "text", text: "One test failed on contrast for `#4a62e0`. Fixing that now." }]),
  { type: "compact", id: "c1", at: t0(20), text: "Summary: made Fleet bars 8px; one contrast test failing." },
  { type: "turn_end", id: "te2", at: t0(19), durationMs: 41000 },
];

const T_ = {
  t1: { id: "t1", name: "Probe run", cwd: "C:\\work\\probe", project: null, account: "spare", model: "claude-sonnet-5-5", permissionMode: "default", source: "ui", status: "idle", needs: null, failure: null, live: true, pid: 4101, turns: 2, sid: "735fcb7c", title: "Create probe.txt", createdAt: t0(90), lastActiveAt: t0(2), items: real.slice() },
  t2: { id: "t2", name: "Approve a command", cwd: "C:\\Users\\me\\pi-web", project: "pi-web", account: "personal", model: "claude-sonnet-5-5", permissionMode: "default", source: "ui", status: "needs_you", failure: null, live: true, pid: 4102, turns: 1, sid: "aa", title: "Fix the usage strip on Fleet", createdAt: t0(30), lastActiveAt: t0(1),
    needs: { kind: "permission", message: "Claude needs your permission", at: t0(8), question: "Do you want to run npm run web:build?", options: [{ n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "Yes, and don't ask again for npm run web:build commands in C:\\Users\\me\\pi-web", choice: "allow_task" }, { n: 3, label: "No", choice: "deny" }], choices: ["allow_once", "allow_task", "deny"] },
    items: [user("p1", t0(9), "Build the console and check the bundle size."), asst("p2", t0(8), [{ type: "text", text: "Running the build." }, tool("pk1", "Bash", "npm run web:build", { command: "npm run web:build" }, "running")])] },
  t3: { id: "t3", name: "Limit hit", cwd: "C:\\Users\\me\\pi-web", project: "pi-web", account: "spare", model: "claude-sonnet-5-5", permissionMode: "acceptEdits", source: "ui", status: "failed", needs: null, failure: { kind: "rate_limit", message: "You have hit your usage limit. Resets at 15:10.", at: t0(3) }, live: true, pid: 4103, turns: 4, sid: "bb", title: "Refactor the sidebar", createdAt: t0(200), lastActiveAt: t0(3), items: long.slice(0, 5) },
  t4: { id: "t4", name: "Long chat", cwd: "C:\\Users\\me\\pi-web", project: "pi-web", account: "work", model: "claude-opus-5", permissionMode: "default", source: "ui", status: "idle", needs: null, failure: null, live: true, pid: 4104, turns: 9, sid: "cc", title: "Fix the usage strip on Fleet", createdAt: t0(300), lastActiveAt: t0(19), items: long, stats: { tokens: 82000, window: 200000, pct: 41, model: "claude-opus-5", title: "Fix the usage strip on Fleet", partial: false } },
  t5: { id: "t5", name: "Old terminal", cwd: "C:\\Users\\me", project: null, account: "personal", model: "", permissionMode: "default", source: "ui", status: "stopped", needs: null, failure: null, live: false, pid: null, turns: 3, sid: "dd", title: null, createdAt: t0(2000), lastActiveAt: t0(1500), exitCode: 0, items: [] },
  t6: { id: "t6", name: "Working", cwd: "C:\\Users\\me\\pi-web", project: "pi-web", account: "spare", model: "claude-sonnet-5-5", permissionMode: "default", source: "ui", status: "running", needs: null, failure: null, live: true, pid: 4106, turns: 1, sid: "ee", title: "Check the layout", createdAt: t0(5), lastActiveAt: t0(0), items: [user("w1", t0(2), "Check the layout at 1280."), asst("w2", t0(1), [tool("wk1", "Read", "fleet.js", { file_path: "fleet.js" }, "running")])] },
};
const GUARD = { t1: { phase: "choose", key: "five_hour@fake", kind: "five_hour", percent: 94, resetsAt: "", at: now, compacted: true, error: null } };
const accounts = [{ name: "spare", loggedIn: true },{ name: "work", loggedIn: true }, { name: "personal", loggedIn: true }];
const usageAll = [{ id: "spare", kind: "claude", name: "spare", pct5h: 94, resetAt: now + 3600e3, pct7d: 40, meters: [], suggest: { from: "spare", to: "work", fromPct: 94, toPct: 31, reason: "spare is at 94% of its 5h limit; work has 69% free" } }, { id: "work", kind: "claude", name: "work", pct5h: 31, resetAt: now + 5 * 3600e3, pct7d: 20, meters: [] }, { id: "personal", kind: "claude", name: "personal", pct5h: 78, resetAt: now + 4 * 3600e3, pct7d: 55, meters: [] }];

const summary = (t) => { const { items, stats, ...s } = t; return s; };
const clients = new Set(), subs = new Map();
const bcast = (o) => { const s = JSON.stringify(o); for (const c of clients) if (c.readyState === 1) c.send(s); };
const toSubs = (id, o) => { for (const c of subs.get(id) || []) if (c.readyState === 1) c.send(JSON.stringify(o)); };
const setStatus = (t, status, extra = {}) => { Object.assign(t, { status, needs: null, failure: null, lastActiveAt: Date.now() }, extra); toSubs(t.id, { type: "v2_term_status", id: t.id, summary: summary(t) }); bcast({ type: "v2_term_state", id: t.id, status: t.status, needs: t.needs, failure: t.failure, name: t.name, project: t.project }); };
const upsert = (t, it) => { const i = t.items.findIndex((x) => x.id === it.id); if (i < 0) t.items.push(it); else t.items[i] = it; toSubs(t.id, { type: "v2_term_items", id: t.id, upserts: [it] }); };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function reply(t, text) {
  setStatus(t, "running"); await wait(900);
  const id = "r" + Date.now(), words = ("You said: " + text + ". This is a replayed answer from the fake server, streamed in a few pieces so the transcript updates in place.").split(" ");
  for (let i = 3; i <= words.length; i += 3) { upsert(t, asst(id, Date.now(), [{ type: "text", text: words.slice(0, i).join(" ") }])); await wait(350); }
  upsert(t, { type: "turn_end", id: "te" + id, at: Date.now(), durationMs: 3200 }); setStatus(t, "idle");
}

const ws = new WebSocketServer({ noServer: true });
ws.on("connection", (c) => {
  clients.add(c); c.send(JSON.stringify({ type: "ver", v: "fake" }));
  c.send(JSON.stringify({ type: "sessions", sessions: [], folders: {} })); c.send(JSON.stringify({ type: "usage_all", accounts: usageAll }));
  c.on("close", () => { clients.delete(c); for (const s of subs.values()) s.delete(c); });
  c.on("message", async (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    const out = (o) => c.send(JSON.stringify({ ...o, ...(m.rid !== undefined ? { rid: m.rid } : {}) }));
    const t = T_[m.id], err = (error, code) => out({ type: "v2_term_error", id: m.id, op: String(m.type).slice(8), error, code });
    switch (m.type) {
      case "v2_term_list": return out({ type: "v2_term_list", terminals: Object.values(T_).map(summary), accounts });
      case "v2_term_open": if (!t) return err("no such terminal", "no_such_terminal"); if (!subs.has(t.id)) subs.set(t.id, new Set()); subs.get(t.id).add(c);
        return out({ type: "v2_term_snapshot", id: t.id, summary: summary(t), items: t.items.slice(-(m.limit || 300)), truncatedBefore: t.id === "t4" ? 12 : 0, stats: t.stats || { tokens: 63000, window: 200000, pct: 32, model: t.model, title: t.title, partial: false } });
      case "v2_term_close": if (t && subs.has(t.id)) subs.get(t.id).delete(c); return;
      case "v2_term_send": if (!t) return err("no such terminal", "no_such_terminal"); if (t.status === "needs_you") return err("answer the open question first", "busy"); if (t.status === "stopped") return err("terminal is not running", "not_running");
        out({ type: "v2_term_ack", id: t.id, op: "send" }); upsert(t, user("u" + Date.now(), Date.now(), m.text)); return reply(t, m.text);
      case "v2_term_interrupt": out({ type: "v2_term_ack", id: t.id, op: "interrupt" }); return setStatus(t, "idle");
      case "v2_term_answer": { const o = t && t.needs && t.needs.options.find((x) => x.n === m.n); if (!o) return err("that option is not on the screen", "not_offered");
        out({ type: "v2_term_ack", id: t.id, op: "answer", n: o.n }); setStatus(t, "running"); await wait(1500);
        const last = t.items[t.items.length - 1]; if (last && last.blocks) upsert(t, { ...last, blocks: last.blocks.map((b) => (b.type === "tool_use" ? { ...b, status: o.choice === "deny" ? "error" : "done", result: { text: o.choice === "deny" ? "The user denied this tool call." : "built in 105ms", isError: o.choice === "deny", decision: o.choice === "deny" ? "denied" : o.choice === "allow_task" ? "session" : "once" } } : b)) });
        return setStatus(t, "idle"); }
      case "v2_term_resume": out({ type: "v2_term_ack", id: t.id, op: "resume" }); return setStatus(t, "idle", { live: true, pid: 4999 });
      default: return;
    }
  });
});

const json = (res, code, o) => { res.writeHead(code, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml", ".json": "application/json" };
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, "http://x"), p = u.pathname;
  if (p === "/") { res.writeHead(302, { location: "/v2/" }); return res.end(); }
  if (p === "/api/v2/settings") return json(res, 200, { ok: true, settings: { accent: "#6f5cf5", ...(global.__notify ? { notify: global.__notify } : {}) } });
  if (p === "/api/projects") return json(res, 200, { projects: [{ name: "pi-web", path: "C:\\Users\\me\\pi-web", branch: "main" }] });
  if (p === "/api/servers") return json(res, 200, { servers: [] });
  if (p === "/api/v2/attachments") return json(res, 200, { ok: true, data: {} });
  if (p === "/api/v2/skills") return json(res, 200, { ok: true, skills: [] });
  // The usage guard (terminal-guard.js): t1's account is at 94%, the chat is compacted, and the guard waits in phase `choose`.
  // Same shapes as the real GET /api/terminals (terminals, accounts, usage); the answer goes to the v2 swap route below with reason guard.
  if (p === "/api/terminals" && req.method === "GET") {
    // t5 is an old stopped terminal whose conversation was reopened in an ordinary terminal; one more session runs outside with no row at all.
    const rows = Object.values(T_).map((t) => ({ id: t.id, name: t.name, cwd: t.cwd, account: t.account, live: t.live, status: t.status, source: t.source, guard: GUARD[t.id] || null, outside: t.id === "t5" ? { pid: 5150, account: t.account, since: now - 3600e3 } : null }));
    const outside = [{ sid: "9a0f0c1e-0000-4000-8000-000000000001", pid: 6240, account: "work", cwd: "C:\\Users\\me\\pi-web", name: "pi-web-11", startedAt: now - 1800e3, entrypoint: "cli" }];
    const usage = [{ name: "spare", percent: 94, ok: false, loggedIn: true }, { name: "work", percent: 31, ok: true, loggedIn: true }, { name: "personal", percent: 78, ok: true, loggedIn: true }];
    return json(res, 200, { ok: true, available: true, terminals: rows, outside, projects: ["pi-web"], accounts: ["spare", "work", "personal"], usage, stopAt: 93, modes: [] });
  }
  if (p === "/api/v2/push/status") return json(res, 200, { ok: true, publicKey: "x", subscriptions: 0, prefs: { needsYou: true, failed: true, review: true, anyFinish: false } });
  if (p === "/api/v2/term") return json(res, 200, { ok: true, terminals: Object.values(T_).map(summary), accounts });
  let m = /^\/api\/v2\/term\/(t\d+)\/transcript$/.exec(p);
  if (m && T_[m[1]]) { const t = T_[m[1]]; return json(res, 200, { ok: true, summary: summary(t), items: t.items, truncatedBefore: 0, stats: t.stats || null }); }
  m = /^\/api\/v2\/term\/(t\d+)\/swap$/.exec(p);
  if (m && req.method === "POST") {
    const t = T_[m[1]]; let body = ""; for await (const ch of req) body += ch; const parsed = JSON.parse(body || "{}"), to = parsed.to, guardAnswer = parsed.reason === "guard", g = GUARD[m[1]];
    if (!t) return json(res, 404, { ok: false, error: "no such terminal", code: "no_such_terminal" });
    if (guardAnswer) {                                                   // the usage guard's question: reason guard, to "" = stay
      if (!g || g.phase !== "choose") return json(res, 409, { ok: false, error: "this terminal is not waiting for an account choice", code: "no_prompt" });
      if (!to) { GUARD[t.id] = { ...g, phase: "declined" }; return json(res, 200, { ok: true, declined: true }); }
      if (to === t.account || !["work", "personal"].includes(to)) return json(res, 400, { ok: false, error: "pick a different account: " + to + " is the one that is nearly full", code: "bad_request" });
    }
    else if (["running", "needs_you", "starting"].includes(t.status)) return json(res, 409, { ok: false, error: "the terminal is " + t.status + "; swap when it is idle", code: "busy" });
    const from = t.account, step = (s, x) => bcast({ type: "v2_term_swap", id: t.id, step: s, from, to, ...x });
    for (const s of ["copying", "stopping", "resuming"]) { step(s); await wait(700); }
    t.account = to; if (guardAnswer) GUARD[t.id] = { ...g, phase: "moved", from, to }; const mk = { type: "swap", id: "swap-" + Date.now(), at: Date.now(), from, to }; upsert(t, mk); setStatus(t, t.status);
    step("done"); return json(res, 200, { ok: true, id: t.id, from, to, resumed: t.status !== "stopped", marker: mk });
  }
  if (p.startsWith("/v2/") || p.startsWith("/vendor/") || p.startsWith("/fonts/")) {
    const file = path.normalize(path.join(ROOT, p === "/v2/" ? "v2/index.html" : p));
    if (file.startsWith(ROOT) && fs.existsSync(file) && fs.statSync(file).isFile()) { res.writeHead(200, { "content-type": MIME[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" }); return fs.createReadStream(file).pipe(res); }
  }
  res.writeHead(404); res.end("not found");
});
server.on("upgrade", (req, sock, head) => {
  const p = new URL(req.url, "http://x").pathname;
  if (p === "/ws") ws.handleUpgrade(req, sock, head, (c) => ws.emit("connection", c));
  else if (p === "/term-ws") ws.handleUpgrade(req, sock, head, (c) => { c.send(JSON.stringify({ type: "hello" })); c.send(JSON.stringify({ type: "out", data: "\x1b[2mfake terminal: no process behind this screen\x1b[0m\r\n$ " })); c.on("message", () => {}); });
  else sock.destroy();
});
server.listen(PORT, "127.0.0.1", () => console.log("fake pi-web on http://127.0.0.1:" + PORT + "/v2/"));
