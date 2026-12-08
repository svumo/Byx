// Per-profile features (Byx Desktop spec, section 5 step 6): the desktop profile has no Web Push (a notification goes to the app's shell as a v2_notify message through the
// pushSender seam), its Security screen is the audit log only, and on both profiles the ssh host list is called "SSH hosts" while its API and stored keys stay as they were.
// The regression line: with no profile, push, security and the ssh host routes answer exactly as before.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const { pathToFileURL } = require("url");
const P = require("../v2/push");
const { createSecurity } = require("../v2/security");
const { createV2 } = require("../v2");
const { startServer, startDesktop, request } = require("./helpers/server");

const ROOT = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "byx-feat-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const withProfile = (t, v) => { const saved = process.env.BYX_PROFILE; if (v === undefined) delete process.env.BYX_PROFILE; else process.env.BYX_PROFILE = v; t.after(() => { if (saved === undefined) delete process.env.BYX_PROFILE; else process.env.BYX_PROFILE = saved; }); };
const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: Buffer.alloc(65, 7).toString("base64url"), auth: Buffer.alloc(16, 7).toString("base64url") } };

function v2rig(t, extra = {}) {
  const dir = tmp(t), sent = [], told = [];
  const v2 = createV2({ dataDir: path.join(dir, "data"), home: dir, projScan: () => [], bcast: (m) => told.push(m), sendJson: (res, code, o) => { res.code = code; res.body = o; return res; },
    writeAllowed: (req) => req.headers["x-byx"] === "1", log: () => {}, pushSender: async (s, p) => { sent.push({ s, p: JSON.parse(p) }); }, panic: async () => ["panicked"], ...extra });
  const call = (method, url, body) => new Promise((resolve) => {
    const req = new EventEmitter(); req.method = method; req.headers = { "x-byx": "1" }; req.destroy = () => {}; const res = { setHeader() {} };
    Promise.resolve(v2.handleApi(req, res, new URL(url, "http://x"))).then(() => resolve(res));
    process.nextTick(() => { if (body !== undefined) req.emit("data", JSON.stringify(body)); req.emit("end"); });
  });
  return { dir, v2, call, sent, told };
}

test("push, local mode: no VAPID keys or subscriptions, one hand-off per notification to the sender with no subscription, the local prefs and the minute dedupe still apply", async (t) => {
  const dir = tmp(t), got = []; let clock = 1000, prefs = {};
  assert.throws(() => P.createPush({ dataDir: dir, local: true }), /needs a sender/, "a local push with nowhere to send is a wiring mistake");
  const push = P.createPush({ dataDir: dir, local: true, sender: async (s, payload, opts) => { got.push({ s, payload: JSON.parse(payload), opts }); }, getPrefs: (l) => (l === "" ? prefs : { needsYou: false }), now: () => clock });
  assert.equal(push.local, true);
  assert.deepEqual(await push.notify({ kind: "needs_you", title: "probe", body: "Needs your approval", tag: "t1:needs:1", url: "/v2/#/sessions/t1" }), { sent: 1, failed: 0 });
  assert.deepEqual(got, [{ s: null, payload: { title: "probe", body: "Needs your approval", url: "/v2/#/sessions/t1", tag: "t1:needs:1", kind: "needs_you" }, opts: { local: true } }]);
  assert.equal((await push.notify({ kind: "needs_you", title: "probe", tag: "t1:needs:1" })).skipped, "duplicate"); clock += 61000;
  assert.equal((await push.notify({ kind: "finished", title: "done", tag: "f1" })).skipped, "turned off", "finish is off by default");
  prefs = { anyFinish: true }; assert.equal((await push.notify({ kind: "finished", title: "done", tag: "f1" })).sent, 1, "this computer's own choice (the local login) steers it");
  assert.equal((await push.notify({ kind: "nonsense", title: "x" })).skipped, "bad notification");
  assert.deepEqual(push.subscribe("", sub), { ok: false, error: "no web push on this computer" });
  assert.deepEqual(fs.readdirSync(dir), [], "no push-vapid.json, no push-subs.json");
  let windows = 0; const lines = [];
  const tray = P.createPush({ dataDir: dir, local: true, sender: async () => { if (!windows) throw Object.assign(new Error("no window connected"), { code: "no_window" }); }, log: (l) => lines.push(l) });
  assert.deepEqual(await tray.notify({ kind: "failed", title: "x", tag: "q" }), { sent: 0, failed: 1 }, "no window: counted as failed, never thrown at the bridge");
  windows = 1; assert.deepEqual(await tray.notify({ kind: "failed", title: "x", tag: "q" }), { sent: 1, failed: 0 }, "an undelivered one does not hold back its repeat");
  assert.deepEqual(lines, [], "no window is not worth a log line");
  const bad = P.createPush({ dataDir: dir, local: true, sender: async () => { throw new Error("socket gone"); }, log: (l) => lines.push(l) });
  assert.deepEqual(await bad.notify({ kind: "failed", title: "x", tag: "q" }), { sent: 0, failed: 1 }); assert.match(lines[0], /local notify failed: socket gone/);
});

