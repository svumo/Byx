"use strict";
// The desktop profile's startup contract (src/desktop/startup.ts, src/lib/rotating-log.ts, server.js): the launch secret is required and deleted from the environment,
// PORT=0 is a free port reported by exactly one "BYX_READY <port>" line on stdout, end of stdin stops the engine, and the log goes to <data>/logs/engine.log.
// The regression line: a Server (no profile) keeps its port rule, its stdout and its lifetime.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { PassThrough } = require("node:stream");
const ST = require("../src/desktop/startup.ts");
const { createRotatingLog, captureStream } = require("../src/lib/rotating-log.ts");
const { isByxName, scrubEnv } = require("../server/child-env");
const { runOnce, startServer, startDesktop, request, sleep, waitFor, LAUNCH_SECRET } = require("./helpers/server");
require("./helpers/chrome-dir");

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "byx-dstart-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test("takeLaunchSecret: deletes BYX_LAUNCH_SECRET from env (also when refused), keeps it in memory, takes only 64 hex characters, and never puts it in an error", () => {
  const good = "0123456789abcdef".repeat(4), env = { BYX_LAUNCH_SECRET: good, OTHER: "1" };
  assert.equal(ST.takeLaunchSecret(env), good); assert.ok(!("BYX_LAUNCH_SECRET" in env), "gone from env at once"); assert.equal(env.OTHER, "1");
  assert.equal(ST.launchSecret(), good, "the getter the local gate reads");
  for (const bad of [undefined, "", "short-secret-" + "q".repeat(18), "z".repeat(1025), "x".repeat(32), "a".repeat(63), "a".repeat(65), "g".repeat(64), "a".repeat(62) + "\u00e9", " " + "a".repeat(63)]) {
    const e2 = bad === undefined ? {} : { BYX_LAUNCH_SECRET: bad };
    assert.throws(() => ST.takeLaunchSecret(e2), (e) => e.code === "no_secret" && /Refusing to start/.test(e.message) && (!bad || !e.message.includes(bad)), JSON.stringify(bad && bad.slice(0, 20)));
    assert.ok(!("BYX_LAUNCH_SECRET" in e2), "deleted even when refused");
  }
  assert.equal(ST.launchSecret(), good, "a refused later value never replaces the one read at startup");
  assert.ok(ST.takeLaunchSecret({ BYX_LAUNCH_SECRET: "ABCDEF0123456789".repeat(4) }), "upper-case hex is hex too");
});

test("child-env drops BYX_LAUNCH_SECRET from every child (the second net)", () => {
  assert.ok(isByxName("BYX_LAUNCH_SECRET"));
  assert.ok(!("BYX_LAUNCH_SECRET" in scrubEnv({ BYX_LAUNCH_SECRET: "s".repeat(40), PATH: "/bin" })));
});

test("listenPort: a Server keeps +PORT || 8601 (PORT=0 is 8601); desktop: unset or 0 is a free port, a bad value is refused", () => {
  for (const profile of ["server"]) {
    assert.equal(ST.listenPort({}, profile), 8601); assert.equal(ST.listenPort({ PORT: "" }, profile), 8601); assert.equal(ST.listenPort({ PORT: "0" }, profile), 8601, "today's rule, unchanged");
    assert.equal(ST.listenPort({ PORT: "9000" }, profile), 9000); assert.equal(ST.listenPort({ PORT: "junk" }, profile), 8601, "a Server never refused a bad PORT");
  }
  assert.equal(ST.listenPort({}, "desktop"), 0); assert.equal(ST.listenPort({ PORT: "0" }, "desktop"), 0); assert.equal(ST.listenPort({ PORT: "53121" }, "desktop"), 53121);
  for (const bad of ["junk", "-1", "65536", "1.5", "0x10"]) assert.throws(() => ST.listenPort({ PORT: bad }, "desktop"), (e) => e.code === "bad_port", bad);
  assert.equal(ST.readyLine(53121), "BYX_READY 53121");
});

