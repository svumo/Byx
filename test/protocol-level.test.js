// Protocol levels (src/protocol.ts, spec 11 "Versioning"): the level and the minimum client level, the hello both doors answer, and the release guard:
// a snapshot of the protocol (src/protocol.ts with its comments and spacing taken out) is kept with its level in test/fixtures/protocol-level.json.
// When the protocol changes, this test fails until PROTOCOL_LEVEL is raised AND the fixture is written again with the new level and snapshot
// (node test/protocol-level.test.js --write prints it). A change that only edits comments or spacing does not count.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const P = require("../src/protocol.ts");
const { startServer, startDesktop, request, wsConnect, ID } = require("./helpers/server");

const ROOT = path.join(__dirname, "..");
const FIXTURE = path.join(__dirname, "fixtures", "protocol-level.json");
// The protocol's text without comments or spacing: /* */ blocks, // to the end of a line (not inside a string: the file has no "//" in a string, checked below), every run of white space.
function snapshot() {
  const src = fs.readFileSync(path.join(ROOT, "src", "protocol.ts"), "utf8");
  const bare = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'\\])\/\/.*$/gm, "$1").replace(/\s+/g, " ").trim();
  return { level: P.PROTOCOL_LEVEL, sha256: crypto.createHash("sha256").update(bare).digest("hex") };
}
if (require.main === module && process.argv.includes("--write")) { process.stdout.write(JSON.stringify(snapshot(), null, 1) + "\n"); process.exit(0); }

test("the levels: whole numbers, the minimum is not above the level", () => {
  assert.ok(Number.isInteger(P.PROTOCOL_LEVEL) && P.PROTOCOL_LEVEL >= 1);
  assert.ok(Number.isInteger(P.MIN_CLIENT_LEVEL) && P.MIN_CLIENT_LEVEL >= 1 && P.MIN_CLIENT_LEVEL <= P.PROTOCOL_LEVEL);
  assert.deepEqual(P.hello({ version: "1.2.3", features: ["pairing"] }), { level: P.PROTOCOL_LEVEL, minLevel: P.MIN_CLIENT_LEVEL, version: "1.2.3", features: ["pairing"] });  assert.deepEqual(P.hello({ version: "1.2.3" }).features, []);
  assert.equal(P.clientTooOld(P.MIN_CLIENT_LEVEL - 1), true); assert.equal(P.clientTooOld(P.MIN_CLIENT_LEVEL), false); assert.equal(P.clientTooOld(P.PROTOCOL_LEVEL + 5), false, "a newer client is served: changes are additive");
  for (const x of [undefined, null, "0", 0.5, NaN]) assert.equal(P.clientTooOld(x), false, "no level said: not refused (" + String(x) + ")");
});

test("release guard: the protocol snapshot matches its level (raise PROTOCOL_LEVEL when the protocol changes, then rewrite the fixture)", () => {
  const want = JSON.parse(fs.readFileSync(FIXTURE, "utf8")), now = snapshot();
  assert.ok(!/["'][^"'\n]*\/\/[^"'\n]*["']/.test(fs.readFileSync(path.join(ROOT, "src", "protocol.ts"), "utf8")), "no // inside a string in protocol.ts (the snapshot strips // comments)");
  if (now.sha256 !== want.sha256 && now.level === want.level) assert.fail("src/protocol.ts changed but PROTOCOL_LEVEL is still " + now.level + ": raise it (and MIN_CLIENT_LEVEL only when an old client really cannot work), then run node test/protocol-level.test.js --write > test/fixtures/protocol-level.json");
  assert.ok(now.level >= want.level, "PROTOCOL_LEVEL never goes down");
  assert.deepEqual(now, want, "the level was raised: write the fixture again (node test/protocol-level.test.js --write > test/fixtures/protocol-level.json)");
});

test("the snapshot ignores comments and spacing but sees a changed field", () => {
  const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'\\])\/\/.*$/gm, "$1").replace(/\s+/g, " ").trim();
  assert.equal(strip("a: 1; // note\n/** doc */ b:  2;"), strip("a: 1;\n  b: 2; // other note"));
  assert.notEqual(strip("{ type: \"hello\"; level: number }"), strip("{ type: \"hello\"; level: string }"));
});

test("GET /api/hello and the first /ws message on a Server: the level, the minimum, the version, pairing and sync; a too-old client is told and closed", async (t) => {
  const s = await startServer(t, { prefix: "byx-hello-" });
  const r = await s.req("GET", "/api/hello", {}); assert.equal(r.status, 200);
  const version = require("../package.json").version, name = require("os").hostname().replace(/\.local$/i, "").split(".")[0].slice(0, 60);      // a Server says its own name (a linked Desktop's label)
  assert.deepEqual(r.json, { ok: true, level: P.PROTOCOL_LEVEL, minLevel: P.MIN_CLIENT_LEVEL, version, features: ["pairing", "sync"], name });
  // no second factor needed (a Desktop asks before it is paired), but the allowed login is
  assert.equal((await request(s.port, "GET", "/api/hello", { ...ID, cookie: "" })).status, 200);
  assert.equal((await request(s.port, "GET", "/api/hello", { "tailscale-user-login": "evil@example.com", "x-forwarded-for": "100.9.9.9" })).status, 403);
  assert.equal((await request(s.port, "GET", "/api/hello", {})).status, 403);
  const ws = wsConnect(s.port, "/ws"), got = [];
  ws.on("message", (d) => got.push(JSON.parse(String(d))));
  await new Promise((ok, no) => { ws.on("open", ok); ws.on("error", no); });
  await new Promise((ok) => setTimeout(ok, 300));
  assert.deepEqual(got[0], { type: "hello", level: P.PROTOCOL_LEVEL, minLevel: P.MIN_CLIENT_LEVEL, version, features: ["pairing", "sync"], name }, "the first message");
  ws.send(JSON.stringify({ type: "hello", level: P.PROTOCOL_LEVEL }));      // a current client: nothing happens
  await new Promise((ok) => setTimeout(ok, 200)); assert.equal(ws.readyState, 1);
  const closed = new Promise((ok) => ws.on("close", (code) => ok(code)));
  ws.send(JSON.stringify({ type: "hello", level: P.MIN_CLIENT_LEVEL - 1 }));
  assert.equal(await closed, 4426, "a client below the minimum is closed");
  const last = got[got.length - 1]; assert.equal(last.type, "hello"); assert.equal(last.ok, false); assert.match(last.error, /too old/);
});

test("the desktop profile answers the hello too (behind its local gate), without pairing", async (t) => {
  const d = await startDesktop(t);
  const origin = process.platform === "win32" ? "http://tauri.localhost" : "tauri://localhost";
  const r = await request(d.port, "GET", "/api/hello", { host: "127.0.0.1:" + d.port, origin, "x-byx-launch": d.secret });
  assert.equal(r.status, 200); assert.equal(r.json.level, P.PROTOCOL_LEVEL); assert.deepEqual(r.json.features, []);
  assert.equal((await request(d.port, "GET", "/api/hello", { host: "127.0.0.1:" + d.port, origin })).status, 403, "no secret: the bare 403");
  assert.equal((await request(d.port, "POST", P.DEVICE_ROUTES.pairStart, { host: "127.0.0.1:" + d.port, origin, "x-byx-launch": d.secret, "x-byx": "1", "content-type": "application/json" }, "{}")).status, 404, "no device routes on the desktop profile");
});