// Byx Desktop's "System notifications" switch (owner, macOS VM, 2026-11-30: it was a fixed "On" tag): a real on/off kept in settings as notify.system, which stops every
// native notification while it is off, whatever the four choices say. Missing = on, so a computer that never touched it keeps getting them.
test("System notifications switch: settings keep notify.system (true or false only), and off stops every local notification until it is on again", async (t) => {
  const S = require("../v2/settings");
  const st = S.createSettings({ file: path.join(tmp(t), "settings.json") });
  assert.equal(st.set("", { notify: { system: false } }).ok, true); assert.equal(st.notifyPrefs("").system, false);
  assert.equal(st.set("", { notify: { system: "off" } }).ok, false, "a boolean only");
  assert.deepEqual(S.NOTIFY_DEFAULTS, { needsYou: true, failed: true, review: true, anyFinish: false }, "not one of the four defaults: missing means on");
  let prefs = { system: false }; const got = [];
  const push = P.createPush({ dataDir: tmp(t), local: true, sender: async (_s, payload) => { got.push(JSON.parse(payload)); }, getPrefs: () => prefs });
  assert.deepEqual(await push.notify({ kind: "needs_you", title: "probe", tag: "s1" }), { sent: 0, failed: 0, skipped: "system notifications off" });
  assert.equal((await push.notify({ kind: "failed", title: "probe", tag: "s2" })).skipped, "system notifications off", "every kind");
  prefs = { system: true }; assert.equal((await push.notify({ kind: "needs_you", title: "probe", tag: "s1" })).sent, 1, "on again: sent (the one held back was never counted as sent)");
  prefs = {}; assert.equal((await push.notify({ kind: "failed", title: "probe", tag: "s3" })).sent, 1, "never set: on");
  assert.equal(got.length, 2);
});

test("System notifications switch on the page: a switch bound to notify.system (no fixed On tag), the choices only while it is on, and the OS note with its settings button", async () => {
  const nc = read("web/src/ui/notifyControl.js");
  assert.doesNotMatch(nc, /tag\("On"\)/, "no more fixed On");
  assert.match(nc, /switchEl\(\{ checked: sysOn, label: "System notifications", onChange: \(x\) => setPref\("system", x\) \}\)/);
  assert.match(nc, /on = v\.state === "on" \|\| sysOn/, "the choices hide while it is off");
  assert.match(nc, /n\.canOpen && hasShell\(\) \? h\("button"[^)]*onClick: openOsSettings \}, "Open notification settings"\)/);
  const V = await import(pathToFileURL(path.join(ROOT, "web", "src", "lib", "pushView.js")).href);
  assert.equal(V.systemOn(null), true); assert.equal(V.systemOn({}), true); assert.equal(V.systemOn({ system: true }), true); assert.equal(V.systemOn({ system: false }), false);
  assert.deepEqual(V.systemNote("mac"), { where: "System Settings › Notifications", canOpen: true });
  assert.deepEqual(V.systemNote("win"), { where: "Settings › System › Notifications", canOpen: true });
  assert.deepEqual(V.systemNote("other"), { where: "your system's notification settings", canOpen: false }, "Linux: no page to open, so no button");
  assert.match(nc, /no notifications on this computer while this is off/); assert.match(nc, /allow Byx in " \+ n\.where/);
  assert.equal(V.deskOs({ platform: "MacIntel" }), "mac"); assert.equal(V.deskOs({ platform: "Win32" }), "win"); assert.equal(V.deskOs({ platform: "Linux x86_64" }), "other");
  const sh = read("web/src/lib/shell.js"); assert.match(sh, /export const openNotifySettings = \(\) => call\("open_notify_settings"\)/);
  const main = fs.readFileSync(path.join(ROOT, "desktop", "src-tauri", "src", "main.rs"), "utf8");
  assert.match(main, /fn open_notify_settings\(\) -> Result<\(\), String> \{\s*let Some\(page\) = policy::notify_settings_url\(std::env::consts::OS\)/, "a fixed page per OS, nothing from the window");
});

