// Show all: the whole input and output of one call, read again from the chat's own session file (src/terminals/bridge/call-text.ts, GET /api/v2/term/<id>/call).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), { Readable } = require("node:stream");
const MASK = require("../server/credential-mask");
const { routesOf } = require("./helpers/routes");
const { createHttp } = require("../src/terminals/bridge/http.ts");
const { readCall, MAX_CALL_TEXT } = require("../src/terminals/bridge/call-text.ts");
const CLAUDE = require("../v2/transcript.js"), CODEX = require("../v2/codex-transcript.js"), COPILOT = require("../v2/copilot-transcript.js");

const at = "2026-01-01T00:00:00Z";
const SECRET = "s3cr3t-value-0123456789";
const long = "a".repeat(7990) + SECRET + "b".repeat(20000 - 7990 - SECRET.length);
const bigInput = "c".repeat(9000);
const lines = {
  claude: (out, input) => [{ type: "assistant", uuid: "u1", timestamp: at, message: { id: "m1", content: [{ type: "tool_use", id: "call1", name: "Bash", input: { command: input } }] } },
    { type: "user", uuid: "u2", timestamp: at, message: { content: [{ type: "tool_result", tool_use_id: "call1", content: out }] } }],
  codex: (out, input) => [{ type: "response_item", timestamp: at, payload: { type: "custom_tool_call", call_id: "call1", name: "exec", input } },
    { type: "response_item", timestamp: at, payload: { type: "custom_tool_call_output", call_id: "call1", output: out } }],
  copilot: (out, input) => [{ id: "e1", type: "tool.execution_start", timestamp: at, data: { toolCallId: "call1", toolName: "powershell", arguments: { command: input } } },
    { id: "e2", type: "tool.execution_complete", timestamp: at, data: { toolCallId: "call1", success: true, result: { content: out } } }],
};
const readers = { claude: CLAUDE, codex: CODEX, copilot: COPILOT };

function file(t, kind, out = long, input = bigInput) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-call-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const f = path.join(dir, kind + ".jsonl"); fs.writeFileSync(f, lines[kind](out, input).map((l) => JSON.stringify(l)).join("\n") + "\n");
  return f;
}
const agent = (kind) => ({ reader: (o) => readers[kind].createNormalizer(o) });
const blockOf = (kind, f) => { const n = readers[kind].createNormalizer(); n.push(fs.readFileSync(f)); return n.items().flatMap((i) => i.blocks || []).find((b) => b.type === "tool_use"); };

for (const kind of Object.keys(lines)) {
  test(kind + ": a long output and input come back whole and masked; the chat's own items stay shortened and say so", async (t) => {
    MASK._reset(); MASK.add("k", SECRET); t.after(() => MASK._reset());
    const f = file(t, kind), held = blockOf(kind, f);
    assert.equal(held.truncated, true); assert.equal(held.result.truncated, true); assert.equal(held.result.text.length, 8000);
    const r = await readCall(agent(kind), f, "call1");
    assert.equal(r.cut, false); assert.equal(r.isError, false);
    assert.equal(r.output, long.replace(SECRET, "[credential k]"));
    assert.equal(r.input.command || r.input.input, bigInput);
    assert.equal(await readCall(agent(kind), f, "other"), null);
  });
}

test("text over the limit is cut after masking, and says so", async (t) => {
  MASK._reset(); MASK.add("k", SECRET); t.after(() => MASK._reset());
  const out = "a".repeat(MAX_CALL_TEXT - 5) + SECRET + "tail", r = await readCall(agent("claude"), file(t, "claude", out, "x".repeat(MAX_CALL_TEXT + 1)), "call1");
  assert.equal(r.cut, true); assert.equal(r.output.length, MAX_CALL_TEXT); assert.ok(r.output.endsWith("[cred"));
  assert.equal(typeof r.input, "string"); assert.equal(r.input.length, MAX_CALL_TEXT);
});

