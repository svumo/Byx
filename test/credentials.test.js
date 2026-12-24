// Library > Credentials (credentials.js, credential-mask.js, v2/index.js /api/v2/credentials, v2/attach-notes.js): the store and its validation, the ticks, the note a chat
// gets (references, never values), reading one value per manager with stand-in CLIs on PATH (fake op, doppler, bw and dcli scripts), the failure notes, the managers'
// status, the masking (whole and cut across chunks), and the memory note helpers (links and the "looks like a secret" warning).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const CRED = require("../server/credentials");
const MASK = require("../server/credential-mask");
const A = require("../v2/attachments");

const POSIX = process.platform !== "win32";
const VALUE = "s3cr3t-Value-" + Math.random().toString(36).slice(2, 12);
const tmp = (t, p = "cred-") => { const d = fs.mkdtempSync(path.join(os.tmpdir(), p)); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
// Stand-in password manager CLIs (test only): each answers the one reference the test uses with VALUE and refuses anything else with the manager's usual words.
function stubs(dir, { value = VALUE } = {}) {
  const bin = path.join(dir, "bin"); fs.mkdirSync(bin, { recursive: true });
  const put = (n, body) => { fs.writeFileSync(path.join(bin, n), "#!/bin/sh\n" + body); fs.chmodSync(path.join(bin, n), 0o755); };
  put("op", 'case "$1" in\n whoami) echo "me@example.com"; exit 0;;\n read) if [ "$2" = "op://Dev/GitHub/token" ]; then printf "%s\\n" "' + value + '"; exit 0; fi; echo "[ERROR] \\"$2\\" isn\'t an item" >&2; exit 1;;\nesac\nexit 2\n');
  put("doppler", 'if [ "$1" = "me" ]; then echo "Doppler Error: you must provide a token" >&2; exit 1; fi\nif [ "$1 $2 $3 $4 $5 $6 $7 $8" = "secrets get API_KEY --plain -p web -c prd" ]; then printf "%s" "' + value + '-dp"; exit 0; fi\necho "Doppler Error: Could not find requested secret" >&2; exit 1\n');
  put("bw", 'if [ "$1" = "status" ]; then echo \'{"status":"locked"}\'; exit 0; fi\nif [ -z "$BW_SESSION" ]; then echo "You are not logged in." >&2; exit 1; fi\nif [ "$1 $2 $3" = "get password Mail" ]; then printf "%s" "' + value + '-bw"; exit 0; fi\necho "Not found." >&2; exit 1\n');
  put("dcli", 'if [ "$1 $2" = "accounts whoami" ]; then echo "me@example.com"; exit 0; fi\nif [ "$1 $2 $3 $4" = "password Bank --output console" ]; then printf "%s\\n" "' + value + '-dl"; exit 0; fi\nif [ "$1" = "read" ]; then printf "%s" "' + value + '-dr"; exit 0; fi\necho "No matching item" >&2; exit 1\n');
  return bin;
}
const envWith = (bin, extra = {}) => ({ PATH: bin + path.delimiter + "/usr/bin" + path.delimiter + "/bin", HOME: os.homedir(), ...extra });

test("validation: each manager's reference shape, the name, the variable, and the load switch", () => {
  const ok = (e) => assert.equal(CRED.validEntry(e).ok, true, JSON.stringify(e));
  const no = (e, re) => { const r = CRED.validEntry(e); assert.equal(r.ok, false, JSON.stringify(e)); if (re) assert.match(r.error, re); };
  ok({ name: "github-token", manager: "1password", ref: "op://Dev/GitHub/token" });
  ok({ name: "gh2", manager: "1password", ref: "op://Private Vault/GitHub/section/token" });
  no({ name: "gh", manager: "1password", ref: "Dev/GitHub/token" }, /op:\/\/vault/);
  no({ name: "gh", manager: "1password", ref: "op://Dev" });
  ok({ name: "api", manager: "doppler", ref: "doppler://web/prd/API_KEY" });
  no({ name: "api", manager: "doppler", ref: "doppler://web/prd" }, /one secret/);
  no({ name: "api", manager: "doppler", ref: "doppler://web/prd/API KEY" });
  ok({ name: "mail", manager: "bitwarden", ref: "Mail" }); no({ name: "mail", manager: "bitwarden", ref: "--session=x" }, /not starting with -/);
  ok({ name: "bank", manager: "dashlane", ref: "Bank" }); ok({ name: "bank2", manager: "dashlane", ref: "dl://{ABC-123}/password" }); no({ name: "bank", manager: "dashlane", ref: "dl://a b" });
  ok({ name: "e", manager: "env", ref: "MY_TOKEN" }); no({ name: "e", manager: "env", ref: "BYX_TOTP" }, /Byx's own/); no({ name: "e", manager: "env", ref: "1BAD" });
  ok({ name: "o", manager: "other", ref: "the blue notebook" });
  no({ name: "Bad Name", manager: "other", ref: "x" }, /lowercase/); no({ name: "-x", manager: "other", ref: "x" }); no({ name: "x", manager: "keepass", ref: "x" }, /pick a manager/);
  no({ name: "x", manager: "1password", ref: "op://a/b/c", load: true }, /needs a variable name/);
  no({ name: "x", manager: "other", ref: "hint", envVar: "X_TOKEN", load: true }, /cannot load/);
  for (const v of ["PATH", "HOME", "LD_PRELOAD", "ANTHROPIC_API_KEY", "CLAUDE_CONFIG_DIR", "BYX_ALLOWED", "NODE_OPTIONS"]) no({ name: "x", manager: "1password", ref: "op://a/b/c", envVar: v }, /variable name/);
  const r = CRED.validEntry({ name: "x", manager: "1password", ref: " op://a/b/c ", note: " for CI ", envVar: "GH_TOKEN", load: true, value: "never kept", extra: 1 });
  assert.deepEqual(r.entry, { name: "x", manager: "1password", ref: "op://a/b/c", note: "for CI", envVar: "GH_TOKEN", load: true }, "only the known fields, trimmed: no value field survives");
});

test("store: add, edit, remove; unique names and variables; one owner-only file with references only", (t) => {
  const dir = tmp(t), file = path.join(dir, "byx-library", "credentials.json");
  const s = CRED.createCredentialStore({ file });
  assert.deepEqual(s.list(), []);
  assert.equal(s.save({ name: "gh", manager: "1password", ref: "op://Dev/GitHub/token", envVar: "GH_TOKEN" }).ok, true);
  assert.equal(s.save({ name: "gh", manager: "other", ref: "x" }).code, "exists");
  assert.equal(s.save({ name: "gh2", manager: "1password", ref: "op://Dev/GitHub/other", envVar: "GH_TOKEN" }).ok, false, "two entries cannot fill one variable");
  assert.equal(s.save({ name: "nope", manager: "other", ref: "x" }, { create: false }).code, "missing");
  assert.equal(s.save({ name: "gh", manager: "1password", ref: "op://Dev/GitHub/token", envVar: "GH_TOKEN", load: true }, { create: false }).ok, true);
  assert.equal(s.get("gh").load, true);
  assert.equal(s.save({ name: "api", manager: "doppler", ref: "doppler://web/prd/API_KEY" }).ok, true);
  assert.deepEqual(s.list().map((e) => e.name), ["api", "gh"]);
  if (POSIX) assert.equal(fs.statSync(file).mode & 0o777, 0o600, "owner-only (secure-file.js)");
  const raw = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(raw.version, 1); for (const e of raw.entries) assert.deepEqual(Object.keys(e).filter((k) => !["name", "manager", "ref", "note", "envVar", "load"].includes(k)), []);
  assert.equal(s.remove("api").ok, true); assert.equal(s.remove("api").code, "missing");
  fs.writeFileSync(file, "{broken"); assert.deepEqual(s.list(), [], "a damaged file reads as empty");
});

test("ticks: a credential is an attachment type like a skill, closest level wins", () => {
  assert.ok(A.TYPES.includes("credential"));
  const data = A.sanitize({ everywhere: [{ type: "credential", id: "gh", mode: "on" }], "project:web": [{ type: "credential", id: "api", mode: "on" }, { type: "credential", id: "gh", mode: "off" }], "chat:t3": [{ type: "credential", id: "gh", mode: "on" }] });
  const names = (view) => A.resolve(data, view).filter((r) => r.type === "credential" && r.state !== "excluded").map((r) => r.id).sort();
  assert.deepEqual(names({}), ["gh"]); assert.deepEqual(names({ project: "web", chats: ["t1"] }), ["api"]); assert.deepEqual(names({ project: "web", chats: ["t3"] }), ["api", "gh"]);
  assert.match(A.preamble(A.resolve(data, { chats: ["t3"] })), /credentials: gh/);
});

test("the chat note: names, references, the read command and the rule; never a value", () => {
  const entries = [
    { name: "gh", manager: "1password", ref: "op://Dev/GitHub/token", envVar: "GH_TOKEN", load: true },
    { name: "api", manager: "doppler", ref: "doppler://web/prd/API_KEY" },
    { name: "mail", manager: "bitwarden", ref: "Mail Login" },
    { name: "bank", manager: "dashlane", ref: "Bank" },
    { name: "e", manager: "env", ref: "MY_TOKEN" },
    { name: "o", manager: "other", ref: "ask Sam" },
  ];
  const note = CRED.chatNote(entries, entries.map((e) => e.name));
  assert.match(note, /^\[Byx credentials\]/);
  assert.match(note, /gh \(1Password\): op:\/\/Dev\/GitHub\/token; read: op read op:\/\/Dev\/GitHub\/token; Byx loads it into this chat's environment as \$GH_TOKEN/);
  assert.match(note, /api \(Doppler\): doppler:\/\/web\/prd\/API_KEY; read: doppler secrets get API_KEY --plain -p web -c prd/);
  assert.match(note, /bw get password 'Mail Login'/); assert.match(note, /dcli password Bank --output console/); assert.match(note, /\$MY_TOKEN/); assert.match(note, /Byx does not read this one: ask Sam/);
  assert.match(note, /never print a value/); assert.match(note, /op run --/);
  assert.equal(CRED.chatNote(entries, []), "", "none apply: no note");
  assert.equal(CRED.chatNote(entries, ["zzz"]), "");
});

test("reading one value per manager with stand-in CLIs on PATH (op, doppler, bw, dcli) and the environment", { skip: !POSIX && "the stand-in CLIs are sh scripts" }, (t) => {
  const bin = stubs(tmp(t)), env = envWith(bin, { BW_SESSION: "sess", MY_TOKEN: VALUE + "-env" });
  assert.deepEqual(CRED.resolveOne({ manager: "1password", ref: "op://Dev/GitHub/token" }, { env }), { ok: true, value: VALUE }, "one trailing line end is removed");
  assert.deepEqual(CRED.resolveOne({ manager: "doppler", ref: "doppler://web/prd/API_KEY" }, { env }), { ok: true, value: VALUE + "-dp" });
  assert.deepEqual(CRED.resolveOne({ manager: "bitwarden", ref: "Mail" }, { env }), { ok: true, value: VALUE + "-bw" });
  assert.deepEqual(CRED.resolveOne({ manager: "dashlane", ref: "Bank" }, { env }), { ok: true, value: VALUE + "-dl" });
  assert.deepEqual(CRED.resolveOne({ manager: "dashlane", ref: "dl://abc/password" }, { env }), { ok: true, value: VALUE + "-dr" });
  assert.deepEqual(CRED.resolveOne({ manager: "env", ref: "MY_TOKEN" }, { env }), { ok: true, value: VALUE + "-env" });
  // the failures, in words that never carry the CLI's own output
  const why = (e, x = env) => CRED.resolveOne(e, { env: x }).why;
  assert.match(why({ manager: "1password", ref: "op://Dev/Missing/token" }), /not found in 1Password/);
  assert.match(why({ manager: "doppler", ref: "doppler://web/prd/OTHER" }), /not found in Doppler/);
  assert.match(why({ manager: "bitwarden", ref: "Mail" }, envWith(bin)), /Bitwarden is not signed in \(BW_SESSION is not set/);
  assert.match(why({ manager: "dashlane", ref: "Bank" }, envWith(path.join(bin, "nothing-here"))), /Dashlane's CLI \(dcli\) is not installed/);
  assert.match(why({ manager: "env", ref: "UNSET_ONE" }), /not set in Byx's environment/);
  assert.match(why({ manager: "other", ref: "x" }), /does not read Other/);
  const short = stubs(tmp(t), { value: "abc" });
  assert.match(why({ manager: "1password", ref: "op://Dev/GitHub/token" }, envWith(short)), /shorter than 4/);
});

test("resolveForChat: only the switched-on entries among the names; values are masked from then on; failures become one-line notes; the log gets names only", { skip: !POSIX && "sh stand-ins" }, (t) => {
  MASK._reset();
  const bin = stubs(tmp(t)), lines = [];
  const entries = [
    { name: "gh", manager: "1password", ref: "op://Dev/GitHub/token", envVar: "GH_TOKEN", load: true },
    { name: "gone", manager: "1password", ref: "op://Dev/Missing/token", envVar: "GONE_TOKEN", load: true },
    { name: "api", manager: "doppler", ref: "doppler://web/prd/API_KEY", envVar: "API_KEY", load: false },
    { name: "mail", manager: "bitwarden", ref: "Mail", envVar: "MAIL_PW", load: true },
  ];
  const r = CRED.resolveForChat(entries, ["gh", "gone", "api"], { env: envWith(bin), log: (s) => lines.push(s) });
  assert.deepEqual(r.env, { GH_TOKEN: VALUE }, "api is not switched on; mail does not apply");
  assert.deepEqual(r.notes, ["Credential gone was not loaded: the item was not found in 1Password."]);
  assert.equal(MASK.mask("x " + VALUE + " y"), "x [credential gh] y");
  assert.ok(lines.length && lines.every((l) => !l.includes(VALUE)), "the log names the credentials, never a value");
});

test("managers' status: signed in / not signed in / not installed, from cheap checks", { skip: !POSIX && "sh stand-ins" }, async (t) => {
  const dir = tmp(t), bin = stubs(dir); fs.rmSync(path.join(bin, "dcli"));
  const s = await CRED.managerStatus({ env: envWith(bin) });
  assert.equal(s["1password"].state, "signed_in");
  assert.equal(s.doppler.state, "signed_out");
  assert.equal(s.bitwarden.state, "signed_out"); assert.match(s.bitwarden.text, /BW_SESSION/);
  assert.equal(s.dashlane.state, "missing");
  assert.equal(s.env.state, "none"); assert.equal(s.other.state, "none");
});

test("masking: every form of a value, deep objects, and a value cut across two chunks of a stream", () => {
  MASK._reset();
  assert.equal(MASK.active(), false); assert.equal(MASK.mask("abc"), "abc");
  assert.equal(MASK.add("tiny", "abc"), false, "too short to mask");
  MASK.add("gh", 'pa"ss\\word-1234'); MASK.add("ml", "line1\nline2");
  assert.equal(MASK.mask('say pa"ss\\word-1234!'), "say [credential gh]!");
  assert.equal(MASK.mask(JSON.stringify({ t: 'pa"ss\\word-1234' })), '{"t":"[credential gh]"}', "inside JSON text (escaped quote and backslash)");
  assert.equal(MASK.mask("a line1\r\nline2 b"), "a [credential ml] b", "a terminal's \\r\\n line ends");
  const o = { a: [{ text: "x pa\"ss\\word-1234" }], n: 1 }, m = MASK.maskDeep(o);
  assert.notEqual(m, o); assert.equal(m.a[0].text, "x [credential gh]"); assert.equal(o.a[0].text, 'x pa"ss\\word-1234', "the original is not changed");
  const same = { a: "nothing" }; assert.equal(MASK.maskDeep(same), same);
  const sm = MASK.streamMasker();
  let shown = sm.push("VALUE=pa\"ss"); assert.equal(shown, "VALUE=", "the start of a value is held back");
  shown += sm.push("\\word-1234 done"); shown += sm.flush();
  assert.equal(shown, "VALUE=[credential gh] done");
  assert.equal(sm.push("pa") + sm.flush(), "pa", "a held start that never became a value is shown on flush");
  MASK._reset();
});

test("terminal masking: a value with cursor moves inside it is found; mask() and maskDeep() are not escape-aware", () => {
  MASK._reset();
  MASK.add("k", "VALUE-1234");
  const shown = (s) => MASK.visibleView(s).text;
  for (const s of ["VAL\x1b[5;10HUE-1234", "VAL\x1b[?25lUE-1234", "VAL\x1b]0;title\x07UE-1234", "VAL\x1b]0;title\x1b\\UE-1234", "VAL\x1bP1$r\x1b\\UE-1234", "VAL\x1b(B\x1b[mUE-1234", "VAL\x1b7\x1b8UE-1234"]) {
    const m = MASK.maskTerminal("a " + s + " b");
    assert.ok(shown(m).includes("[credential k]") && !shown(m).includes("VALUE-1234"), JSON.stringify(s));
    assert.equal(MASK.mask(s), s, "plain mask() leaves it");
    assert.equal(MASK.maskDeep(s), s);
  }
  assert.equal(MASK.maskTerminal("a VALUE-1234\x1b[K VAL\x1b[CUE-1234\x1b[0m z"), "a [credential k]\x1b[K [credential k]\x1b[0m z", "the escapes around a value are kept");
  const clean = "\x1b[1;32mok\x1b[0m\r\n\x1b]0;t\x07> ";
  assert.equal(MASK.maskTerminal(clean), clean);
  MASK._reset();
});

test("terminal masking: a stream cut inside an escape sequence, inside a value", () => {
  MASK._reset();
  MASK.add("k", "VALUE-1234");
  for (const [a, b] of [["VAL\x1b[", "5;10HUE-1234"], ["VAL\x1b", "[5;10HUE-1234"], ["VAL\x1b]0;ti", "tle\x07UE-1234"], ["VAL\x1b[5;10H", "UE-1234"]]) {
    const sm = MASK.streamMasker();
    const first = sm.push("x=" + a);
    assert.equal(first, "x=", "held: " + JSON.stringify(a));
    const all = first + sm.push(b) + sm.flush();
    assert.equal(all, "x=[credential k]", JSON.stringify([a, b]));
  }
  const sm = MASK.streamMasker();
  assert.equal(sm.push("plain \x1b[1mtext\x1b[0m"), "plain \x1b[1mtext\x1b[0m", "byte for byte");
  assert.equal(sm.pending(), false);
  assert.equal(sm.push("more\x1b["), "more", "an unfinished escape waits");
  assert.equal(sm.heldLength(), 0, "no value characters in it: the short hold");
  assert.equal(sm.push("2K"), "\x1b[2K");
  const long = "\x1b]52;c;" + "A".repeat(20000);
  assert.equal(sm.push(long), long, "a huge unterminated sequence is not held for ever");
  MASK._reset();
});

test("memory note helpers: credential links, and lines that look like they hold a value", async () => {
  const V = await import("../web/src/lib/credentialsView.js");
  assert.deepEqual(V.credentialLinks("Deploy with credential: github-token.\nAlso Credential:api-key and credential: github-token"), ["github-token", "api-key"]);
  const hints = (t) => V.secretHints(t).map((x) => x.kind);
  assert.deepEqual(hints("wifi password: hunter2"), ["a password"]);
  assert.deepEqual(hints("Door PIN: 4711"), ["a PIN"]);
  assert.deepEqual(hints("token = abcdef"), ["a token"]);
  assert.deepEqual(hints("key sk-abcdefghijklmnopqrstuv"), ["an API key (sk-…)"]);
  // Fake tokens are put together at run time so the pre-push secret scan does not flag this file.
  assert.deepEqual(hints("ghp" + "_ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"), ["a GitHub token (ghp_…)"]);
  assert.deepEqual(hints("AKIAABCDEFGHIJKLMNOP"), ["an AWS key (AKIA…)"]);
  assert.deepEqual(hints("slack " + "xoxb" + "-1234567890-abcdef"), ["a Slack token (xox…)"]);
  assert.deepEqual(hints("blob Zx8Kq2LmN4pR7sT1vW3yA6bC9dE0fG5h"), ["a long random-looking string"]);
  for (const fine of ["password: credential: wifi", "password: see 1Password", "token: ${GH_TOKEN}", "commit 0123456789abcdef0123456789abcdef01234567", "the password policy is strict", "PIN: <ask Sam>", "op://Dev/GitHub/token"]) assert.deepEqual(hints(fine), [], fine);
  const p = V.prefillFrom(V.secretHints("wifi password: hunter2")[0], "Office");
  assert.deepEqual(p, { name: "wifi-password", manager: "1password", ref: "", note: "From the memory note Office, line 1" });
  assert.ok(!JSON.stringify(p).includes("hunter2"), "the prefill never carries the value");
  assert.equal(V.refProblem("1password", "op://a/b/c"), ""); assert.match(V.refProblem("doppler", "doppler://a/b"), /one secret/);
});

// ---- the HTTP side and a chat's notes, through createV2 (no server process)
function rig(t, extra = {}) {
  const dir = tmp(t, "credv2-");
  const creds = CRED.createCredentialStore({ file: path.join(dir, "byx-library", "credentials.json") });
  const { createV2 } = require("../v2");
  const v2 = createV2({ dataDir: path.join(dir, "data"), home: dir, projScan: () => [{ name: "web", path: path.join(dir, "web") }], bcast: () => {},
    sendJson: (res, code, o) => { res.code = code; res.body = o; return res; }, writeAllowed: (req) => req.headers["x-byx"] === "1", log: () => {}, credentials: creds,
    deviceScope: (req) => req.headers["x-device"] || "", ...extra });
  const call = (method, url, body, headers = { "x-byx": "1" }) => new Promise((resolve) => {
    const req = new EventEmitter(); req.method = method; req.headers = headers; req.destroy = () => {};
    const res = {}; Promise.resolve(v2.handleApi(req, res, new URL(url, "http://x"))).then(() => resolve(res));
    process.nextTick(() => { if (body !== undefined) req.emit("data", JSON.stringify(body)); req.emit("end"); });
  });
  t.after(() => v2.stop());
  return { dir, creds, v2, call };
}

test("/api/v2/credentials: add, edit, remove (with writeAllowed), a Read only device sees names only, removing takes its ticks away", async (t) => {
  const r = rig(t);
  assert.equal((await r.call("POST", "/api/v2/credentials", { op: "add", entry: { name: "gh", manager: "1password", ref: "op://Dev/GitHub/token" } }, {})).code, 403);
  assert.equal((await r.call("POST", "/api/v2/credentials", { op: "add", entry: { name: "gh", manager: "1password", ref: "nope" } })).code, 400);
  const add = await r.call("POST", "/api/v2/credentials", { op: "add", entry: { name: "gh", manager: "1password", ref: "op://Dev/GitHub/token", envVar: "GH_TOKEN" } });
  assert.equal(add.code, 200); assert.equal(add.body.entries[0].read, "op read op://Dev/GitHub/token");
  assert.equal((await r.call("POST", "/api/v2/credentials", { op: "add", entry: { name: "gh", manager: "other", ref: "x" } })).code, 409);
  assert.equal((await r.call("POST", "/api/v2/credentials", { op: "edit", entry: { name: "gh", manager: "1password", ref: "op://Dev/GitHub/token2" } })).code, 200);
  const list = await r.call("GET", "/api/v2/credentials");
  assert.equal(list.body.entries[0].ref, "op://Dev/GitHub/token2"); assert.ok(list.body.managers.some((m) => m.id === "doppler"));
  const ro = await r.call("GET", "/api/v2/credentials", undefined, { "x-device": "read" });
  assert.deepEqual(ro.body.entries, [{ name: "gh", manager: "1password" }]); assert.equal(ro.body.access, "read");
  await r.call("POST", "/api/v2/attachments", { scope: "project:web", type: "credential", id: "gh", mode: "on" });
  assert.equal(r.v2._store.get()["project:web"].length, 1);
  assert.equal((await r.call("POST", "/api/v2/credentials", { op: "remove", name: "gh" })).code, 200);
  assert.equal(r.v2._store.get()["project:web"], undefined, "its ticks went with it");
  assert.equal((await r.call("POST", "/api/v2/credentials", { op: "remove", name: "gh" })).code, 404);
});

test("/api/v2/credentials: a change is in the audit log with who made it, and the chats it applies to are told of an edit and of a removed entry's ticks", async (t) => {
  const chat = { id: "t1", name: "One", source: "ui", p: { pid: 1 }, pid: 1, turns: 2, status: "idle", idleSince: 0, account: "default", subs: new Set() };
  const terminals = { get: (id) => (id === "t1" ? chat : null), list: () => [chat], info: (x) => x, subscribe: () => () => {} };
  const who = { "x-byx": "1", "tailscale-user-login": "Me@Example.com" }, entry = { name: "gh", manager: "1password", ref: "op://Dev/GitHub/token" };
  const mk = () => { const bc = [], r = rig(t, { terminals, termAccounts: ["default"], defaultAccount: () => "default", bcast: (o) => bc.push(o) }); chat.cwd = r.dir; return { ...r, notes: () => bc.filter((o) => o.type === "attach_note") }; };
  const post = (r, body) => r.call("POST", "/api/v2/credentials", body, who);
  let r = mk();
  assert.equal((await post(r, { op: "add", entry })).body.notified, 0);
  assert.equal((await r.call("POST", "/api/v2/attachments", { scope: "everywhere", type: "credential", id: "gh", mode: "on" })).body.notified, 1); const before = r.notes().length;
  assert.equal((await post(r, { op: "edit", entry: { ...entry, ref: "op://Dev/GitHub/token2" } })).body.notified, 1, "an edit is owed to the chat it applies to"); assert.equal(r.notes().length, before + 1);
  assert.equal((await post(r, { op: "remove", name: "gh" })).code, 200);
  const audit = (await r.call("GET", "/api/v2/security")).body.audit.filter((e) => e.kind === "credentials");
  assert.deepEqual(audit.map((e) => [e.what, e.who]), [["Removed the credential gh", "me@example.com"], ["Changed the credential gh (1Password)", "me@example.com"], ["Added the credential gh (1Password)", "me@example.com"]]);
  r = mk(); await post(r, { op: "add", entry }); r.v2._store.setItem("everywhere", "credential", "gh", "on");      // ticked before this chat was ever told anything: what it is taken to know
  assert.equal((await post(r, { op: "remove", name: "gh" })).body.notified, 1, "the chat it applied to is told it is gone"); assert.equal(r.notes().length, 1);
});

test("a new chat with a credential ticked: its first message carries the note (references only), and credentialEnv loads the switched-on value from the hint", { skip: !POSIX && "sh stand-ins" }, async (t) => {
  MASK._reset();
  const submitted = [], T = new Map();
  const terminals = {
    get: (id) => T.get(id) || null, list: () => [...T.values()].map((x) => terminals.info(x)),
    info: (x) => ({ id: x.id, name: x.name, cwd: x.cwd, status: "idle", model: "", permissionMode: "default", account: x.account, pid: 7, source: "ui", createdAt: 1, lastActiveAt: null, turns: 0, sid: "s", exitCode: null, live: true }),
    create: (c) => { const x = { id: "t" + (T.size + 1), ...c, p: { pid: 7 }, pid: 7, status: "idle", subs: new Set(), eventsFile: null, transcript: null, buf: "", outTotal: 0, turns: 0, sid: "s" }; T.set(x.id, x); return x; },
    waitReady: async () => {}, submit: async (id, text) => { submitted.push([id, text]); },
  };
  const r = rig(t, { terminals, termAccounts: ["default"], defaultAccount: () => "default" });
  const bin = stubs(r.dir); const oldPath = process.env.PATH; process.env.PATH = bin + path.delimiter + oldPath; t.after(() => { process.env.PATH = oldPath; });
  r.creds.save({ name: "gh", manager: "1password", ref: "op://Dev/GitHub/token", envVar: "GH_TOKEN", load: true });
  const out = []; r.v2.handleWs({ type: "v2_term_create", project: "web", account: "default", text: "go", attach: [{ type: "credential", id: "gh", mode: "on" }] }, { reply: (o) => out.push(o), login: "me" });
  const end = Date.now() + 2000; while (!submitted.length && Date.now() < end) await new Promise((x) => setTimeout(x, 10));
  const first = submitted[0][1];
  assert.match(first, /credentials: gh/); assert.match(first, /\[Byx credentials\][\s\S]*gh \(1Password\): op:\/\/Dev\/GitHub\/token; read: op read/); assert.match(first, /never print a value/); assert.match(first, /\n\ngo$/);
  const created = T.get("t1"); assert.deepEqual(created.credHint, { project: "web", attach: [{ type: "credential", id: "gh", mode: "on" }] }, "the bridge handed the launch its project and ticks");
  const env = r.v2.credentialEnv({ id: "t9", source: "ui", cwd: r.dir }, { hint: { project: "web", attach: [{ type: "credential", id: "gh", mode: "on" }] } });
  assert.deepEqual(env.env, { GH_TOKEN: VALUE }); assert.deepEqual(env.notes, []);
  assert.deepEqual(r.v2.credentialEnv({ id: "t9", source: "login", cwd: r.dir }, { hint: { project: "web", attach: [{ type: "credential", id: "gh", mode: "on" }] } }).env, {}, "never for a sign-in terminal");
  assert.ok(!first.includes(VALUE), "the note never holds a value");
  MASK._reset();
});

test("a running chat: ticking a credential sends the change with the credential note; editing the entry (no tick changed) sends the new note once", async () => {
  const { createTold } = require("../v2/term-attach");
  const { createAttachNotes } = require("../v2/attach-notes");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "credan-")), store = A.createStore({ file: path.join(dir, "attachments.json") }), told = createTold({ file: null });
  let entries = [{ name: "gh", manager: "1password", ref: "op://Dev/GitHub/token" }];
  const t = { id: "t1", source: "ui", p: { pid: 1 }, turns: 2, status: "idle", idleSince: 0, cwd: "/x" };
  const notes = createAttachNotes({ terms: { list: () => [t], get: (id) => (id === "t1" ? t : null) }, attachments: store, told, now: () => 1_000_000, projectOf: () => null,
    hasConversation: () => true, credentialNote: (names) => CRED.chatNote(entries, names) });
  told.set("t1", { project: null, keys: [] });
  const r = store.setItem("everywhere", "credential", "gh", "on"); assert.equal(notes.attachmentsChanged(r.before, r.after), 1);
  const pastes = []; const go = async () => { notes.deliver(t, "idle", { send: async (x) => { pastes.push(x); }, onSent: () => {} }); await new Promise((x) => setTimeout(x, 5)); };
  await go();
  assert.equal(pastes.length, 1); assert.match(pastes[0], /^\[Byx note\] Attached credential gh\./); assert.match(pastes[0], /\[Byx credentials\][\s\S]*op:\/\/Dev\/GitHub\/token/);
  await go(); assert.equal(pastes.length, 1, "nothing owed");
  entries = [{ name: "gh", manager: "1password", ref: "op://Dev/GitHub/token-v2" }];
  assert.equal(notes.credentialsChanged(), 1, "the edit is owed to the chat it applies to");
  await go(); assert.equal(pastes.length, 2); assert.match(pastes[1], /Updated the credentials this chat may use/); assert.match(pastes[1], /token-v2/);
  await go(); assert.equal(pastes.length, 2, "told once");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("the chat's banner when a credential was not loaded at its start", async () => {
  const D = await import("../web/src/lib/termData.js");
  const b = D.termBanners({ status: "idle", live: true, credentialNotes: ["Credential gone was not loaded: the item was not found in 1Password."] });
  const c = b.find((x) => x.key === "creds");
  assert.ok(c); assert.match(c.title, /gone was not loaded/); assert.match(c.text, /started without it/);
  assert.equal(D.termBanners({ status: "idle", live: true }).some((x) => x.key === "creds"), false);
});
