// The page's side of the usage service (web/src/lib/usageView.js, fleet.js, group.js): how old, where from, stale or signed out, said out loud.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

test("ago and updatedText: 'updated 2 min ago · source', and a plain statement when there are no numbers", async () => {
  const { ago, updatedText } = await lib("usageView.js"), now = 1_000_000_000;
  assert.equal(ago(0, now), ""); assert.equal(ago(now - 10_000, now), "just now"); assert.equal(ago(now - 120_000, now), "2 min ago"); assert.equal(ago(now - 3 * 3600e3, now), "3 h ago"); assert.equal(ago(now - 50 * 3600e3, now), "2 d ago");
  assert.equal(updatedText({ id: "spare", at: now - 120_000, source: "api" }, now), "updated 2 min ago · Anthropic usage API");
  assert.equal(updatedText({ id: "work", at: now - 600_000, source: "crosstalk" }, now), "updated 10 min ago · Crosstalk session records");
  assert.equal(updatedText({ id: "personal", at: 0, source: null }, now), "no numbers yet"); assert.equal(updatedText(null), "");
});

test("usageStatus: signed out is never just stale, stale is never ok, a healthy account says nothing", async () => {
  const { usageStatus } = await lib("usageView.js");
  assert.deepEqual(usageStatus({ stale: false }), { level: "ok", label: "", reason: "" }); assert.equal(usageStatus(null).level, "ok");
  assert.deepEqual(usageStatus({ stale: true, staleReason: "numbers last updated 12 min ago", error: null }), { level: "stale", label: "Stale", reason: "numbers last updated 12 min ago" });
  const so = usageStatus({ stale: true, signedOut: true, error: "Signed out: the login has expired." });
  assert.equal(so.level, "signedout"); assert.equal(so.label, "Signed out"); assert.match(so.reason, /login has expired/);
});

test("usageMap carries the freshness fields; accountStrip and accountRows keep a signed-out account that has no numbers, with the server's row", async () => {
  const { usageMap } = await lib("group.js"), { accountStrip, accountRows } = await lib("fleet.js");
  (await lib("accounts.js")).setAccounts(require("../accounts").publicList());
  const st = { usageAll: [
    { id: "spare", pct5h: 40, pct7d: 10, resetAt: 5, at: 111, source: "api", stale: false },
    { id: "work", pct5h: 55, pct7d: null, at: 99, source: "crosstalk", stale: true, staleReason: "Access token expired.", error: "Access token expired." },
    { id: "personal", pct5h: null, pct7d: null, at: 0, source: null, stale: true, signedOut: true, error: "Signed out: no login for this account on this machine." },
  ], usageSections: [] };
  const m = usageMap(st);
  assert.equal(m.spare.stale, false); assert.equal(m.spare.source, "api"); assert.equal(m.work.stale, true); assert.equal(m.work.staleReason, "Access token expired."); assert.equal(m.personal, undefined, "no 5h number, no meter");
  const strip = Object.fromEntries(accountStrip(st).map((a) => [a.id, a]));
  assert.equal(strip.personal.known, false); assert.equal(strip.personal.row.signedOut, true); assert.match(strip.personal.error, /Signed out/); assert.equal(strip.spare.row.at, 111);
  const rows = accountRows({ accountStatus: [{ name: "spare", loggedIn: true }] }, st);
  assert.deepEqual(rows.map((r) => r.id), ["spare", "work", "personal"], "a signed-out account with no numbers still gets a card, so Re-auth can be offered");
  assert.equal(rows[2].usage.row.signedOut, true);
});