test("refuseTailnet: any Server tailnet setting with a value refuses; empty ones do not", () => {
  ST.refuseTailnet({}); ST.refuseTailnet({ BYX_DEVICES: "", BYX_ALLOWED: " " });
  for (const k of ST.TAILNET_SETTINGS) assert.throws(() => ST.refuseTailnet({ [k]: "x" }), (e) => e.code === "tailnet_setting" && e.message.includes(k), k);
});

test("stopOnStdinEnd: end, close or an error stops once; data alone does not", () => {
  for (const how of ["end", "close", "error"]) {
    const s = new PassThrough(), why = []; ST.stopOnStdinEnd(s, (w) => why.push(w));
    s.write("noise"); assert.deepEqual(why, []);
    s.emit(how, how === "error" ? new Error("EPIPE") : undefined); s.emit("close");
    assert.equal(why.length, 1, how);
  }
});

test("stopOnStdinEnd: quit is true only after the shell's line \"quit\" (its Quit), false when the pipe just ends (the shell died)", async () => {
  for (const [sent, quit] of [["quit\n", true], ["quit\r\n", true], ["", false], ["quit", false], ["noise\nquit\n", true], ["quitting\n", false]]) {
    const s = new PassThrough(), got = []; ST.stopOnStdinEnd(s, (w, q) => got.push(q));
    if (sent) s.write(sent);
    await new Promise((r) => setImmediate(r));
    s.end(); await new Promise((r) => setImmediate(r));
    assert.deepEqual(got, [quit], JSON.stringify(sent));
  }
});

test("rotating log: appends, rotates past maxBytes, keeps at most keep files (engine.log included), owner-only", (t) => {
  const d = tmp(t), file = path.join(d, "logs", "engine.log");
  const { createLockedFile } = require("../server/secure-file"), made = [];
  const log = createRotatingLog({ file, maxBytes: 100, keep: 3, createLocked: (f) => { made.push(f); return createLockedFile(f); } });
  for (let i = 0; i < 12; i++) log.write(String(i).padStart(2, "0") + "x".repeat(37) + "\n");      // 40 bytes each: two per file
  log.close();
  const names = fs.readdirSync(path.dirname(file)).sort();
  assert.deepEqual(names, ["engine.log", "engine.log.1", "engine.log.2"]);
  assert.match(fs.readFileSync(file, "utf8"), /^10x+\n11x+\n$/); assert.match(fs.readFileSync(file + ".1", "utf8"), /^08/); assert.match(fs.readFileSync(file + ".2", "utf8"), /^06/);
  assert.ok(made.length >= 6 && made.every((f) => f === file), "every new engine.log is made locked first (secure-file.js)");
  if (process.platform !== "win32") for (const f of names) assert.equal(fs.statSync(path.join(d, "logs", f)).mode & 0o077, 0, "owner-only: " + f);
  const again = createRotatingLog({ file, maxBytes: 100, keep: 3 }); again.write("y".repeat(30) + "\n"); again.close();
  assert.match(fs.readFileSync(file + ".1", "utf8"), /^10x/, "a restart counts the size already there");
  const big = createRotatingLog({ file: path.join(d, "big.log"), maxBytes: 10 }); big.write("z".repeat(50)); big.close();
  assert.equal(fs.readFileSync(path.join(d, "big.log"), "utf8").length, 50, "a line longer than the limit is still written");
});

test("rotating log: when engine.log cannot be moved aside, the older files are kept and it waits another maxBytes before trying again", (t) => {
  const d = tmp(t), file = path.join(d, "engine.log");
  for (const n of [1, 2]) fs.writeFileSync(file + "." + n, "old" + n);
  const realRename = fs.renameSync; let held = true, tries = 0;
  fs.renameSync = (a, b) => { if (held && a === file) { tries++; throw Object.assign(new Error("EBUSY"), { code: "EBUSY" }); } return realRename(a, b); };
  t.after(() => { fs.renameSync = realRename; });
  const log = createRotatingLog({ file, maxBytes: 100, keep: 3 });
  for (let i = 0; i < 4; i++) log.write("a".repeat(40));      // the third write is past 100: one try, then the size counts from 0 again
  assert.equal(tries, 1); assert.equal(fs.readFileSync(file + ".1", "utf8"), "old1"); assert.equal(fs.readFileSync(file + ".2", "utf8"), "old2");
  held = false; for (let i = 0; i < 2; i++) log.write("b".repeat(40)); log.close();
  assert.match(fs.readFileSync(file + ".1", "utf8"), /^a+$/); assert.equal(fs.readFileSync(file + ".2", "utf8"), "old1", "shifted only once the move worked");
});

