"use strict";
// BYX_FAKE_DEMO=1: the demo data for the README pictures (test/fixtures/v2-term/demo-data.js, served by the fake server). It must hold the four made-up projects in every state,
// the three tools and a canned terminal screen each, and it must never carry failures, usage or limit data, or anything that is not a placeholder. Without the flag the fake server
// answers as before (the parity shots and test/v2-drag-browser.test.js depend on that).
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path"), cp = require("child_process"), net = require("net");
const WebSocket = require("ws");
const { build } = require("./fixtures/v2-term/demo-data.js");
const { fit } = require("./fixtures/v2-term/demo-screen.js");
const { finish } = require("../scripts/shots/finish.js");
const { encode, decode } = require("../scripts/parity/png.js");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");

const ROOT = path.join(__dirname, "..");
const NOW = 1795600000000;
const SEP = "[\\\\/]";      // a path separator of either kind, spelled out so this file holds no literal user path
const PERSONAL_PATH = new RegExp("(?:Users" + SEP + "(?!you\\b)|home" + SEP + "(?!you\\b))");
const D = build(NOW);
const chats = Object.values(D.terminals);
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
const kindOf = (t) => (D.accounts.find((a) => a.id === t.account) || {}).kind;

function strings(v, out = []) { if (typeof v === "string") out.push(v); else if (v && typeof v === "object") for (const k of Object.keys(v)) { out.push(k); strings(v[k], out); } return out; }
function walk(v, fn) { if (v && typeof v === "object") for (const k of Object.keys(v)) { fn(k, v[k]); walk(v[k], fn); } }