test("createV2 on the desktop profile: every /api/v2/push/* path is a 404, and a terminal's notification goes through pushSender once", async (t) => {
  withProfile(t, "desktop");
  const r = v2rig(t);
  for (const [m, p] of [["GET", "/api/v2/push/key"], ["GET", "/api/v2/push/status"], ["POST", "/api/v2/push/subscribe"], ["POST", "/api/v2/push/unsubscribe"], ["POST", "/api/v2/push/test"]]) assert.equal((await r.call(m, p, m === "POST" ? { subscription: sub } : undefined)).code, 404, m + " " + p);
  assert.equal((await r.v2.push.notify({ kind: "failed", title: "chat (work)", body: "Hit its usage limit", tag: "t1:failed:1" })).sent, 1);
  assert.deepEqual(r.sent.map((x) => [x.s, x.p.kind, x.p.title]), [[null, "failed", "chat (work)"]]);
  assert.ok(!fs.existsSync(path.join(r.dir, "data", "push-vapid.json")), "no VAPID key pair is ever made");
});

test("createV2 with no profile (the regression line): Web Push as before, through the same pushSender seam per subscription", async (t) => {
  withProfile(t, undefined);
  const r = v2rig(t);
  assert.equal((await r.call("GET", "/api/v2/push/key")).code, 200);
  assert.equal((await r.call("POST", "/api/v2/push/subscribe", { subscription: sub })).code, 200);
  assert.equal((await r.v2.push.notify({ kind: "failed", title: "x", tag: "f" })).sent, 1); assert.equal(r.sent[0].s.endpoint, sub.endpoint);
  const g = await r.call("GET", "/api/v2/security"); assert.equal(g.code, 200); assert.equal(g.body.profile, undefined); assert.ok(Array.isArray(g.body.checklist)); assert.equal(g.body.panicReady, true);
});

test("server.js wires the desktop profile's pushSender to a v2_notify for the shell's own sockets only and takes the panic switch away; a Server keeps Web Push and panic", () => {
  const src = read("server/server.js");
  assert.match(src, /pushSender: PROFILE === "desktop" \? \(_sub, payload\) => \{ if \(!bcastTo\(shellClients, \{ type: "v2_notify", \.\.\.JSON\.parse\(payload\) \}\)\) throw Object\.assign\(new Error\([^)]*\), \{ code: "no_window" \}\); \} : null/);
  assert.match(src, /const bcastTo = \(set, o\) => \{[^\n]*return n; \}/, "bcastTo says how many sockets it reached");
  assert.match(src, /if \(DESKTOP && GATE\.fromShell\(req\)\) \{ shellClients\.add\(ws\); ws\.on\("close", \(\) => shellClients\.delete\(ws\)\);/, "a /ws from the shell (no browser headers) is one of the shell's");
  assert.match(src, /panic: PROFILE === "desktop" \? null : \(o\) => panicNow\(o\)/);
  const P2 = read("src/protocol.ts"); assert.match(P2, /type: "v2_notify"; kind: "needs_you" \| "failed" \| "review" \| "finished"; title: string; body: string; url: string; tag: string/);
});

