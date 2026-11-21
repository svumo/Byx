// Custom prompts: the per-login store (v2/prompts.js), its HTTP routes through the real server.js, and the pure @-menu helpers that paste one.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { pathToFileURL } = require("url");
const { createPrompts, MAX_TITLE, MAX_BODY, MAX_PER_LOGIN } = require("../v2/prompts");
const { startServer, request, ID } = require("./helpers/server");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "byx-prompts-"));
const leftovers = (dir) => fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"));

test("store: create, list newest first, update, delete", () => {
  const dir = tmp(); try {
    const file = path.join(dir, "prompts.json"); let t = 1000;
    const P = createPrompts({ file, now: () => ++t });
    const a = P.create("me@example.com", { title: "  Review  ", body: "Review this diff.\nBe terse." });
    assert.equal(a.ok, true); assert.match(a.prompt.id, /^p_[0-9a-f]{12}$/); assert.equal(a.prompt.title, "Review", "title is trimmed");
    const b = P.create("me@example.com", { title: "Plan", body: "Plan first." });
    assert.deepEqual(P.list("me@example.com").map((p) => p.title), ["Plan", "Review"], "newest first");
    const u = P.update("me@example.com", a.prompt.id, { body: "New text" });
    assert.equal(u.ok, true); assert.equal(u.prompt.title, "Review", "title kept when only the body changes"); assert.equal(u.prompts[0].id, a.prompt.id, "an edit moves it to the top");
    assert.equal(P.remove("me@example.com", b.prompt.id).ok, true);
    assert.deepEqual(P.list("me@example.com").map((p) => p.id), [a.prompt.id]);
    assert.deepEqual(leftovers(dir), [], "no temp file left behind");
    const again = createPrompts({ file }); assert.equal(again.list("me@example.com")[0].body, "New text", "it survives a restart");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("store: a write that fails leaves the list exactly as it was, and the error reaches the caller", () => {
  const dir = tmp(); try {
    const file = path.join(dir, "prompts.json"), P = createPrompts({ file });
    const a = P.create("me@example.com", { title: "keep", body: "kept" }).prompt;
    fs.rmSync(file); fs.mkdirSync(file);                                    // a folder where the file belongs: the rename cannot succeed
    assert.throws(() => P.create("me@example.com", { title: "new", body: "n" }));
    assert.throws(() => P.update("me@example.com", a.id, { body: "changed" }));
    assert.throws(() => P.remove("me@example.com", a.id));
    const now = P.list("me@example.com");
    assert.deepEqual(now.map((p) => [p.title, p.body]), [["keep", "kept"]], "memory matches what is on disk");
    assert.deepEqual(leftovers(dir), [], "no temp file left behind");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("store: prompts saved in the same millisecond list the later one first", () => {
  const dir = tmp(); try {
    const P = createPrompts({ file: path.join(dir, "prompts.json"), now: () => 5000 });
    for (const t of ["one", "two", "three"]) P.create("me@example.com", { title: t, body: "b" });
    assert.deepEqual(P.list("me@example.com").map((p) => p.title), ["three", "two", "one"]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("store: each login only sees its own prompts, and cannot touch another's", () => {
  const dir = tmp(); try {
    const P = createPrompts({ file: path.join(dir, "prompts.json") });
    const mine = P.create("Me@example.com", { title: "A", body: "a" }).prompt;
    assert.deepEqual(P.list("me@example.com").map((p) => p.id), [mine.id], "login keys are case-insensitive");
    assert.deepEqual(P.list("other@example.com"), []);
    assert.equal(P.update("other@example.com", mine.id, { body: "hacked" }).error, "not found");
    assert.equal(P.remove("other@example.com", mine.id).error, "not found");
    assert.equal(P.list("me@example.com")[0].body, "a");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("store: every refusal changes nothing and writes nothing", () => {
  const dir = tmp(); try {
    const file = path.join(dir, "prompts.json"), P = createPrompts({ file });
    const bad = [{}, { title: "x" }, { body: "x" }, { title: "", body: "x" }, { title: "   ", body: "x" }, { title: "x", body: "  " }, { title: "x".repeat(MAX_TITLE + 1), body: "x" }, { title: "x", body: "y".repeat(MAX_BODY + 1) }, { title: 5, body: "x" }, { title: "x", body: {} }, { title: "x", body: "y", extra: 1 }, null, [], "str"];
    for (const b of bad) { const r = P.create("me@example.com", b); assert.equal(r.ok, false, JSON.stringify(b)); assert.match(r.error, /^bad /, "400-class message"); }
    assert.equal(fs.existsSync(file), false, "nothing was written");
    const ok = P.create("me@example.com", { title: "x".repeat(MAX_TITLE), body: "y".repeat(MAX_BODY) }); assert.equal(ok.ok, true, "the limits themselves are allowed");
    for (const b of [{}, { title: "" }, { body: "" }, { hack: 1 }]) assert.equal(P.update("me@example.com", ok.prompt.id, b).ok, false, JSON.stringify(b));
    assert.equal(P.update("me@example.com", "p_000000000000", { title: "z" }).error, "not found");
    assert.equal(P.remove("me@example.com", "nope").error, "not found");
    assert.equal(P.list("me@example.com")[0].title.length, MAX_TITLE);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("store: at most 200 per login", () => {
  const dir = tmp(); try {
    const P = createPrompts({ file: path.join(dir, "prompts.json") });
    for (let i = 0; i < MAX_PER_LOGIN; i++) assert.equal(P.create("me@example.com", { title: "t" + i, body: "b" }).ok, true);
    const r = P.create("me@example.com", { title: "one more", body: "b" }); assert.equal(r.ok, false); assert.match(r.error, /^bad /);
    assert.equal(P.create("other@example.com", { title: "fine", body: "b" }).ok, true, "the limit is per login");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("store: a corrupt or hand-edited file does not crash and nothing invalid gets in", () => {
  const dir = tmp(); try {
    const file = path.join(dir, "prompts.json"); const logs = [];
    fs.writeFileSync(file, "{ not json"); assert.deepEqual(createPrompts({ file, log: (m) => logs.push(m) }).list("me@example.com"), []); assert.equal(logs.length, 1);
    fs.writeFileSync(file, JSON.stringify({ "me@example.com": [{ id: "p_aaaaaaaaaaaa", title: "ok", body: "fine", updatedAt: 5 }, { id: "../etc", title: "bad id", body: "x" }, { id: "p_bbbbbbbbbbbb", title: "", body: "x" }, { id: "p_aaaaaaaaaaaa", title: "dupe", body: "x" }, { id: "p_cccccccccccc", title: "t", body: "b", extra: "<script>" }], other: "nope" }));
    const P = createPrompts({ file }), got = P.list("me@example.com");
    assert.deepEqual(got.map((p) => p.id).sort(), ["p_aaaaaaaaaaaa", "p_cccccccccccc"]);
    assert.ok(!("extra" in got.find((p) => p.id === "p_cccccccccccc")), "unknown fields are dropped");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const call = (port, method, p, { headers = ID, body } = {}) => {
  const data = body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body);
  return request(port, method, p, { ...headers, ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) }, data);
};
const W = { ...ID, "x-byx": "1" };

test("http: GET/POST round trip, write guard, bad input and unknown ids", async (t) => {
  const { port, data } = await startServer(t, { prefix: "byx-prompts-" });
  assert.deepEqual((await call(port, "GET", "/api/v2/prompts")).json, { ok: true, prompts: [] });
  assert.equal((await call(port, "POST", "/api/v2/prompts", { headers: ID, body: { op: "create", title: "t", body: "b" } })).status, 403, "a write needs the x-byx header");
  const made = await call(port, "POST", "/api/v2/prompts", { headers: W, body: { op: "create", title: "Review", body: "Review it" } });
  assert.equal(made.status, 200); const id = made.json.prompt.id;
  assert.equal((await call(port, "GET", "/api/v2/prompts")).json.prompts[0].body, "Review it");
  const up = await call(port, "POST", "/api/v2/prompts", { headers: W, body: { op: "update", id, title: "Review 2" } });
  assert.equal(up.status, 200); assert.equal(up.json.prompt.body, "Review it"); assert.equal(up.json.prompt.title, "Review 2");
  for (const bad of [{ op: "create", title: "", body: "b" }, { op: "create", title: "t" }, { op: "nope" }, {}, { op: "update", id, title: "" }]) assert.equal((await call(port, "POST", "/api/v2/prompts", { headers: W, body: bad })).status, 400, JSON.stringify(bad));
  assert.equal((await call(port, "POST", "/api/v2/prompts", { headers: W, body: "{not json" })).status, 400);
  assert.equal((await call(port, "POST", "/api/v2/prompts", { headers: W, body: { op: "update", id: "p_000000000000", title: "x" } })).status, 404);
  assert.equal((await call(port, "POST", "/api/v2/prompts", { headers: W, body: { op: "delete", id: "p_000000000000" } })).status, 404);
  assert.equal((await call(port, "GET", "/api/v2/prompts")).json.prompts.length, 1, "refusals changed nothing");
  assert.equal((await call(port, "POST", "/api/v2/prompts", { headers: W, body: { op: "delete", id } })).json.prompts.length, 0);
  assert.ok(fs.existsSync(path.join(data, "prompts.json")), "stored under the data folder");
  assert.equal((await call(port, "GET", "/api/v2/prompts", { headers: { "x-forwarded-for": "100.1.1.1" } })).status >= 400, true, "still behind the identity gate");
});

test("menu: prompt rows are built from the saved prompts, found by title, and pasted without an @", async () => {
  const { buildMentionItems, filterMentions, insertPrompt, KINDS } = await lib("mentionData.js");
  assert.ok(KINDS.some(([k]) => k === "prompt"));
  const items = buildMentionItems({ prompts: [{ id: "p_1", title: "Review diff", body: "\n  Review this diff.\nBe terse." }, { id: "p_2", title: "Plan", body: "Plan first" }] });
  const rows = items.filter((i) => i.kind === "prompt");
  assert.deepEqual(rows.map((r) => [r.name, r.detail, r.body]), [["Review diff", "Review this diff.", "\n  Review this diff.\nBe terse."], ["Plan", "Plan first", "Plan first"]]);
  assert.deepEqual(filterMentions(items, { kind: "all", query: "rev" }).rows.map((r) => r.id), ["p_1"]);
  assert.deepEqual(filterMentions(items, { kind: "prompt", query: "" }).rows.length, 2);
  const text = "please @re now", start = 7, caret = 10;
  const r = insertPrompt(text, start, caret, "Review this");
  assert.equal(r.text, "please Review this now"); assert.equal(r.caret, start + "Review this".length);
  assert.equal(buildMentionItems({}).length, 0, "no prompts is fine");
});
