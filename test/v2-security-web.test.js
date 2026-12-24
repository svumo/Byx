// Security screen front end: pure helpers (web/src/lib/securityData.js) and a source check that the UI never builds markup from server text.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const root = path.join(__dirname, "..", "web", "src");
const lib = () => import(pathToFileURL(path.join(root, "lib", "securityData.js")).href);

test("aboutText: when this server process started; empty when unknown", async () => {
  const { aboutText } = await lib(), now = Date.UTC(2026, 10, 15, 12, 0, 0);
  assert.equal(aboutText({ startedAt: now - 3 * 60000 }, now), "Started 3 min ago");
  assert.equal(aboutText({ startedAt: now - 30000 }, now), "Started just now"); assert.equal(aboutText({ startedAt: now - 26 * 3600e3 }, now), "Started 1 d ago");
  assert.equal(aboutText(null, now), ""); assert.equal(aboutText({}, now), "");
});

test("unlockText: states and the day when it is not today", async () => {
  const { unlockText, clock } = await lib();
  const at = new Date(2026, 10, 15, 14, 30).getTime(), now = new Date(2026, 10, 15, 9, 0).getTime();
  assert.equal(unlockText(null), "No second factor set up"); assert.equal(unlockText({ enabled: false }), "No second factor set up");
  assert.equal(unlockText({ enabled: true, unlocked: false }), "Locked"); assert.equal(unlockText({ enabled: true, unlocked: true }), "Unlocked");
  assert.equal(unlockText({ enabled: true, unlocked: true, until: at }, now), "Unlocked until 14:30");
  assert.match(unlockText({ enabled: true, unlocked: true, until: at + 24 * 3600e3 }, now), /^Unlocked until \w{3} 14:30$/);
  assert.equal(clock(new Date(2026, 10, 15, 3, 5).getTime()), "03:05");
});

test("headState: Lock now shows whenever a second factor is on and this browser is unlocked, also after a state that hid it; never on Byx Desktop", async () => {
  const { headState } = await lib(), on = { unlock: { enabled: true, unlocked: true } };
  const seq = [null, { unlock: { enabled: false } }, { unlock: { enabled: true, unlocked: false } }, { profile: "desktop", unlock: { enabled: true, unlocked: true } }, on];
  assert.deepEqual(seq.map((d) => headState(d).lock), [false, false, false, false, true], "hidden while loading, without a factor, locked and on desktop; shown again once unlocked");
  assert.equal(headState(on, true).lock, true); assert.equal(headState(on, true).lockDisabled, true, "busy disables it, it does not hide it");
  assert.deepEqual([headState({ profile: "desktop" }).pill, headState(on).pill, headState(null).pill], [false, true, true]);
  const ui = fs.readFileSync(path.join(root, "ui", "security.js"), "utf8");
  assert.match(ui, /lockBtn\.hidden = !st\.lock/); assert.equal((ui.match(/lockBtn\.hidden\s*=/g) || []).length, 1, "one place sets it, from headState, on every draw");
});

