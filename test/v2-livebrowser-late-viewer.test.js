// A person can have a chat's Browser tab open BEFORE the agent opens the browser (they asked for it in the chat, then watch). That tab must then show the page by itself.
// Against a REAL headless Chrome (skipped when none is installed), in its own profile slot.
const test = require("node:test"), assert = require("node:assert");
const http = require("http");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");      // never the real ~/.byx/chrome-profiles
const { createLiveBrowser, findBrowser } = require("../v2/livebrowser");
const HAVE = !!findBrowser();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let site, base, lb;
test.before(async () => {
  if (!HAVE) return;
  site = http.createServer((q, r) => { r.setHeader("content-type", "text/html"); r.end("<!doctype html><title>Late viewer</title><h1>Hello</h1>"); });
  await new Promise((res) => site.listen(0, "127.0.0.1", res)); base = "http://127.0.0.1:" + site.address().port;
  lb = createLiveBrowser({ slots: ["livelate", "livelate2"], chromeDir: TEST_CHROME_DIR, allowLoopback: true, blockedPorts: [], log: () => {}, idleMs: 600000, leaseWaitMs: 8000 });
});
test.after(async () => { if (lb) lb.stop(); if (site) site.close(); await sleep(500); });

const waitFor = async (pred, tries = 60) => { for (let i = 0; i < tries && !pred(); i++) await sleep(150); return pred(); };

test("a viewer who subscribed before any browser existed is shown it when the agent opens one, and again after it was closed and reopened", { skip: !HAVE, timeout: 90000 }, async () => {
  const got = [], reply = (m) => { got.push(m); return true; };
  lb.handleWs({ type: "v2_web_sub", id: "t7" }, { reply, login: "me", ws: null });
  assert.ok(await waitFor(() => got.some((m) => m.type === "v2_web_state"), 20), "told there is no browser yet");
  assert.equal(got.find((m) => m.type === "v2_web_state").open, false);

  got.length = 0;
  await lb.agentCall("t7", "navigate", { url: base + "/" });                      // the agent opens it, nobody pressed anything in the panel
  assert.ok(await waitFor(() => got.some((m) => m.type === "v2_web_state" && m.open === true)), "the panel is told the browser is open");
  assert.ok(await waitFor(() => got.some((m) => m.type === "v2_web_frame")), "and gets its picture");

  got.length = 0;
  lb.handleWs({ type: "v2_web_close", id: "t7" }, { reply });                    // closed (by the person, or the idle timer): the panel says so
  assert.ok(await waitFor(() => got.some((m) => m.type === "v2_web_state" && m.open === false), 20));
  await sleep(3000);                                                                // the profile slot is released a moment after
  got.length = 0;
  await lb.agentCall("t7", "navigate", { url: base + "/" });                      // the agent opens it again
  assert.ok(await waitFor(() => got.some((m) => m.type === "v2_web_state" && m.open === true)), "a reopened browser is shown too");
});

test("a viewer who unsubscribed is not attached later", { skip: !HAVE, timeout: 90000 }, async () => {
  const got = [], reply = (m) => { got.push(m); return true; };
  lb.handleWs({ type: "v2_web_close", id: "t8" }, { reply: () => true });
  lb.handleWs({ type: "v2_web_sub", id: "t8" }, { reply, login: "me", ws: null });
  await sleep(200);
  lb.handleWs({ type: "v2_web_unsub", id: "t8" }, { reply });
  await sleep(100); got.length = 0;
  await lb.agentCall("t8", "navigate", { url: base + "/" });
  await sleep(800);
  assert.equal(got.some((m) => m.type === "v2_web_state" && m.open === true), false, "nothing is sent to someone who stopped watching");
});
