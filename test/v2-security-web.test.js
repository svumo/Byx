// Security screen front end: pure helpers (web/src/lib/securityData.js) and a source check that the UI never builds markup from server text.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const root = path.join(__dirname, "..", "web", "src");
const lib = () => import(pathToFileURL(path.join(root, "lib", "securityData.js")).href);

test("aboutText: commit, subject, how long ago it was deployed and restarted; honest when there is no record", async () => {
  const { aboutText } = await lib(), now = Date.UTC(2026, 10, 15, 12, 0, 0);
  const a = { deployed: { commit: "3c2c5c3abcdef0123456789abcdef0123456789a", subject: "Test placeholder", at: now - 4 * 60000, restarted: true }, startedAt: now - 3 * 60000 };
  assert.equal(aboutText(a, now), "Running 3c2c5c3 “Test placeholder” · deployed 4 min ago · restarted 3 min ago");
  assert.match(aboutText({ ...a, deployed: { ...a.deployed, restarted: false } }, now), /copied 4 min ago/, "copied but not restarted is not called deployed");
  assert.equal(aboutText({ deployed: null, startedAt: now - 30000 }, now), "Running (no deploy record yet) · restarted just now");
  assert.equal(aboutText({ deployed: { commit: "abc1234", subject: "x".repeat(80), at: now - 2 * 3600e3 }, startedAt: now - 26 * 3600e3 }, now).includes("…”"), true, "long subjects are cut");
  assert.equal(aboutText(null, now), "");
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

test("only approvals and command permissions are security decisions; the confirm words are exact (case and spaces aside)", async () => {
  const { isApproval, confirmOk, CONFIRM_WORDS } = await lib();
  assert.equal(isApproval({ group: "needs", kind: "approval" }), true); assert.equal(isApproval({ group: "needs", kind: "permission" }), true);
  for (const x of [{ group: "needs", kind: "router" }, { group: "review", kind: "approval" }, { group: "needs", kind: "failed" }, null, undefined]) assert.equal(isApproval(x), false, JSON.stringify(x));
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