test("security, audit only: GET is the audit log and when this process started, nothing about unlock, panic or the tailnet checklist; lock and panic are 404", async (t) => {
  const dir = tmp(t), calls = [];
  const S = createSecurity({ dataDir: dir, stepUp: null, auditOnly: true, panic: async () => { calls.push("panic"); return []; }, sendJson: (res, code, b) => { res.code = code; res.body = b; return res; }, needPost: () => true, readJson: async () => ({ confirm: "cut off access", code: "123456" }), now: () => 5000, uptime: () => 2 });
  S.record({ kind: "access", what: "Connection refused: not from one of our pages (wrong or missing Origin)", who: "local", res: "blocked" });
  const call = async (method, p) => { const req = new EventEmitter(); req.method = method; req.headers = { "x-byx": "1" }; const res = { setHeader() { throw new Error("no cookie is ever set"); } }; await S.handleApi(req, res, new URL(p, "http://x")); return res; };
  const g = await call("GET", "/api/v2/security");
  assert.equal(g.code, 200); assert.deepEqual(Object.keys(g.body).sort(), ["about", "audit", "ok", "profile"]); assert.equal(g.body.profile, "desktop"); assert.equal(g.body.audit[0].res, "blocked"); assert.deepEqual(g.body.about, { startedAt: 3000 });
  for (const p of ["/api/v2/security/lock", "/api/v2/security/panic", "/api/v2/security/nope"]) assert.equal((await call("POST", p)).code, 404, p);
  assert.deepEqual(calls, [], "the panic function is never reached");
  assert.ok(S.matches("/api/v2/security/panic"), "still claimed here, so nothing further down answers it");
});

test("a running engine: the desktop profile's Security answer is the audit log only and push is gone, and it never loads stepup.js or passkeys.js; a Server with no profile is unchanged", async (t) => {
  const d = tmp(t), probe = path.join(d, "probe.js"), out = path.join(d, "loaded.json");
  // Runs inside the engine: on its way out, records which of the second-factor modules were ever loaded.
  fs.writeFileSync(probe, "process.on('exit', () => require('fs').writeFileSync(" + JSON.stringify(out) + ", JSON.stringify(Object.keys(require.cache).map((f) => require('path').basename(f)).filter((f) => /^(stepup|passkeys)\\.js$/.test(f)))));\n");
  // As the shell runs it (PORT=0, the BYX_READY port, the local gate: test/local-auth.test.js), so every request carries the app Origin and the launch secret.
  const desk = await startDesktop(t, { prefix: "byx-feat-d-", nodeArgs: ["--require", probe], env: { BYX_UI_ORIGIN: "tauri://localhost" } });
  const app = { origin: "tauri://localhost", "x-byx-launch": desk.secret };
  const csrf = (await request(desk.port, "GET", "/api/stepup", app)).json.csrf;
  const dreq = (method, p, body) => request(desk.port, method, p, { ...app, ...(method === "GET" ? {} : { "x-byx": "1", "content-type": "application/json", "x-csrf-token": csrf }) }, body);
  let r = await dreq("GET", "/api/v2/security"); assert.equal(r.status, 200); assert.equal(r.json.profile, "desktop"); assert.equal("checklist" in r.json, false); assert.equal("unlock" in r.json, false);
  assert.equal((await dreq("POST", "/api/v2/security/panic", JSON.stringify({ confirm: "cut off access" }))).status, 404);
  assert.equal((await dreq("POST", "/api/v2/security/lock", "{}")).status, 404);
  assert.equal((await dreq("GET", "/api/v2/push/key")).status, 404);
  assert.equal((await dreq("GET", "/api/servers")).status, 200, "the SSH hosts list keeps its route on the desktop profile");
  desk.proc.stdin.end(); await desk.exited;
  assert.deepEqual(JSON.parse(fs.readFileSync(out, "utf8")), [], "the desktop engine never loaded the second factor");
  const srv = await startServer(t, { prefix: "byx-feat-s-" });
  r = await srv.req("GET", "/api/v2/security"); assert.equal(r.status, 200); assert.equal(r.json.profile, undefined); assert.ok(r.json.checklist.length > 0); assert.equal(r.json.panicReady, true);
  assert.equal((await srv.req("GET", "/api/v2/push/key")).status, 200);
  r = await srv.req("GET", "/api/servers"); assert.equal(r.status, 200); assert.deepEqual(r.json, { ok: true, servers: [] }, "same route, same shape");
  r = await srv.req("GET", "/api/servers/detail?alias=nope"); assert.equal(r.json.error, "unknown SSH host");
});