test("rotating log: a .rotating file left when .1 could not be replaced is shifted in at the next rotation, never overwritten", (t) => {
  const d = tmp(t), file = path.join(d, "engine.log");
  const realRename = fs.renameSync; let held = true;
  fs.renameSync = (a, b) => { if (held && b === file + ".1") throw Object.assign(new Error("EBUSY"), { code: "EBUSY" }); return realRename(a, b); };
  t.after(() => { fs.renameSync = realRename; });
  const log = createRotatingLog({ file, maxBytes: 100, keep: 3 });
  for (let i = 0; i < 3; i++) log.write("a".repeat(40));      // the third write rotates: engine.log goes aside, but .1 is held
  assert.match(fs.readFileSync(file + ".rotating", "utf8"), /^a{80}$/, "left aside");
  for (let i = 0; i < 2; i++) log.write("b".repeat(40));      // the next rotation, still held: the aside file is kept, engine.log keeps growing
  assert.match(fs.readFileSync(file + ".rotating", "utf8"), /^a{80}$/, "not overwritten");
  held = false; for (let i = 0; i < 3; i++) log.write("c".repeat(40)); log.close();
  assert.match(fs.readFileSync(file + ".2", "utf8"), /^a{80}$/, "the stranded history moved up into the numbered files");
  assert.match(fs.readFileSync(file + ".1", "utf8"), /^a{40}b{80}/); assert.ok(!fs.existsSync(file + ".rotating"));
});

test("captureStream: the stream's writes go to the log; echo also passes them on; the stream's own write is returned", (t) => {
  const d = tmp(t), log = createRotatingLog({ file: path.join(d, "a.log") }), seen = [];
  const s = { write: (c) => { seen.push(String(c)); return true; } }, s2 = { write: (c) => { seen.push("2:" + c); return true; } };
  const own = captureStream(s, log); captureStream(s2, log, { echo: true });
  s.write("one\n"); s2.write("two\n"); own("ready\n");
  log.close();
  assert.equal(fs.readFileSync(path.join(d, "a.log"), "utf8"), "one\ntwo\n"); assert.deepEqual(seen, ["2:two\n", "ready\n"]);
  fs.writeFileSync(path.join(d, "not-a-dir"), ""); const broken = createRotatingLog({ file: path.join(d, "not-a-dir", "x.log") }), s3 = { write: (c) => { seen.push("3:" + c); return true; } };
  captureStream(s3, broken); s3.write("refused\n"); assert.equal(seen.at(-1), "3:refused\n", "a line the log cannot take still reaches the stream");
  // stdout's capture in server.js: a refused line goes to stderr, so stdout never carries anything ahead of the ready line
  const out = { write: (c) => { seen.push("out:" + c); return true; } }, err = { write: (c) => { seen.push("err:" + c); return true; } };
  const outOwn = captureStream(out, broken, { fallback: captureStream(err, broken) });
  out.write("info\n"); outOwn("BYX_READY 1\n");
  assert.deepEqual(seen.slice(-2), ["err:info\n", "out:BYX_READY 1\n"]);
});

