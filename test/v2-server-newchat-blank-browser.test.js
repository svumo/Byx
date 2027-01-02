// New chat on a Linked Server in a REAL headless Chrome or Edge, with real mouse and key events (skipped when no Chrome or Edge is installed, or the console
// is not built). It serves the built public/v2 with the fake local server (test/fixtures/v2-term/fake-server.js) and stands in for the Linked Servers with a small
// HTTPS + WSS server of its own (a throwaway certificate, *.example.ts.net mapped to 127.0.0.1 by a Chrome flag), so nothing live is touched. Byx Desktop's shell
// (the Tauri invoke the console links Servers through) is a stub the page gets before it loads. test/v2-redesign-newchat.test.js drives the same chips in the mini DOM;
// this is what the screen really does: the picks reach the right Server, and no state of the chip row grows wider than a phone.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), os = require("os"), net = require("net"), https = require("https");
const { WebSocketServer } = require("ws");
const { findBrowser } = require("../v2/livebrowser");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");      // the fake server's live browser never touches the real ~/.byx/chrome-profiles (its own subfolder)
const { selfSigned } = require("./helpers/selfsigned");
const { removeProfile } = require("./helpers/remove-profile");
const { connect } = require("../v2/cdp");
const { PROTOCOL_LEVEL } = require("../src/protocol.ts");

const ROOT = path.join(__dirname, "..");
const CHROME = findBrowser(), BUILT = fs.existsSync(path.join(ROOT, "public", "v2", "index.html"));
const SKIP = !CHROME ? "no Chrome or Edge here" : !BUILT ? "the console is not built (npm run web:build)" : false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