test("SSH hosts: the API keeps its routes and stored keys, only the words change", (t) => {
  const { createServers } = require("../server/servers");
  const dir = tmp(t); fs.writeFileSync(path.join(dir, "config"), "Host box\n  HostName 10.0.0.2\n");
  const s = createServers({ sshDir: dir, stub: "unused.js", log: () => {} });
  assert.match(s.addHost({ alias: "box", host: "h" }).error, /^An SSH host called box already exists$/);
  assert.equal(s.detail("nope").error, "unknown SSH host");
  const srv = read("server/server.js"); for (const p of ["/api/servers", "/api/servers/detail", "/api/servers/add", "/api/servers/check"]) assert.ok(srv.includes('path: "' + p + '"'), p + " is still served");
  assert.ok(read("web/src/lib/data.js").includes("/api/servers"), "the console still calls /api/servers");
  const sb = read("web/src/ui/sidebarServers.js");
  // R6 (spec 6.1): the section's title is now "Machines" (sidebarMachines.js LINKED_TITLE) on both profiles; its key stays "servers"
  assert.ok(sb.includes('secToggle("servers", LINKED_TITLE, count)') && sb.includes('secMove("servers", LINKED_TITLE)') && read("web/src/ui/sidebarMachines.js").includes('LINKED_TITLE = "Machines"'), "the section key stays \"servers\" (saved layouts and folded sections carry over)");
  assert.ok(read("web/src/lib/sidebarPrefs.js").includes("serverOrder"), "the stored layout keys are unchanged");
});

test("SSH hosts: no screen still calls the ssh host list \"Servers\" (a Server now means a Byx Server)", async () => {
  const files = ["web/src/ui/sidebarServers.js", "web/src/ui/addServer.js", "web/src/ui/fleet.js", "web/src/ui/mention.js", "web/src/lib/mentionData.js"];      // pages.js is checked by its two lines below: its other "server" words mean Byx itself (Server usage)
  for (const f of files) {
    const strings = (read(f).match(/"[^"\n]*"/g) || []).filter((s) => /\bservers?\b/i.test(s) && !/^"[\w./-]*"$/.test(s));
    assert.deepEqual(strings, [], f + ": no visible text says server");
  }
  const pages = read("web/src/ui/pages.js") + read("web/src/ui/settings.js") + read("web/src/ui/settingsGeneral.js"); assert.ok(pages.includes("terminals and SSH hosts.\"") && !/terminals and servers/.test(pages));      // R17: Settings' brand line went with the concept's #prefs
  const M = await import(pathToFileURL(path.join(ROOT, "web", "src", "lib", "mentionData.js")).href);
  assert.deepEqual(M.KINDS.find((k) => k[0] === "server"), ["server", "SSH hosts"]); assert.equal(M.GROUP_TITLE.server, "SSH hosts"); assert.match(M.EMPTY_TEXT.server, /^No SSH hosts in/);
  assert.match(read("docs/COMPLIANCE.md"), /SSH hosts/);      // the README no longer lists features one by one; COMPLIANCE.md is the page that says what the SSH hosts list does
  for (const f of ["README.md", ...fs.readdirSync(path.join(ROOT, "docs")).filter((n) => n.endsWith(".md") && n !== "SECURITY-FIXES.md").map((n) => "docs/" + n)]) assert.doesNotMatch(read(f), /ssh servers/i, f);      // SECURITY-FIXES.md quotes a test title that says it
});

test("the console: Security hides unlock, panic and the authenticator link on the desktop profile, and the notification control knows Byx Desktop shows them itself", async () => {
  const ui = read("web/src/ui/security.js");
  // R18 moved the page into Settings › Safety: on the desktop profile Sign-in and security has no second-factor rows and Approvals and audit no panic switch
  assert.match(ui, /data\.profile === "desktop"/); assert.match(ui, /const rows = auditOnly\(\) \? \[\] :/); assert.match(ui, /if \(auditOnly\(\) \|\| !data\) return null;/);
  const nc = read("web/src/ui/notifyControl.js"); assert.match(nc, /r\.status === 404/); assert.match(nc, /server = "local"/);
  const { pushView, NOTIFY_DEFAULTS } = await import(pathToFileURL(path.join(ROOT, "web", "src", "lib", "pushView.js")).href);
  const v = pushView({ supported: false, server: "local" }); assert.deepEqual([v.state, v.canEnable, v.canDisable, v.canTest], ["local", false, false, false]); assert.match(v.text, /desktop app/);
  assert.deepEqual(NOTIFY_DEFAULTS, require("../v2/settings").NOTIFY_DEFAULTS, "the page's defaults are the server's");
});
