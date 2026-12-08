// The live browser against a REAL headless Chrome and a small local site (skipped when no Chrome or Edge is installed). One browser is started for the whole file.
// It uses its own fixed profile slot ("livetest"): a fresh profile folder per run would make Windows log a failed sign-in each time (see chrome-profile.js).
const test = require("node:test"), assert = require("node:assert");
const http = require("http");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");      // never the real ~/.byx/chrome-profiles
const { createLiveBrowser } = require("../v2/livebrowser");
const { findBrowser } = require("../v2/livebrowser");
const HAVE = !!findBrowser();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const listen = (srv) => new Promise((res) => srv.listen(0, "127.0.0.1", () => res(srv.address().port)));

let site, canary, sitePort, canaryPort, canaryHits = 0, lb, base, opts;
const PAGE = (port) => `<!doctype html><title>Test shop</title><body>
<h1>Welcome</h1><p id="msg">idle</p>
<a href="/second">Second page</a> <a href="/new" target="_blank">Opens elsewhere</a> <a href="http://127.0.0.1:${canaryPort}/x">Blocked port</a>
<button id="b" onclick="document.getElementById('msg').textContent='clicked'">Press me</button>
<form action="/done" method="get"><label>Your name <input name="name"></label><label>Secret <input name="pw" type="password"></label><button type="submit">Send it</button></form>
<button onclick="fetch('http://127.0.0.1:${canaryPort}/ping').then(()=>msg.textContent='reached',()=>msg.textContent='blocked')">Ping</button>
<div style="height:3000px">tall</div><p id="end">The very bottom</p></body>`;

test.before(async () => {
  if (!HAVE) return;
  canary = http.createServer((q, r) => { canaryHits++; r.setHeader("access-control-allow-origin", "*"); r.end("pong"); }); canaryPort = await listen(canary);
  site = http.createServer((q, r) => {
    r.setHeader("content-type", "text/html");
    if (q.url.startsWith("/second")) return r.end("<title>Second</title><h1>Second page</h1><a href='/'>Home</a>");
    if (q.url.startsWith("/done")) return r.end("<title>Done</title><h1>Got " + decodeURIComponent(q.url.split("?")[1] || "") + "</h1>");
    if (q.url.startsWith("/redir")) { r.statusCode = 302; r.setHeader("location", "http://127.0.0.1:" + canaryPort + "/via-redirect"); return r.end(); }      // SG-7: a redirect hop to a forbidden address
    if (q.url.startsWith("/new")) return r.end("<title>New tab</title><h1>New tab page</h1>");
    r.end(PAGE(sitePort));
  });
  sitePort = await listen(site); base = "http://127.0.0.1:" + sitePort;
  opts = { slots: ["livetest"], chromeDir: TEST_CHROME_DIR, allowLoopback: true, blockedPorts: [canaryPort], log: () => {}, idleMs: 600000, leaseWaitMs: 700 }; lb = createLiveBrowser(opts);
});
test.after(async () => { if (lb) lb.stop(); if (site) site.close(); if (canary) canary.close(); await sleep(500); });

const call = (tool, args) => lb.agentCall("t1", tool, args);

test("navigate, snapshot (numbered controls, page text), click, type, submit: an agent can use a small site", { skip: !HAVE, timeout: 90000 }, async () => {
  assert.equal((await call("navigate", { url: base + "/" })).title, "Test shop");
  const s = await call("snapshot", {});
  assert.equal(s.title, "Test shop"); assert.match(s.text, /Welcome/);
  const by = (name) => s.elements.find((e) => e.name === name);
  assert.ok(by("Second page") && by("Press me") && by("Send it"), JSON.stringify(s.elements.map((e) => e.name)));
  assert.equal(by("Your name").role, "textbox"); assert.equal(by("Secret").secret, true);
  assert.ok(s.elements.every((e, i) => e.ref === i + 1), "refs run 1..n");
  await call("click", { ref: by("Press me").ref });
  assert.match((await call("snapshot", {})).text, /clicked/);
  const s2 = await call("snapshot", {});
  await call("type", { ref: s2.elements.find((e) => e.name === "Your name").ref, text: "Ada Lovelace", submit: false });
  const s3 = await call("snapshot", {}); assert.equal(s3.elements.find((e) => e.name === "Your name").value, "Ada Lovelace");
  await call("click", { ref: s3.elements.find((e) => e.name === "Send it").ref });
  const done = await call("snapshot", {}); assert.equal(done.title, "Done"); assert.match(done.text, /Got name=Ada(%20|\+| )Lovelace/);
  await call("navigate", { url: base + "/" });
  const again = await call("snapshot", {}); await call("click", { ref: again.elements.find((e) => e.name === "Second page").ref });
  assert.equal((await call("snapshot", {})).title, "Second");
  await call("back", {}); assert.equal((await call("snapshot", {})).title, "Test shop");
});