const ACCOUNTS = [{ name: "work" }, { name: "home" }], MODES = ["plan", "acceptEdits", "default"];
const LONG = "-long-server-name-that-would-not-fit-on-a-phone";      // one name per phone state, each longer than the 390 px row
// One stand-in per host label: it answers /api/hello, the ws ticket, the few reads the console makes after linking, and on /ws: hello -> csrf, v2_term_list, v2_term_create.
function host(name, o = {}) {
  const H = { name, accounts: o.accounts, modes: o.modes, hold: !!o.hold, down: false, held: [], creates: [], socks: new Set(), terms: [],
    list: () => ({ type: "v2_term_list", terminals: H.terms, ...(H.accounts ? { accounts: H.accounts } : {}), ...(H.modes ? { modes: H.modes } : {}) }),
    release() { H.hold = false; for (const f of H.held.splice(0)) f(); },
    drop() { for (const c of [...H.socks]) c.close(1001); } };
  return H;
}
let hosts, fake, browser, cdp, origin, profile, standIn, sport;
test.before(async () => {
  if (SKIP) return;
  hosts = {
    alpha: host("Alpha" + LONG, { accounts: ACCOUNTS, modes: MODES }),      // lists accounts: the chips
    bravo: host("Bravo" + LONG, { accounts: ACCOUNTS, modes: MODES, hold: true }),      // holds its list: Waiting
    charlie: host("Charlie" + LONG),      // an older Server: no accounts, no modes
    delta: host("Delta" + LONG, { accounts: ACCOUNTS, modes: MODES }),      // its socket drops and does not come back: not connected
    studio: host("Studio", { accounts: ACCOUNTS, modes: MODES }),      // a short name, for the picks at desktop width
  };
  const { key, cert } = selfSigned("byx-newchat-test");
  standIn = https.createServer({ key, cert }, (req, res) => {
    const label = String(req.headers.host || "").split(".")[0], H = hosts[label], p = new URL(req.url, "https://x").pathname;
    const cors = { "access-control-allow-origin": req.headers.origin || "*", "access-control-allow-headers": "authorization, content-type, x-byx, cache-control", "access-control-allow-methods": "GET, POST, OPTIONS", "access-control-allow-private-network": "true", vary: "origin" };
    if (req.method === "OPTIONS") { res.writeHead(204, cors); return res.end(); }
    const json = (code, o) => { res.writeHead(code, { ...cors, "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(o)); };
    if (!H) return json(404, { error: "no such host" });
    if (p === "/api/hello") return json(200, { ok: true, level: PROTOCOL_LEVEL, minLevel: 1, version: "2.1.1", features: ["pairing"], name: H.name });
    if (p === "/api/devices/ws-ticket") return json(200, { ok: true, ticket: "ticket" + Math.random().toString(36).slice(2) + "abcdefgh" });
    if (p === "/api/v2/settings") return json(200, { ok: true, settings: { sidebar: { archived: [], projectColors: [] } } });
    if (p === "/api/servers") return json(200, { servers: [] });
    if (p === "/api/projects") return json(200, { projects: [] });
    if (p === "/api/stepup") return json(200, { ok: true, access: "full" });
    return json(404, { error: "not in the stand-in: " + p });
  });
  const wss = new WebSocketServer({ noServer: true });
  standIn.on("upgrade", (req, sock, head) => {
    const label = String(req.headers.host || "").split(".")[0], H = hosts[label];
    if (!H || H.down || new URL(req.url, "https://x").pathname !== "/ws") { sock.destroy(); return; }
    wss.handleUpgrade(req, sock, head, (c) => {
      H.socks.add(c); c.on("close", () => H.socks.delete(c));
      c.on("message", (raw) => {
        let m; try { m = JSON.parse(raw); } catch { return; }
        const out = (o) => c.readyState === 1 && c.send(JSON.stringify({ ...o, ...(m.rid !== undefined ? { rid: m.rid } : {}) }));
        if (m.type === "hello") return out({ type: "csrf", token: "csrf-" + label });
        if (m.type === "v2_term_list") { const go = () => out(H.list()); if (H.hold) H.held.push(go); else go(); return; }
        if (m.type === "v2_term_create") {
          H.creates.push(m);
          const t = { id: "t" + (900 + H.creates.length), name: m.name || "New chat", cwd: "/srv", project: m.project || "~", status: "running", account: m.account || "default", model: m.model || "", permissionMode: m.permissionMode, createdAt: Date.now(), lastActiveAt: Date.now(), live: true };
          H.terms.push(t); return out({ type: "v2_term_created", terminal: t });
        }
        if (m.type === "v2_term_open") { const t = H.terms.find((x) => x.id === m.id); if (t) return out({ type: "v2_term_snapshot", id: t.id, summary: t, items: [], truncatedBefore: 0, stats: null }); }
      });
    });
  });
  sport = await free(); await new Promise((r) => standIn.listen(sport, "127.0.0.1", r));
  const port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_NOW: "1795600000000", BYX_CHROME_DIR: path.join(TEST_CHROME_DIR, "newchat-blank") }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-newchat-blank-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1",
    "--host-resolver-rules=MAP *.example.ts.net 127.0.0.1", "--ignore-certificate-errors", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(async () => {
  try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ }
  try { standIn && standIn.closeAllConnections && standIn.closeAllConnections(); standIn && standIn.close(); } catch { /* gone */ }
  await removeProfile(profile, browser);
});

// The shell stub Byx Desktop would give the page: which Servers are linked, and a token for each (the stand-ins accept any).
const shellStub = () => {
  const links = Object.keys(hosts).map((l) => ({ origin: "https://" + l + ".example.ts.net:" + sport, name: l, state: "linked", since: 1795000000000, code: null }));
  return "window.__BYX_DESKTOP__ = { baseUrl: " + JSON.stringify(origin) + ", headers: { 'X-Byx-Launch': 'k'.repeat(40) } };" +
    "window.__TAURI_INTERNALS__ = { invoke(cmd) {" +
    "if (cmd === 'server_links') return Promise.resolve({ servers: " + JSON.stringify(links) + ", deviceName: 'device-a', os: 'linux' });" +
    "if (cmd === 'server_access_token') return Promise.resolve({ token: 'byxd1.standin-token', expiresAt: Date.now() + 9e5, reconfirmBy: Date.now() + 2e9 });" +
    "if (cmd === 'server_link_status') return Promise.resolve({ state: 'linked' });" +
    "return Promise.reject({ code: 'failed', error: 'not in the stub shell: ' + cmd }); }, transformCallback() { return 0; } };";
};

/** A fresh tab on route at width w, with Server switching on. -> { ev, click, clickOn, type, key, waitFor, chips, ctx, menuItems, reload, close } */
async function page(route, w, h = 900) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  for (const d of ["Page", "Runtime"]) await S(d + ".enable");
  await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile: false });
  await S("Page.addScriptToEvaluateOnNewDocument", { source: shellStub() });
  const load = async (fn) => { const fired = cdp.once("Page.loadEventFired", 30000).catch(() => null); await fn(); await fired; await sleep(1500); };
  await load(() => S("Page.navigate", { url: origin + "/v2/" + route }));
  const ev = async (expr) => { const r = await S("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(expr.slice(0, 80) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  await ev("localStorage.clear(); localStorage.setItem('byx.v2.serverSwitching', '1')"); await load(() => S("Page.reload"));
  const mouse = (type, x, y) => S("Input.dispatchMouseEvent", { type, x, y, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  const click = async (a) => { if (!a) throw new Error("nothing to click"); await S("Input.dispatchMouseEvent", { type: "mouseMoved", x: a.x, y: a.y }); await mouse("mousePressed", a.x, a.y); await mouse("mouseReleased", a.x, a.y); await sleep(300); };
  const waitFor = async (expr, ms = 10000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(expr); if (v) return v; await sleep(120); } return v; };
  // the centre of the first VISIBLE element matching sel whose text matches re (a RegExp source)
  const at = (sel, re = "") => ev("(() => { const e = [...document.querySelectorAll(" + JSON.stringify(sel) + ")].find((x) => new RegExp(" + JSON.stringify(re) + ").test(x.textContent.trim()) && x.getBoundingClientRect().width > 0); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); const r = e.getBoundingClientRect(); const x = Math.round(r.left + r.width / 2), y = Math.round(r.top + r.height / 2); const top = document.elementFromPoint(x, y); return { x, y, hit: !!top && (top === e || e.contains(top) || top.contains(e)) }; })()");
  const clickOn = async (sel, re = "") => { const a = await at(sel, re); if (!a) throw new Error("not on screen: " + sel + " /" + re + "/"); if (!a.hit) throw new Error("covered by something else: " + sel + " /" + re + "/"); await click(a); };
  const type = async (text) => { for (const ch of text) { await S("Input.dispatchKeyEvent", { type: "keyDown", text: ch, key: ch, unmodifiedText: ch }); await S("Input.dispatchKeyEvent", { type: "keyUp", key: ch }); } await sleep(150); };
  const key = async (k, code, vk) => { await S("Input.dispatchKeyEvent", { type: "keyDown", key: k, code, windowsVirtualKeyCode: vk }); await S("Input.dispatchKeyEvent", { type: "keyUp", key: k, code, windowsVirtualKeyCode: vk }); await sleep(200); };
  const chips = () => ev("[...document.querySelectorAll('.composer .chip')].map((c) => ({ t: c.textContent.trim(), tag: c.tagName, title: c.getAttribute('title') || '' }))");
  const ctx = () => ev("[...document.querySelectorAll('.hero-ctx .tag')].map((c) => c.textContent.trim())");
  const menuItems = () => ev("(() => { const m = document.querySelector('.menu'); return m ? [...m.querySelectorAll('button')].map((b) => b.textContent.replace(/\\s+/g, ' ').trim()) : null; })()");
  return { ev, click, clickOn, at, waitFor, type, key, chips, ctx, menuItems, goto: (r) => ev("location.hash = " + JSON.stringify(r)).then(() => waitFor("location.hash === " + JSON.stringify(r))), reload: () => load(() => S("Page.reload")), close: () => cdp.send("Target.closeTarget", { targetId }) };
}
// How wide the chip row, the context row and the page are at this moment (a row that is wider than its box is cut off or pushes the page sideways). The chip row is
// measured as asked: scrollWidth against clientWidth. The context row by where its tags end (a button tag's tap area reaches 2 px past it without being seen).
const WIDTHS = "(() => { const m = (s) => { const e = document.querySelector(s); return e ? { sw: e.scrollWidth, cw: e.clientWidth } : null; }; return { chips: m('.composer .chips'), ctx: (() => { const e = document.querySelector('.hero-ctx'); if (!e) return null; const l = e.getBoundingClientRect().left; return { sw: Math.ceil(Math.max(...[...e.children].map((k) => k.getBoundingClientRect().right)) - l), cw: e.clientWidth }; })(), kids: [...document.querySelectorAll('.hero-ctx > *, .composer .chips > *')].map((e) => e.className + ' ' + Math.round(e.getBoundingClientRect().left) + '..' + Math.round(e.getBoundingClientRect().right)).join(' ; '), doc: { sw: document.documentElement.scrollWidth, cw: document.documentElement.clientWidth } }; })()";
const fits = (w, what) => { for (const k of ["chips", "ctx", "doc"]) assert.ok(w[k] && w[k].sw <= w[k].cw, what + ": " + k + " row is " + (w[k] && w[k].sw) + " px in a " + (w[k] && w[k].cw) + " px box (" + w.kids + ")"); };
const CHIP_TEXT = "[...document.querySelectorAll('.composer .chip')].map((c) => c.textContent.trim()).join('|')";
// Only the Server's own chip row has these: the Where tag names the Server and there is no Worktree tag (This computer's chips also say "work", so a chip alone proves nothing).
const onServer = (label) => "(() => { const t = [...document.querySelectorAll('.hero-ctx .tag')].map((x) => x.textContent.trim()); return t.some((x) => x.startsWith(" + JSON.stringify(label) + ")) && !t.some((x) => /^Worktree/.test(x)); })()";
const READY = (label) => "(" + onServer(label) + ") && /work/.test(" + CHIP_TEXT + ")";      // the Server's list has come: its account chip is drawn next to its name
const hasOption = (name) => "(() => { const m = document.querySelector('.menu'); return !!m && [...m.querySelectorAll('button')].some((x) => x.textContent.trim().startsWith(" + JSON.stringify(name) + ") && !x.disabled); })()";
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
// Where -> a Server: a Server still connecting is a note in the menu, not a button, so the menu is opened again until its option can be clicked (the menu is drawn once)
async function chooseServer(p, name) {
  const end = Date.now() + 20000;
  for (;;) {
    await p.clickOn(".hero-ctx .tag", "");
    if (await p.waitFor(hasOption(name), 400)) { await p.clickOn(".menu button", "^" + name); return; }
    await p.key("Escape", "Escape", 27);
    if (Date.now() > end) throw new Error(name + " never became an enabled option in the Where menu");
  }
}
const DOTS = "(() => { const m = document.querySelector('.menu'); return m ? [...m.querySelectorAll('.dot')].map((d) => getComputedStyle(d).backgroundColor) : null; })()";

test("New chat on a Linked Server: its account, model and mode picked with the mouse go to that Server and are remembered; its accounts get a neutral dot; This computer is unchanged", { skip: SKIP, timeout: 120000 }, async () => {
  const { modelsFor } = await import(require("url").pathToFileURL(path.join(ROOT, "web", "src", "lib", "newChatModels.js")).href);
  const claude = modelsFor("claude"), want = claude[claude.length - 1];      // the model picked below: the last one the Server's Claude lists
  const p = await page("#/new", 1280);
  try {
    await p.waitFor("document.querySelectorAll('.composer .chip').length >= 1");
    const local = await p.chips();
    await p.clickOn(".composer .chip", "^default|^work|^spare"); assert.ok(await p.menuItems(), "This computer's account menu opens");
    const localDots = await p.ev(DOTS), localMenu = await p.menuItems(); await p.key("Escape", "Escape", 27);
    const localWork = localDots[localMenu.findIndex((s) => s.startsWith("work"))];
    assert.ok(localWork, "This computer has its own account called work, with a colour: " + localMenu);
    // Where -> Studio (the option is a button once the Server is connected; the menu is opened again until it is)
    await chooseServer(p, "Studio");
    assert.ok(await p.waitFor(READY("Studio"), 15000), "Studio's own accounts show next to its name: " + (await p.ev(CHIP_TEXT)));
    await p.clickOn(".composer .chip", "^work"); assert.deepEqual(await p.menuItems(), ["work", "home"], "exactly the Server's two accounts");
    const dots = await p.ev(DOTS); assert.equal(dots.length, 2); assert.ok(dots.every((d) => d === dots[0]), "one neutral dot for every Server account: " + dots); assert.notEqual(dots[0], localWork, "not this computer's colour for a same-named account");
    await p.clickOn(".menu button", "^home");
    assert.ok(await p.waitFor("/home/.test(" + CHIP_TEXT + ")"), "the account chip shows the pick: " + (await p.ev(CHIP_TEXT)));
    await p.clickOn(".composer .chip", "Sonnet|Opus|Haiku|Fable|Default"); const models = (await p.menuItems()).filter((s) => !/^Refresh/.test(s));      // the picker's last row
    assert.ok(models.length === claude.length && models.every((s, i) => s.startsWith(claude[i][1])), "the Server's model choices are the Claude list: " + models);
    await p.clickOn(".menu button", "^" + esc(want[1]));
    assert.ok(await p.waitFor(CHIP_TEXT + ".includes(" + JSON.stringify(want[1]) + ")"), "the model chip shows the pick: " + (await p.ev(CHIP_TEXT)));
    await p.clickOn(".hero-ctx .tag", "^Permissions"); const modes = await p.menuItems(); assert.ok(modes.some((s) => /^Edits/.test(s)) && !modes.some((s) => /^Plan/.test(s)), "only the Server's modes, no plan: " + modes);
    await p.clickOn(".menu button", "^Edits");
    assert.ok(await p.waitFor("(" + "[...document.querySelectorAll('.hero-ctx .tag')].some((x) => /^Permissions: Edits/.test(x.textContent.trim()))" + ")"), "the mode tag shows the pick: " + (await p.ctx()).join("|"));
    // type a message and press Start
    await p.clickOn(".composer textarea"); await p.type("hello studio"); await p.clickOn(".composer .send");
    assert.ok(await p.waitFor("location.hash.startsWith('#/sessions/')", 8000), "the chat opened");
    assert.equal(hosts.studio.creates.length, 1, "one create, on Studio");
    const c = hosts.studio.creates[0];
    assert.deepEqual([c.account, c.permissionMode, c.model], ["home", "acceptEdits", want[0]], "the account, mode and exact model the chips showed: " + JSON.stringify(c));
    for (const k of ["alpha", "bravo", "charlie", "delta"]) assert.equal(hosts[k].creates.length, 0, k + " got nothing");
    // coming back for Studio shows the same picks, and This computer is as it was
    await p.goto("#/new?fresh=again&on=studio");
    assert.ok(await p.waitFor("(" + onServer("Studio") + ") && /home/.test(" + CHIP_TEXT + ") && " + CHIP_TEXT + ".includes(" + JSON.stringify(want[1]) + ")"), "Studio's picks are remembered: " + (await p.ev(CHIP_TEXT)));
    assert.ok(await p.waitFor("[...document.querySelectorAll('.hero-ctx .tag')].some((x) => /^Permissions: Edits/.test(x.textContent.trim()))"), (await p.ctx()).join("|"));
    await p.goto("#/new?fresh=local");
    assert.ok(await p.waitFor("[...document.querySelectorAll('.hero-ctx .tag')].some((x) => /^Worktree/.test(x.textContent.trim()))"), "back on This computer: " + (await p.ctx()).join("|"));
    assert.deepEqual((await p.chips()).map((x) => x.t), local.map((x) => x.t), "This computer's chips are unchanged");
  } finally { await p.close(); }
});

test("New chat on a Linked Server at 390 px: chips, Waiting, a Server with no account list and a dropped socket all fit the row, with a short label and the long words in the title", { skip: SKIP, timeout: 120000 }, async () => {
  const p = await page("#/new", 390, 844);
  try {
    await p.waitFor("document.querySelectorAll('.composer .chip').length >= 1");
    // 1. chips (a Server that lists its accounts)
    await p.goto("#/new?fresh=a&on=alpha");
    assert.ok(await p.waitFor(READY("Alpha"), 12000), "the account chip shows: " + (await p.ev(CHIP_TEXT)));
    fits(await p.ev(WIDTHS), "chips");
    // 2. Waiting (its list is held back)
    await p.goto("#/new?fresh=b&on=bravo");
    const waiting = await p.waitFor("(() => { const c = [...document.querySelectorAll('.composer .chip')].find((x) => /^Waiting for Bravo/.test(x.textContent.trim())); return c ? { text: c.textContent.trim(), tag: c.tagName, title: c.getAttribute('title'), w: " + WIDTHS + " } : null; })()", 12000);
    assert.ok(waiting, "a Waiting chip shows: " + (await p.ev(CHIP_TEXT)));
    assert.equal(waiting.text, "Waiting for Bravo" + LONG + "…"); assert.equal(waiting.tag, "SPAN", "disabled"); assert.match(waiting.title, /has not sent its accounts yet/);
    fits(waiting.w, "waiting");
    await p.ev("window.__mark = 1"); hosts.bravo.release();
    assert.ok(await p.waitFor("(" + READY("Bravo") + ") && !/Waiting for/.test(" + CHIP_TEXT + ")", 12000), "the real chips replace Waiting on the same page: " + (await p.ev(CHIP_TEXT)));
    assert.equal(await p.ev("window.__mark"), 1, "without a reload"); fits(await p.ev(WIDTHS), "bravo after its list");
    // 3. a Server with no account list
    await p.goto("#/new?fresh=c&on=charlie");
    const bare = await p.waitFor("(() => { const c = [...document.querySelectorAll('.composer .chip')].find((x) => /default login and model/.test(x.textContent)); return c ? { text: c.textContent.trim(), tag: c.tagName, title: c.getAttribute('title'), w: " + WIDTHS + " } : null; })()", 12000);
    assert.ok(bare, "the no-accounts chip shows: " + (await p.ev(CHIP_TEXT)));
    assert.equal(bare.text, "Charlie" + LONG + ": default login and model", "a short label"); assert.equal(bare.tag, "SPAN", "disabled");
    assert.equal(bare.title.startsWith("Charlie" + LONG + " did not list its accounts: the chat uses its default login and model"), true, "the long sentence is the title: " + bare.title);
    fits(bare.w, "no accounts");
    // 4. a Server whose socket dropped
    await p.goto("#/new?fresh=d&on=delta");
    assert.ok(await p.waitFor(READY("Delta"), 12000), "delta connected first: " + (await p.ev(CHIP_TEXT)));
    hosts.delta.down = true; hosts.delta.drop();
    const gone = await p.waitFor("(() => { const c = [...document.querySelectorAll('.composer .chip')].find((x) => /is not connected/.test(x.textContent)); return c ? { text: c.textContent.trim(), tag: c.tagName, w: " + WIDTHS + " } : null; })()", 12000);
    assert.ok(gone, "a dropped socket says so: " + (await p.ev(CHIP_TEXT)));
    assert.equal(gone.text, "Delta" + LONG + " is not connected"); assert.equal(gone.tag, "SPAN", "disabled"); assert.ok(!/Waiting for/.test(await p.ev(CHIP_TEXT)));
    fits(gone.w, "not connected");
    hosts.delta.down = false;      // back up: the next try brings the real chips
    assert.ok(await p.waitFor("(" + READY("Delta") + ") && !/is not connected/.test(" + CHIP_TEXT + ")", 30000), "the real chips come back with its list: " + (await p.ev(CHIP_TEXT)));
  } finally { await p.close(); }
});
