"use strict";
// B13: a chat that tmux keeps alive across a restart of Byx must reach the NEW Byx's live browser. Its MCP server (scripts/browser-mcp.js) reads Byx's address and its key from
// an owner-only file at every call, and the new Byx writes its own port and key into that file (mcpFor again on re-attach, rewrite() once listening). The old key is refused.
// Two createLiveBrowser() calls stand in for the two Byx processes (each has its own secret); no Chrome is needed (the close tool answers without one).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), http = require("http");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");      // never the real ~/.byx/chrome-profiles
const { createLiveBrowser } = require("../v2/livebrowser");
const M = require("../scripts/browser-mcp");

const sendJson = (res, code, obj) => { res.writeHead(code, { "content-type": "application/json" }); res.end(JSON.stringify(obj)); };
// One Byx: its live browser behind the agent door on a port the OS picks (the desktop profile's PORT=0).
async function byx(t) {
  const lb = createLiveBrowser({ slots: ["restarttest"], chromeDir: TEST_CHROME_DIR, log() {} });
  const srv = http.createServer((req, res) => { const url = new URL(req.url, "http://x"); if (lb.matchesAgent(url.pathname)) return lb.handleAgent(req, res, url, { sendJson }); sendJson(res, 404, {}); });
  const port = await new Promise((r) => srv.listen(0, "127.0.0.1", () => r(srv.address().port)));
  t.after(() => new Promise((r) => { lb.stop(); srv.close(r); }));
  return { lb, port, url: "http://127.0.0.1:" + port };
}
const raw = (port, id, key) => new Promise((resolve, reject) => {
  const req = http.request({ host: "127.0.0.1", port, method: "POST", path: "/api/browser-agent/close", headers: { "content-type": "application/json", authorization: "Bearer " + key, "x-byx-terminal": id } }, (res) => { let b = ""; res.on("data", (c) => { b += c; }); res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(b) })); });
  req.on("error", reject); req.end("{}");
});

test("a chat that outlived a restart answers on the new port with the new key; the old key is refused", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-restart-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "t7.browser.key.json");
  const first = await byx(t);
  const g = first.lb.mcpFor("t7", { url: first.url, script: "/app/scripts/browser-mcp.js", node: "node", file });
  assert.deepEqual(g.env, { BYX_BROWSER_FILE: file, BYX_BROWSER_TERM: "t7" }, "the environment names the file only: no key, no port");
  assert.equal(JSON.stringify(g).includes(first.lb.keyFor("t7")), false, "the key is in neither the MCP definition nor the environment");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { url: first.url, key: first.lb.keyFor("t7") });
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600, "owner-only");
  const env = { ...g.env };      // what the chat's MCP server keeps for its whole life (tmux keeps the process)
  const r1 = await M.post("close", {}, env); assert.equal(r1.ok, true, "the first Byx answers"); assert.equal(r1.result.closed, true);
  const oldKey = first.lb.keyFor("t7");

  // the restart: a new process, a new secret and (PORT=0) a new port. Re-attaching the chat makes its grant again before the port is known; rewrite() runs once listening.
  let port = 0; const second = await byx(t);
  second.lb.mcpFor("t7", { url: () => port ? "http://127.0.0.1:" + port : "", script: "/app/scripts/browser-mcp.js", node: "node", file });
  const early = await M.post("close", {}, env); assert.equal(early.ok, false); assert.match(early.error, /still starting/, "before listening there is no address yet");
  port = second.port; assert.equal(second.lb.rewrite(), 1, "one chat's file written again");
  assert.notEqual(second.port, first.port); assert.notEqual(second.lb.keyFor("t7"), oldKey, "a new key");
  assert.deepEqual(JSON.parse(fs.readFileSync(file, "utf8")), { url: second.url, key: second.lb.keyFor("t7") });
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600, "still owner-only after the rewrite");
  const r2 = await M.post("close", {}, env); assert.equal(r2.ok, true, "the same chat, unchanged environment, reaches the new Byx"); assert.equal(r2.result.closed, true);
  const refused = await raw(second.port, "t7", oldKey); assert.equal(refused.status, 403, "the old key is refused by the new Byx"); assert.equal(refused.body.ok, false);
  assert.equal((await raw(second.port, "t8", second.lb.keyFor("t7"))).status, 403, "and a key is only good for its own chat");
});

test("rewrite skips a chat whose file was removed, and the MCP server says so plainly when the file is missing", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-restart-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lb = createLiveBrowser({ slots: ["restarttest"], chromeDir: TEST_CHROME_DIR, log() {} }); t.after(() => lb.stop());
  const a = path.join(dir, "t1.browser.key.json"), b = path.join(dir, "t2.browser.key.json");
  lb.mcpFor("t1", { url: "http://127.0.0.1:1", script: "x", file: a }); lb.mcpFor("t2", { url: "http://127.0.0.1:1", script: "x", file: b });
  fs.unlinkSync(b);      // terminals' remove() deletes it
  assert.equal(lb.rewrite(), 1); assert.equal(fs.existsSync(b), false, "a removed chat's key is not written back");
  const r = await M.post("navigate", { url: "https://a.com" }, { BYX_BROWSER_FILE: b, BYX_BROWSER_TERM: "t2" }); assert.equal(r.ok, false); assert.match(r.error, /key file could not be read/);
  assert.equal(r.error.includes(dir), false, "no path in the message");
  assert.deepEqual(M.target({ BYX_BROWSER_URL: "http://127.0.0.1:2", BYX_BROWSER_KEY: "k" }), { url: "http://127.0.0.1:2", key: "k" }, "a chat started by an older Byx still uses its environment");
  const bad = path.join(dir, "bad.json"); fs.writeFileSync(bad, JSON.stringify({ url: "127.0.0.1:8601", key: "k" }));
  const r3 = await M.post("close", {}, { BYX_BROWSER_FILE: bad, BYX_BROWSER_TERM: "t1" }); assert.match(r3.error, /no valid address/, "a broken address is not reported as starting");
});

test("a key file that cannot be made owner-only is never written: the key goes in the environment as before", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "lb-restart-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const lines = [], lb = createLiveBrowser({ slots: ["restarttest"], chromeDir: TEST_CHROME_DIR, log: (l) => lines.push(l) }); t.after(() => lb.stop());
  const blocker = path.join(dir, "not-a-folder"); fs.writeFileSync(blocker, "");      // the key file's folder is a file: the write fails
  const g = lb.mcpFor("t3", { url: "http://127.0.0.1:9", script: "x", file: path.join(blocker, "t3.browser.key.json") });
  assert.deepEqual(g.env, { BYX_BROWSER_URL: "http://127.0.0.1:9", BYX_BROWSER_KEY: lb.keyFor("t3"), BYX_BROWSER_TERM: "t3" });
  assert.equal(lb.rewrite(), 0); assert.equal(lines.some((l) => l.includes(lb.keyFor("t3"))), false, "the key is never logged"); assert.ok(lines.length >= 1);
});