test("the agent never types into a password field, with a ref or by focus", { skip: !HAVE, timeout: 60000 }, async () => {
  await call("navigate", { url: base + "/" });
  const s = await call("snapshot", {}), pw = s.elements.find((e) => e.name === "Secret");
  await assert.rejects(call("type", { ref: pw.ref, text: "hunter2" }), /password/);
  await call("click", { ref: pw.ref });                                         // focus it by clicking: clicking is fine
  await assert.rejects(call("type", { text: "hunter2" }), /password/);
  assert.equal((await call("snapshot", {})).elements.find((e) => e.name === "Secret").value, undefined, "nothing was typed, and a password value is never listed");
});

test("SG-7: a redirect from an allowed page to a forbidden address is stopped at the hop (the canary is never asked)", { skip: !HAVE, timeout: 60000 }, async () => {
  const before = canaryHits;
  await assert.rejects(call("navigate", { url: base + "/redir" }), /browser rules blocked|could not load/);
  await sleep(400); assert.equal(canaryHits, before, "the second hop was not followed");
});

test("addresses and requests that reach Byx are refused; pop-up links open in the same tab; file: and tailnet addresses are refused", { skip: !HAVE, timeout: 60000 }, async () => {
  await assert.rejects(call("navigate", { url: "http://127.0.0.1:" + canaryPort + "/" }), /belongs to byx/i);
  await assert.rejects(call("navigate", { url: "file:///C:/Windows/win.ini" }), /only http/);
  await assert.rejects(call("navigate", { url: "https://a.b.example.ts.net/" }), /tailnet/);
  await call("navigate", { url: base + "/" });
  const s = await call("snapshot", {});
  await call("click", { ref: s.elements.find((e) => e.name === "Blocked port").ref }); await sleep(600);
  assert.equal(canaryHits, 0, "the browser never asked the canary: the request was stopped");
  await call("navigate", { url: base + "/" });
  await call("click", { ref: (await call("snapshot", {})).elements.find((e) => e.name === "Ping").ref }); await sleep(800);
  assert.match((await call("snapshot", {})).text, /blocked/); assert.equal(canaryHits, 0, "a fetch from a page was stopped as well");
  await call("navigate", { url: base + "/" });
  await call("click", { ref: (await call("snapshot", {})).elements.find((e) => e.name === "Opens elsewhere").ref }); await sleep(1200);
  const after = await call("snapshot", {}); assert.equal(after.title, "New tab", "a target=_blank link was followed in the one tab");
  assert.equal(lb._S.get("t1").bcdp.open, true);
});

test("scroll, wait_for, press, screenshot", { skip: !HAVE, timeout: 60000 }, async () => {
  await call("navigate", { url: base + "/" });
  const r = await call("scroll", { direction: "bottom" }); assert.ok(r.scroll.y > 1000, JSON.stringify(r));
  assert.equal((await call("wait_for", { text: "The very bottom", ms: 2000 })).found, true);
  assert.equal((await call("wait_for", { text: "never on this page", ms: 600 })).found, false);
  await call("scroll", { direction: "top" }); await call("press", { key: "Tab" });
  await assert.rejects(call("press", { key: "F13" }), /unsupported key/);
  const shot = await call("screenshot", {}); assert.equal(shot.mime, "image/jpeg"); assert.ok(Buffer.from(shot.image, "base64").length > 2000);
  await assert.rejects(call("click", { ref: 4000 }), /no longer on the page/);
  await assert.rejects(call("click", {}), /ref|x and y/);
});

