// /btw page helpers (web/src/lib/btw.js): the parser must agree with the server's, and a side question must never be mistaken for a normal message.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const server = require("../v2/btw.js");

let V;
test.before(async () => { V = await import("../web/src/lib/btw.js"); });

test("parseBtw agrees with the server's parser on every shape", () => {
  const shapes = ["/btw what is the plan?", "  /BTW   hi  ", "/btw", "/btw\nline one\nline two", "hello /btw x", "/btwx y", "/btw-x y", "btw hi", "", "/bt w", "//btw x", undefined, null, 5, "/btw    "];
  for (const s of shapes) assert.deepEqual(V.parseBtw(s), server.parseBtw(s), JSON.stringify(s));
});

test("btwProblem: empty, huge, with pictures, and a stopped terminal are refused with a sentence; a normal question is not", () => {
  assert.equal(V.btwProblem({ question: "why?", images: [], status: "running" }), "");
  assert.equal(V.btwProblem({ question: "why?", status: "needs_you" }), "", "allowed while Claude waits for an answer");
  assert.match(V.btwProblem({ question: "" }), /after \/btw/); assert.match(V.btwProblem({ question: "x".repeat(4001) }), /too long/);
  assert.match(V.btwProblem({ question: "q", images: [{}] }), /pictures/); assert.match(V.btwProblem({ question: "q", status: "stopped" }), /Resume/);
});

test("costText, upsertExchange (by id, last 20, oldest first) and btwErrorText", () => {
  assert.deepEqual([0.0044, 0.0123, 0.5, 0, "x", NaN].map(V.costText), ["$0.0044", "$0.01", "$0.50", "", "", ""]);
  let l = []; l = V.upsertExchange(l, { id: "a", q: "1", state: "working" }); l = V.upsertExchange(l, { id: "a", state: "done", a: "yes" });
  assert.deepEqual(l, [{ id: "a", q: "1", state: "done", a: "yes" }]); assert.equal(V.upsertExchange(l, null), l);
  for (let i = 0; i < 25; i++) l = V.upsertExchange(l, { id: "x" + i, q: String(i) }); assert.equal(l.length, 20); assert.equal(l[19].id, "x24");
  assert.match(V.btwErrorText({ code: "busy" }), /already running/); assert.match(V.btwErrorText({ code: "no_session" }), /Send a message first/); assert.match(V.btwErrorText({ timeout: true }), /did not answer/);
  assert.equal(V.btwErrorText({ error: "claude exited 1" }), "claude exited 1");
});

test("the composer is not given a /btw message to queue: termView.send handles it before any queue or status rule", () => {
  const src = fs.readFileSync(path.join(__dirname, "..", "web", "src", "ui", "termView.js"), "utf8");
  const send = src.slice(src.indexOf("async function send("), src.indexOf("// ---- queued follow-ups"));
  assert.ok(send.indexOf("parseBtw(text)") > 0 && send.indexOf("parseBtw(text)") < send.indexOf("queue.add"), "/btw is parsed before anything can queue it");
  assert.ok(send.indexOf("parseBtw(text)") < send.indexOf("needs_you"), "and before the waiting-for-an-answer refusal");
  assert.ok(!/v2_term_send/.test(send.slice(0, send.indexOf("return; }") + 10)), "the /btw branch never sends to the terminal");
});
