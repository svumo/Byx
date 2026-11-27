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

test("the confirm words are exact (case and spaces aside)", async () => {
  const { confirmOk, CONFIRM_WORDS } = await lib();
  assert.equal(CONFIRM_WORDS, "cut off access"); assert.equal(confirmOk(" Cut Off Access "), true);
  for (const x of ["", "cut off", "cut off access now", null, undefined, 5]) assert.equal(confirmOk(x), false, String(x));
});

test("the screen is wired and builds no markup from server text", () => {
  const ui = fs.readFileSync(path.join(root, "ui", "security.js"), "utf8");
  assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write/.test(ui), "text nodes only");
  const app = fs.readFileSync(path.join(root, "app.js"), "utf8");
  assert.match(app, /security: createSecurity\(/); assert.match(app, /r\.dest === "security" \? "security"/);
  assert.match(fs.readFileSync(path.join(root, "main.js"), "utf8"), /security\.css/);
  assert.match(ui, /\/api\/v2\/security\/panic/); assert.match(ui, /confirm: words/);
});