test("paired devices: the approval question, the device line, the re-confirm mark and the code check", async () => {
  const { approveText, deviceText, needsReconfirm, codeOk } = await lib(), now = Date.UTC(2026, 10, 27, 12, 0, 0);
  assert.equal(approveText({ name: "Laptop", os: "windows", code: "4F7-K2Q" }), "Approve 'Laptop' (Windows), code 4F7-K2Q?");
  assert.equal(approveText({ name: "Mac", os: "macos", code: "ABC-DEF" }), "Approve 'Mac' (macOS), code ABC-DEF?");
  assert.match(deviceText({ os: "linux", pairedAt: Date.UTC(2026, 10, 3, 12), lastSeen: now - 5 * 60000 }, now), /^Linux · paired 3 Nov · last seen 5 min ago$/);
  assert.match(deviceText({ os: "windows", pairedAt: now, lastSeen: null }, now), /not used yet$/);
  assert.match(deviceText({ os: "windows", pairedAt: now, lastSeen: null, autoAdded: true }, now), /not used yet · its machine is not in BYX_DEVICES: device access only, no browser console$/, "a machine only pairing lets in is marked");
  assert.equal(needsReconfirm({ reconfirmBy: now - 1 }, now), true); assert.equal(needsReconfirm({ reconfirmBy: now + 1 }, now), false);
  for (const [v, ok] of [["123456", true], ["123 456", true], ["12345", false], ["abcdef", false], [null, false]]) assert.equal(codeOk(v), ok, String(v));
  const ui = fs.readFileSync(path.join(root, "ui", "security.js"), "utf8");
  assert.match(ui, /\/api\/v2\/security\/devices\//); assert.match(ui, /deviceCall\("approve", \{ id: p\.id, code:/); assert.match(ui, /deviceCall\("revoke"/);
});

test("Allow Bypass perms row: hidden unless the engine offers it; off, on with the warning and the restart note, and locked by BYX_ALLOW_BYPASS", async () => {
  const { bypassRow, BYPASS_WARNING, BYPASS_RESTART_NOTE } = await lib();
  assert.equal(bypassRow(null), null); assert.equal(bypassRow({ ok: false }), null); assert.equal(bypassRow({ ok: true, on: true, env: true, available: false }), null, "a Server");
  assert.deepEqual(bypassRow({ ok: true, on: false, env: false, available: true }), { checked: false, disabled: false, title: "", notes: [] });
  assert.deepEqual(bypassRow({ ok: true, on: true, env: false, available: true }), { checked: true, disabled: false, title: "", notes: [BYPASS_WARNING, BYPASS_RESTART_NOTE] });
  assert.deepEqual(bypassRow({ ok: true, on: true, env: true, available: true }), { checked: true, disabled: true, title: "BYX_ALLOW_BYPASS is set, so it decides", notes: [BYPASS_WARNING, BYPASS_RESTART_NOTE] });
  assert.equal(BYPASS_WARNING, "Chats can then run any command or edit any file without asking. Only use it in folders you trust.");
  assert.equal(BYPASS_RESTART_NOTE, "New chats get it. Running chats get it when they restart; picking Bypass perms on a chat restarts it.");
});

test("the confirm words are exact (case and spaces aside)", async () => {
  const { confirmOk, CONFIRM_WORDS } = await lib();
  assert.equal(CONFIRM_WORDS, "cut off access"); assert.equal(confirmOk(" Cut Off Access "), true);
  for (const x of ["", "cut off", "cut off access now", null, undefined, 5]) assert.equal(confirmOk(x), false, String(x));
});

test("the screen is wired and builds no markup from server text", async () => {
  const ui = fs.readFileSync(path.join(root, "ui", "security.js"), "utf8");
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write/.test(ui), "text nodes only");
  // R18: the Security page's parts are Settings sections now (Sign-in and security, Approvals and audit); #/security redirects to the second (lib/group.js)
  const settings = fs.readFileSync(path.join(root, "ui", "settings.js"), "utf8");
  assert.match(settings, /const security = createSecurity\(/); assert.match(settings, /security: security\.signIn,/); assert.match(settings, /approvals: security\.approvals,/);
  const web = (f) => import(require("url").pathToFileURL(path.join(root, f)).href);
  assert.deepEqual((await web("lib/showing.js")).whatShows({ route: (await web("lib/group.js")).parseRoute("#/security") }), { replace: "#/settings/approvals" }, "the old address goes to the Settings section");
  assert.match(fs.readFileSync(path.join(root, "app.js"), "utf8"), /if \(d\.replace\) \{ location\.replace\(d\.replace\); return; \}/);
  assert.match(fs.readFileSync(path.join(root, "main.js"), "utf8"), /settings\.css/);
  assert.match(ui, /\/api\/v2\/security\/panic/); assert.match(ui, /confirm: words/);
});