test("the route: 200 with no-store, 404 for an unknown chat or call, 400 without a call id", async () => {
  class BridgeError extends Error { constructor(code, m) { super(m); this.code = code; } }
  const d = { dataDir: os.tmpdir(), files: {}, summaries: () => [], accountRows: () => [], modeList: () => [], snapshot: () => ({}), BridgeError,
    callText: async (id, call) => { if (id !== "t1") throw new BridgeError("no_such_terminal", "no such terminal"); return call === "call1" ? { id: call, input: {}, output: "x", isError: false, cut: false } : null; } };
  const handle = routesOf(createHttp(d).routes);
  const ask = async (p) => { const headers = {}, res = { statusCode: 200, setHeader(k, v) { headers[k] = v; }, end(b) { this.raw = String(b); } }; await handle(Object.assign(Readable.from([]), { method: "GET", headers: {} }), res, new URL(p, "http://x")); return { status: res.statusCode, headers, body: JSON.parse(res.raw) }; };
  const ok = await ask("/api/v2/term/t1/call?call=call1");
  assert.equal(ok.status, 200); assert.equal(ok.body.output, "x"); assert.equal(ok.headers["Cache-Control"], "no-store");
  assert.equal((await ask("/api/v2/term/t2/call?call=call1")).body.code, "no_such_terminal");
  d.callText = ((was) => async (id, call) => { if (call === "slow") throw new BridgeError("too_slow", "took too long"); return was(id, call); })(d.callText);
  const slow = await ask("/api/v2/term/t1/call?call=slow"); assert.equal(slow.status, 500); assert.equal(slow.body.ok, false);      // not a 404: the page offers the retry
  const none = await ask("/api/v2/term/t1/call?call=nope"); assert.equal(none.status, 404); assert.equal(none.body.code, "no_such_call");
  for (const q of ["", "?call=", "?call=" + "x".repeat(201), "?call=a%00b"]) assert.equal((await ask("/api/v2/term/t1/call" + q)).status, 400, q);
});

test("one file is read at a time, presses that wait for the same call share one read, and reading stops once the result is there", async (t) => {
  const f = file(t, "claude", "ok", "ls"), first = fs.readFileSync(f, "utf8"), filler = JSON.stringify({ type: "user", uuid: "z", message: { content: "x".repeat(1000) } }) + "\n";
  fs.writeFileSync(f, first + filler.repeat(5000));      // about five chunks after the result
  let open = 0, most = 0, made = 0, pushes = 0;
  const counting = { reader: (o) => { const n = CLAUDE.createNormalizer(o); made++; open++; most = Math.max(most, open); return { push: (b) => { pushes++; return n.push(b); }, flush: () => { open--; return n.flush(); }, items: () => n.items() }; } };
  assert.equal((await readCall(counting, f, "call1")).output, "ok"); assert.equal(pushes, 1, "the rest of the file is not read");
  const got = await Promise.all([readCall(counting, f, "call1"), readCall(counting, f, "none"), readCall(counting, f, "none"), readCall(counting, f, "call1")]);
  assert.deepEqual(got.map((r) => r && r.output), ["ok", null, null, "ok"]);
  assert.equal(most, 1); assert.equal(made, 3, "one read alone, then one for each call that waited");
  const bad = { reader: () => { throw new Error("x"); } };
  await assert.rejects(readCall(bad, f, "call1")); assert.equal((await readCall(counting, f, "call1")).output, "ok", "a read that failed does not hold up the next");
});

test("a result the reader wrote for a call that was cut off does not end the reading: the CLI's own can follow", async (t) => {
  const f = file(t, "codex", "the real output", "ls"), [call, out] = fs.readFileSync(f, "utf8").trim().split("\n");
  const stop = JSON.stringify({ type: "event_msg", timestamp: at, payload: { type: "turn_aborted" } }), pad = JSON.stringify({ type: "event_msg", payload: { type: "x", v: "y".repeat(2 << 20) } });
  fs.writeFileSync(f, [call, stop, pad, out].join("\n") + "\n");
  assert.equal((await readCall(agent("codex"), f, "call1")).output, "the real output");
});

test("a read that does not come back fails after its time limit, and the next one runs", async (t) => {
  const f = file(t, "claude", "ok", "ls"), open = fs.promises.open; let hang = true, closed = 0;
  t.after(() => { fs.promises.open = open; });
  let release; const held = new Promise((r) => { release = r; });
  fs.promises.open = async (...a) => { if (!hang) return open(...a); hang = false; return { read: async () => { await held; return { bytesRead: 5 }; }, close: async () => { closed++; } }; };
  const first = readCall(agent("claude"), f, "call1", 30), next = readCall(agent("claude"), f, "other", 5000);
  await assert.rejects(first, /too long/);
  assert.equal(await next, null, "the one after it was read");
  assert.equal((await readCall(agent("claude"), f, "call1")).output, "ok");
  release(); await new Promise((r) => setTimeout(r, 10)); assert.equal(closed, 1, "the late one closes its file and stops");
});