test("demo data: four made-up projects, every state, all three tools, a canned screen each", () => {
  const names = D.projects.map((p) => p.name);
  for (const n of ["tidepool", "ledgerline", "pantry-api", "fieldnotes"]) assert.ok(names.includes(n), n);
  assert.ok(D.accounts.some((a) => a.id === "personal") && D.accounts.some((a) => a.id === "work"));
  assert.ok(chats.length >= 4);
  for (const s of ["running", "needs_you", "idle"]) assert.ok(chats.some((t) => t.status === s), "a chat is " + s);
  assert.ok(chats.some((t) => kindOf(t) === "claude") && chats.some((t) => kindOf(t) === "copilot") && chats.some((t) => kindOf(t) === "codex"), "Claude Code, Copilot and Codex");
  for (const t of chats) assert.ok(names.includes(t.project), t.id + " is in a demo project");
  const needs = chats.find((t) => t.status === "needs_you");
  assert.equal(needs.needs.kind, "permission"); assert.match(needs.needs.question, /npm run build/);
  assert.ok(needs.items.some((i) => i.blocks && i.blocks.some((b) => b.type === "tool_use" && b.name === "Bash" && b.status === "running")), "the card is for a Bash call");
  for (const t of chats) { assert.ok(/\x1b\[/.test(D.screens[t.id] || ""), t.id + " has an ANSI screen"); }
  assert.match(D.screens.t3, /passed/); assert.match(D.screens.t3, /git log --oneline/);
  assert.match(D.screens.t4, /cargo build/); assert.match(D.screens.t5, /pytest/);
  assert.ok(chats.some((t) => t.items.some((i) => i.blocks && i.blocks.some((b) => b.type === "tool_use" && b.name === "Bash" && b.status === "done" && /git commit/.test(b.label)))), "a finished turn lands a git commit");
});

test("demo data: fuller chats, each ending where its state says, and a screen in the style of its own tool", () => {
  const plain = (s) => s.replace(/\x1b\[[0-9;]*[mK]/g, "");
  const tools = (t) => t.items.flatMap((i) => (i.blocks || []).filter((b) => b.type === "tool_use"));
  for (const t of chats) {
    assert.ok(t.items.filter((i) => i.role === "user").length >= 2, t.id + " has several turns");
    assert.ok(tools(t).length >= 4 && tools(t).length <= 12, t.id + " has 4 or more tool steps: " + tools(t).length);
    assert.ok(t.items.some((i) => i.type === "turn_end") || t.status !== "idle", t.id);
    const last = t.items[t.items.length - 1];
    if (t.status === "idle") assert.equal(last.type, "turn_end", t.id + " ends on a finished turn");
    else assert.ok(last.blocks.some((b) => b.type === "tool_use" && b.status === "running"), t.id + " stops on a step in progress");
  }
  const claude = chats.filter((t) => kindOf(t) === "claude");
  for (const t of claude) {
    const s = plain(D.screens[t.id]);
    assert.match(s, /Claude Code v/); assert.match(s, /^ ❯ /m); assert.match(s, /● \w+\(/); assert.match(s, /⎿/); assert.doesNotMatch(s, /PS C:|\$ $/m, t.id + " is not a shell prompt");
    if (t.status !== "needs_you") assert.match(s, /^❯ /m, t.id + " has the input box");
  }
  assert.match(plain(D.screens.t1), /✻ Thinking… \(6m 14s · .*esc to interrupt\)/); assert.match(plain(D.screens.t6), /Working \(8m 37s/);
  for (const [id, secs] of [["t1", 374], ["t6", 517]]) assert.equal(NOW - D.terminals[id].items.filter((i) => i.role === "user").pop().at, secs * 1000, id + ": the chat's timer says what its terminal says");
  for (const t of claude) assert.equal(/accept edits on/.test(plain(D.screens[t.id])), t.permissionMode === "acceptEdits", t.id + ": the same permission mode in the chat and its terminal");
  assert.match(plain(D.screens.t1), /Bash\(npx vitest run/); assert.match(plain(D.screens.t1), /^\s+\d+ \+ /m, "a diff line");
  assert.match(plain(D.screens.t2), /Do you want to proceed\?/); assert.match(plain(D.screens.t2), /npm run build/);
  assert.match(D.screens.t5, /\x1b\[48;5;22m/, "added lines are green"); assert.match(D.screens.t5, /\x1b\[48;5;52m/, "removed lines are red");
  assert.match(plain(D.screens.t6), /OpenAI Codex/); assert.match(plain(D.screens.t6), /esc to interrupt/); assert.match(plain(D.screens.t6), /pytest -q tests\/test_expiry/);
  assert.match(plain(D.screens.t4), /GitHub Copilot/);
  for (const t of chats) for (const l of plain(D.screens[t.id]).split("\r\n")) assert.ok([...l].length <= 72, t.id + " line too wide for a split pane: " + l);
  for (const t of chats) assert.ok(!/—/.test(JSON.stringify(t) + D.screens[t.id]), t.id + ": no em dashes");
});

test("demo data: no failures, usage or limit data, and nothing but placeholders", () => {
  walk(D, (k, v) => {
    assert.ok(!(k === "failure" && v != null), "no failure card");
    assert.ok(!["pct5h", "pct7d", "percent", "guard", "resetAt", "meters", "suggest"].includes(k), "no usage key: " + k);
  });
  onlyPlaceholders(strings(D));
});

/** Nothing in these strings is about limits, and every address, host and path is a placeholder. allowed: public names a picture may show. */
function onlyPlaceholders(all, allowed = []) {
  const banned = /rate_limit|usage limit|hit your .* limit|\bpct5h\b|\bpercent\b|Probe run|Limit hit|Old terminal|94%/i;
  const emails = new Set(), hosts = new Set();
  for (const s of all) {
    assert.doesNotMatch(s, banned, "banned text: " + s.slice(0, 60));
    for (const m of s.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g) || []) emails.add(m);
    for (const m of s.match(/\b(?:[a-z0-9-]+\.)+(?:com|net|org|io|dev|app|local|lan|internal|ts\.net)\b/gi) || []) hosts.add(m.toLowerCase());
    for (const m of s.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g) || []) assert.fail("an IP address: " + m);
    assert.doesNotMatch(s, PERSONAL_PATH, "a personal path: " + s.slice(0, 60));
  }
  assert.deepEqual([...emails], ["you@example.com"].filter((e) => emails.has(e)));
  for (const h of hosts) assert.ok(["example.com", "example.ts.net", ...allowed].includes(h.replace(/^.*\.(?=example\.com$)/, "")), "host " + h);
  if (process.env.BYX_DENYLIST) {
    const fs = require("fs");
    const rx = fs.readFileSync(process.env.BYX_DENYLIST, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#")).map((l) => new RegExp(l, "i"));
    for (const s of all) for (const r of rx) assert.ok(!r.test(s), "a denylist entry matches a demo string");
  }
}

test("a demo screen fits the terminal it is shown in, and keeps its words", () => {
  const plain = (s) => s.replace(/\x1b\[[0-9;]*[mK]/g, "");
  for (const cols of [48, 60, 64, 72, 100]) for (const t of chats) for (const l of plain(fit(D.screens[t.id], cols)).split("\r\n")) assert.ok([...l].length <= cols, t.id + " at " + cols + ": " + l);
  for (const cols of [60, 100]) { assert.equal(fit("─".repeat(72), cols), "─".repeat(cols)); for (const id of ["t1", "t3", "t5"]) assert.equal(plain(fit(D.screens[id], cols)).split("\r\n").filter((l) => l === "─".repeat(cols)).length, 2, id + ": both rules of the input box reach the edge at " + cols); }
  for (const t of chats) assert.doesNotMatch(fit(D.screens[t.id], 72), /\r\n$/, t.id + ": no empty row under the prompt");
  assert.equal(fit("● one two\r\n  three four", 40), "● one two three four", "prose is wrapped again, not only cut");
  assert.equal(fit("● one two\r\n  three four", 11), "● one two\r\n  three\r\n  four");
  assert.equal(fit("    12 +        code that is long", 20), "    12 +        cod…", "code keeps its indent");
  assert.doesNotMatch(fit(D.screens.t1, 60), /[⎿⏵]/, "signs most fonts lack are swapped");
});

test("a finished picture has round corners, a border and every colour", () => {
  const w = 60, h = 40, data = Buffer.alloc(w * h * 4); for (let i = 0; i < w * h; i++) { data[i * 4] = i % 251; data[i * 4 + 1] = i % 241; data[i * 4 + 2] = 20; data[i * 4 + 3] = 255; }
  const shot = encode({ width: w, height: h, data }), done = finish(shot, { scale: 1, radius: 8 });
  assert.deepEqual([done.width, done.height], [w, h]);
  assert.equal(done.png[25], 6, "RGBA, no palette");
  const two = decode(finish([shot, shot], { scale: 1, radius: 8, space: 10 }).png), px = (x, y) => [...two.data.subarray((y * two.width + x) * 4, (y * two.width + x) * 4 + 4)];
  assert.deepEqual([two.width, two.height], [w * 2 + 10, h]); assert.equal(px(w + 5, 20)[3], 0, "clear between two pictures"); assert.equal(px(w + 10, 0)[3], 0, "the second has corners of its own"); assert.deepEqual(px(w + 10, 20), [0x3a, 0x3f, 0x47, 255], "and a border");
  const img = decode(done.png); assert.equal(img.data[3], 0, "the corner is clear"); assert.deepEqual([...img.data.subarray((w / 2) * 4, (w / 2) * 4 + 4)], [0x3a, 0x3f, 0x47, 255], "the border");
  assert.deepEqual([...img.data.subarray((20 * w + 30) * 4, (20 * w + 30) * 4 + 4)], [...data.subarray((20 * w + 30) * 4, (20 * w + 30) * 4 + 4)], "the middle is untouched");
});

test("demo data: the pre-push scan is clean with the new files in the tree", () => {
  const r = cp.spawnSync(process.execPath, [path.join(ROOT, "scripts", "prepush-scan.js")], { cwd: ROOT, encoding: "utf8" });
  assert.ok(r.status === 0 || r.status === 3, "prepush-scan exit " + r.status + "\n" + r.stdout.slice(-800));      // 3: clean, but this machine has no denylist
});

async function serve(env) {
  const port = await free();
  const child = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: String(NOW), BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "demo-test-" + port), ...env }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; child.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); child.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  return { port, stop: () => { try { child.kill(); } catch { /* gone */ } } };
}
const getJson = async (port, p) => (await fetch("http://127.0.0.1:" + port + p)).json();
/** open /ws, ask for the terminal list, and give back every message seen until the list arrived */
function wsList(port) {
  return new Promise((resolve, reject) => {
    const seen = [], s = new WebSocket("ws://127.0.0.1:" + port + "/ws"), timer = setTimeout(() => { s.close(); reject(new Error("no terminal list")); }, 8000);
    s.on("open", () => s.send(JSON.stringify({ type: "v2_term_list" })));
    s.on("message", (raw) => { const m = JSON.parse(String(raw)); seen.push(m); if (m.type === "v2_term_list") { clearTimeout(timer); s.close(); resolve(seen); } });
    s.on("error", reject);
  });
}
function screenOf(port, id) {
  return new Promise((resolve, reject) => {
    const s = new WebSocket("ws://127.0.0.1:" + port + "/term-ws?id=" + id); let out = "";
    const timer = setTimeout(() => { s.close(); resolve(out); }, 1500);
    s.on("message", (raw) => { const m = JSON.parse(String(raw)); if (m.type === "out") out += m.data; });
    s.on("error", (e) => { clearTimeout(timer); reject(e); });
  });
}

test("the fake server with BYX_FAKE_DEMO=1 serves only the demo set, with no usage anywhere", async () => {
  const srv = await serve({ BYX_FAKE_DEMO: "1" });
  try {
    const seen = await wsList(srv.port);
    assert.deepEqual(seen.find((m) => m.type === "usage_all").accounts, [], "usage_all is empty");
    const list = seen.find((m) => m.type === "v2_term_list");
    assert.deepEqual(list.terminals.map((t) => t.id).sort(), chats.map((t) => t.id).sort());
    for (const t of list.terminals) { assert.equal(t.failure, null); assert.ok(chats.some((c) => c.name === t.name), "a demo chat: " + t.name); }
    assert.ok(!list.terminals.some((t) => /Probe run|Limit hit|Old terminal/.test(t.name)));
    const terms = await getJson(srv.port, "/api/terminals");
    assert.ok(!("usage" in terms) && !("stopAt" in terms), "no usage on /api/terminals");
    for (const row of terms.terminals) assert.ok(!("guard" in row), "no guard on a row");
    assert.deepEqual(terms.outside.map((x) => x.name), ["Tidy the search index"]);
    assert.deepEqual((await getJson(srv.port, "/api/projects")).projects.map((p) => p.name), ["tidepool", "ledgerline", "pantry-api", "fieldnotes"]);
    assert.deepEqual((await getJson(srv.port, "/api/v2/accounts")).accounts.map((a) => a.id), ["personal", "work", "copilot", "copilot-work", "codex", "deepseek"]);
    assert.equal((await getJson(srv.port, "/api/v2/server-usage")).supported, false);
    // the other pages the pictures show, each filled and with placeholders only
    for (const p of ["/api/v2/flows", "/api/v2/flows/run?id=r1", "/api/v2/setup", "/api/v2/claude-memory", "/api/v2/custom-providers", "/api/v2/skills", "/api/v2/mcp", "/api/library", "/api/v2/prompts", "/api/servers", "/api/v2/settings", "/api/hello"]) {
      const body = await getJson(srv.port, p); assert.notEqual(body.ok, false, p); onlyPlaceholders(strings(body), ["api.deepseek.com"]);
    }
    const run = (await getJson(srv.port, "/api/v2/flows/run?id=r1")).run; assert.match(JSON.stringify(run), /waiting/i, "a run waits for an approval");
    const screen = await screenOf(srv.port, "t3");
    assert.match(screen, /\x1b\[/); assert.match(screen, /27 passed/); assert.doesNotMatch(screen, /no process behind/);
  } finally { srv.stop(); }
});

test("without the flag the fake server answers as before", async () => {
  const srv = await serve({ BYX_FAKE_DEMO: "" });
  try {
    const seen = await wsList(srv.port);
    const names = seen.find((m) => m.type === "v2_term_list").terminals.map((t) => t.name);
    assert.ok(names.includes("Probe run") && names.includes("Limit hit") && names.includes("Old terminal"));
    assert.ok(seen.find((m) => m.type === "usage_all").accounts.length > 0);
    assert.ok((await getJson(srv.port, "/api/terminals")).usage.length > 0);
    assert.match(await screenOf(srv.port, "t1"), /no process behind this screen/);
  } finally { srv.stop(); }
});