test("server.js on the desktop profile refuses without a launch secret, with a short one, with a tailnet setting or a bad PORT, and never prints the secret", () => {
  const base = { BYX_PROFILE: "desktop", BYX_DATA: path.join(os.tmpdir(), "byx-never-made-" + process.pid), BYX_ALLOWED: undefined, BYX_DEVICES: undefined };
  const short = "only-twenty-bytes-xx";
  for (const [env, re] of [[{}, /needs BYX_LAUNCH_SECRET/], [{ BYX_LAUNCH_SECRET: short }, /needs BYX_LAUNCH_SECRET/], [{ BYX_LAUNCH_SECRET: LAUNCH_SECRET, BYX_ALLOWED: "me@example.com" }, /BYX_ALLOWED is a Server setting/],
    [{ BYX_LAUNCH_SECRET: LAUNCH_SECRET, BYX_HTTPS_ORIGIN: "https://x.example.ts.net" }, /BYX_HTTPS_ORIGIN/], [{ BYX_LAUNCH_SECRET: LAUNCH_SECRET, PORT: "nope" }, /not a port number/]]) {
    const r = runOnce({ env: { ...base, ...env } });
    assert.equal(r.status, 1, JSON.stringify(env) + ": exit 1, got " + r.status + " / " + r.signal + "\n" + r.stderr); assert.match(r.stderr, re);
    assert.equal(r.stdout, "", "no ready line, nothing on stdout"); assert.ok(!(r.stderr + r.stdout).includes(LAUNCH_SECRET) && !r.stderr.includes(short), "the secret is never printed");
  }
  assert.ok(!fs.existsSync(base.BYX_DATA), "refused before it made its data folder");
});

test("the desktop engine: one BYX_READY line on stdout with the real port, the log in <data>/logs/engine.log, no secret in env, and it stops on end of stdin", async (t) => {
  const d = tmp(t), probe = path.join(d, "probe.js"), out = path.join(d, "probe.json");
  // Runs inside the engine: once server.js has finished loading, records whether the secret is still in process.env.
  fs.writeFileSync(probe, "setImmediate(() => require('fs').writeFileSync(" + JSON.stringify(out) + ", JSON.stringify({ has: 'BYX_LAUNCH_SECRET' in process.env })));\n");
  const s = await startDesktop(t, { nodeArgs: ["--require", probe] });
  assert.ok(s.port > 0 && s.port !== 8601, "a port the OS picked: " + s.port);
  const r = await request(s.port, "GET", "/ver");
  assert.ok(r.status > 0, "it answers on the port it reported");
  assert.deepEqual(JSON.parse(fs.readFileSync(out, "utf8")), { has: false }, "BYX_LAUNCH_SECRET is gone from process.env");
  const log = await waitFor(() => /security: /.test(s.engineLog()) && s.engineLog());
  assert.ok(log, "the startup lines are in engine.log:\n" + s.engineLog());
  assert.match(log, new RegExp("byx on 127\\.0\\.0\\.1:" + s.port + "\\n"), "the real port, not 0");
  assert.ok(!log.includes(LAUNCH_SECRET), "the secret is never logged");
  assert.equal(s.stdout(), "BYX_READY " + s.port + "\n", "exactly one line on stdout");
  s.proc.stdin.end();
  const gone = await Promise.race([s.exited, sleep(8000).then(() => null)]);
  assert.deepEqual(gone, { code: 0, signal: null }, "a clean exit after end of stdin");
  assert.match(s.engineLog(), /stdin end of input without a quit: the app went, stopping/, "a bare end of stdin (the shell died): no quit line came first");
  assert.equal(s.stdout(), "BYX_READY " + s.port + "\n", "still only the one line");
});

test("a Server with no profile is unchanged: no ready line, its port, logs on stdout, no engine.log, and a closed stdin does not stop it", async (t) => {
  const s = await startServer(t, { prefix: "byx-dstart-s-", session: false });      // stdin is /dev/null: end of input at once
  await sleep(400);
  assert.equal(s.proc.exitCode, null, "still running");
  assert.equal((await request(s.port, "GET", "/ver")).status > 0, true);
  assert.match(s.output(), new RegExp("byx on 127\\.0\\.0\\.1:" + s.port));
  assert.doesNotMatch(s.output(), /BYX_READY/);
  assert.ok(!fs.existsSync(path.join(s.data, "logs")), "no engine.log on a Server");
});