test("the person: frames and state reach a viewer; the canvas does nothing until they take over; taking over stops the agent; handing back lets it go on", { skip: !HAVE, timeout: 60000 }, async () => {
  await call("navigate", { url: base + "/" });
  const got = [], reply = (m) => { got.push(m); return true; };
  assert.equal(lb.handleWs({ type: "v2_web_sub", id: "t1" }, { reply, login: "me", ws: null }), true);
  for (let i = 0; i < 40 && !got.some((m) => m.type === "v2_web_frame"); i++) await sleep(150);
  const st = got.find((m) => m.type === "v2_web_state"), fr = got.find((m) => m.type === "v2_web_frame");
  assert.equal(st.open, true); assert.equal(st.paused, false); assert.equal(st.w, 1280);
  assert.ok(fr && fr.data.length > 1000 && fr.w === 1280, "a jpeg frame arrived");
  const rect = async () => (await lb._S.get("t1").cdp.send("Runtime.evaluate", { expression: "(() => { const r = document.getElementById('b').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; })()", returnByValue: true })).result.value;
  const text = async () => (await lb._S.get("t1").cdp.send("Runtime.evaluate", { expression: "document.getElementById('msg').textContent", returnByValue: true })).result.value;
  const clickIt = async () => { const p = await rect(); for (const type of ["down", "up"]) lb.handleWs({ type: "v2_web_input", id: "t1", ev: { t: "mouse", type, x: p.x, y: p.y, button: "left", clicks: 1 } }, { reply }); await sleep(400); };
  await clickIt(); assert.equal(await text(), "idle", "view only: a click on the canvas is ignored until Take over");
  lb.handleWs({ type: "v2_web_pause", id: "t1", paused: true }, { reply }); await sleep(200);
  assert.equal(got.filter((m) => m.type === "v2_web_state").pop().paused, true);
  await assert.rejects(call("snapshot", {}), /taken control/);
  await clickIt(); assert.equal(await text(), "clicked", "the person's click went through");
  lb.handleWs({ type: "v2_web_nav", id: "t1", url: "http://127.0.0.1:" + canaryPort + "/" }, { reply }); await sleep(300);
  assert.ok(got.some((m) => m.type === "v2_web_error" && /belongs to byx/i.test(m.error)), "the person is held to the same address rules");
  lb.handleWs({ type: "v2_web_pause", id: "t1", paused: false }, { reply }); await sleep(200);
  assert.equal((await call("snapshot", {})).title, "Test shop");
  assert.ok(got.some((m) => m.type === "v2_web_log" && m.entry.who === "agent"), "the agent's actions are logged to the viewer");
  lb.handleWs({ type: "v2_web_unsub", id: "t1" }, { reply });
});

test("the agent's door: POST only, the right key for that chat, nothing else; the answer is { ok, result } or { ok:false, error }", { skip: !HAVE, timeout: 60000 }, async () => {
  const { sendJson } = require("../server/http-kit");
  const door = http.createServer((q, r) => lb.handleAgent(q, r, new URL(q.url, "http://x"), { sendJson })); const port = await listen(door);
  const post = (path, { key, term, method = "POST", body = {} } = {}) => new Promise((res) => {
    const b = JSON.stringify(body), q = http.request({ host: "127.0.0.1", port, path, method, headers: { "content-type": "application/json", "content-length": Buffer.byteLength(b), ...(key ? { authorization: "Bearer " + key } : {}), ...(term ? { "x-byx-terminal": term } : {}) } }, (r) => { let t = ""; r.on("data", (c) => { t += c; }); r.on("end", () => res({ status: r.statusCode, json: JSON.parse(t) })); }); q.end(b);
  });
  try {
    const key = lb.keyFor("t1");
    assert.equal((await post("/api/browser-agent/snapshot", { term: "t1" })).status, 403, "no key");
    assert.equal((await post("/api/browser-agent/snapshot", { key: "x".repeat(64), term: "t1" })).status, 403, "wrong key");
    assert.equal((await post("/api/browser-agent/snapshot", { key, term: "t2" })).status, 403, "the key of one chat does not open another");
    assert.equal((await post("/api/browser-agent/snapshot", { key, term: "../etc" })).status, 403);
    assert.equal((await post("/api/browser-agent/snapshot", { key, term: "t1", method: "GET" })).status, 405);
    const ok = await post("/api/browser-agent/navigate", { key, term: "t1", body: { url: base + "/second" } });
    assert.equal(ok.status, 200); assert.equal(ok.json.ok, true); assert.equal(ok.json.result.title, "Second");
    const bad = await post("/api/browser-agent/navigate", { key, term: "t1", body: { url: "file:///etc/passwd" } });
    assert.equal(bad.json.ok, false); assert.match(bad.json.error, /only http/);
    assert.equal((await post("/api/browser-agent/rm-rf", { key, term: "t1" })).json.ok, false);
  } finally { door.close(); }
});

test("pickView: the page is laid out as wide as the picture is in real screen pixels, in steps of 40, never under 720 or over 1600, always 16:10", () => {
  const { pickView } = require("../v2/livebrowser");
  assert.deepEqual(pickView(470, 1), { w: 720, h: 450 }, "a small panel: the floor"); assert.deepEqual(pickView(1000, 1), { w: 1000, h: 625 }); assert.deepEqual(pickView(470, 2), { w: 960, h: 600 }, "a sharp screen: its real pixels");
  assert.deepEqual(pickView(1280, 1.5), { w: 1600, h: 1000 }, "capped"); assert.deepEqual(pickView(100, 9), { w: 720, h: 450 }); assert.deepEqual(pickView(NaN, undefined), { w: 1280, h: 800 }); assert.deepEqual(pickView(1000, 0.5), { w: 1000, h: 625 }, "never below one pixel per pixel");
  assert.equal(pickView(1010, 1).w, pickView(1019, 1).w, "a few pixels of dragging do not re-lay-out the page");
});

const jpegSize = (b64) => { const b = Buffer.from(b64, "base64"); for (let i = 2; i + 9 < b.length;) { if (b[i] !== 0xff) { i++; continue; } const m = b[i + 1]; if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { w: b.readUInt16BE(i + 7), h: b.readUInt16BE(i + 5) }; i += 2 + b.readUInt16BE(i + 2); } return null; };
test("the page follows the picture's width: a viewer asks for a size, the real page is laid out at it, frames come at that size, the agent's screenshot is the same size", { skip: !HAVE, timeout: 60000 }, async () => {
  await call("navigate", { url: base + "/" });
  const got = [], reply = (m) => { got.push(m); return true; };
  lb.handleWs({ type: "v2_web_sub", id: "t1" }, { reply, login: "me", ws: null });
  for (let i = 0; i < 40 && !got.some((m) => m.type === "v2_web_frame"); i++) await sleep(150);
  const inner = async () => (await lb._S.get("t1").cdp.send("Runtime.evaluate", { expression: "innerWidth + 'x' + innerHeight", returnByValue: true })).result.value;
  assert.equal(await inner(), "1280x800", "starts at the default size");
  got.length = 0; lb.handleWs({ type: "v2_web_view", id: "t1", width: 520, dpr: 2 }, { reply });
  for (let i = 0; i < 40 && !got.some((m) => m.type === "v2_web_frame" && m.w === 1040); i++) await sleep(150);
  const st = got.filter((m) => m.type === "v2_web_state").pop(), fr = got.filter((m) => m.type === "v2_web_frame").pop();
  assert.deepEqual([st.w, st.h], [1040, 650], "viewers are told the page size (their clicks are mapped with it)"); assert.equal(await inner(), "1040x650", "the real page was resized");
  const px = jpegSize(fr.data); assert.deepEqual(px, { w: 1040, h: 650 }, "frames are one pixel per CSS pixel of the page, so a page as wide as the picture's real pixels maps one to one");
  const shot = jpegSize((await call("screenshot", {})).image); assert.deepEqual(shot, { w: 1040, h: 650 }, "the agent's picture is the page's size");
  for (const bad of [{ width: "wide" }, { width: -5 }, {}]) lb.handleWs({ type: "v2_web_view", id: "t1", ...bad }, { reply });
  await sleep(300); assert.ok(/^\d+x\d+$/.test(await inner()), "junk sizes are taken as a size, never an error");
  lb.handleWs({ type: "v2_web_view", id: "t1", width: 1280, dpr: 1 }, { reply }); await sleep(600);
  assert.equal(await inner(), "1280x800"); lb.handleWs({ type: "v2_web_unsub", id: "t1" }, { reply });
});

test("mcpFor with no key file hands the key over through the environment; a chat with no free browser slot is told so; closing frees the slot for the next chat", { skip: !HAVE, timeout: 90000 }, async () => {
  const cfg = lb.mcpFor("t1", { url: "http://127.0.0.1:8601", script: "C:\\x\\browser-mcp.js", node: "node" });
  assert.deepEqual(Object.keys(cfg.config.mcpServers), ["byx-browser"]); assert.equal(JSON.stringify(cfg.config).includes(lb.keyFor("t1")), false, "the key is not written into the MCP file");
  assert.equal(cfg.env.BYX_BROWSER_KEY, lb.keyFor("t1")); assert.equal(cfg.env.BYX_BROWSER_TERM, "t1"); assert.notEqual(lb.keyFor("t1"), lb.keyFor("t2"));
  assert.match(cfg.config.mcpServers["byx-browser"].args[0], /^C:\/x\/browser-mcp\.js$/, "forward slashes");
  // only the one slot exists in this test, so a second chat has to be told, not left hanging
  await assert.rejects(lb.agentCall("t2", "navigate", { url: base + "/" }), /browsers are already open/);
  assert.equal((await call("close", {})).closed, true);
  assert.equal(lb._S.has("t1"), false);
  await assert.rejects(call("snapshot", {}), /no browser is open yet/);
  opts.leaseWaitMs = 20000;      // a closing browser frees its folder after its helper processes are gone: wait for that
  assert.equal((await lb.agentCall("t2", "navigate", { url: base + "/" })).title, "Test shop", "the slot is free again");
});
