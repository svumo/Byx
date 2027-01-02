// The machine group heads' layout in a REAL headless Chrome (skipped when no Chrome or Edge is installed): the sidebar module and its CSS straight from web/src,
// served by a small static server here, with Byx Desktop's state for This computer and one Linked Server. One layout for every head: the counts share a right
// edge, the tags share both edges and end where the section heads' actions end, nothing overflows; a narrow sidebar hides the tags first. Neutral names only.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), os = require("os"), http = require("http");
require("./helpers/chrome-dir");      // never the real ~/.byx/chrome-profiles (test-chrome-dir.test.js); this file starts its own Chrome on a temp profile
const { removeProfile } = require("./helpers/remove-profile");
const { findBrowser } = require("../v2/livebrowser");
const { connect } = require("../v2/cdp");

const ROOT = path.join(__dirname, "..");
const CHROME = findBrowser();
const SKIP = !CHROME ? "no Chrome or Edge here" : false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const CSS = ["tokens", "components", "shell", "sidebar", "chat", "composer", "details", "split", "newchat", "fleet", "library", "memory", "settings", "states", "web"];
const PAGE = `<!doctype html><html data-theme="dark"><head><meta charset="utf-8">${CSS.map((n) => '<link rel="stylesheet" href="/web/src/' + n + '.css">').join("")}
<style>body{margin:0} #wrap{height:1400px;display:flex} #wrap>.sidebar{width:var(--w);flex:none}</style></head><body><div id="wrap"></div>
<script type="module">
const q = new URLSearchParams(location.search);
// ?serverNav=1: a Linked Server's own pages in the destinations list, one with an amber badge and one with a plain one
const serverNav = (name) => q.get("serverNav") ? [["tasks", "Tasks", { text: "2 need you", kind: "need" }], ["usage", "Usage", { text: "5h 41%", kind: "" }]].map(([page, label, badge]) =>
  ({ href: "#/srv/s1/" + page, label, sub: name, title: label + " on " + name, badge, badgeHref: "#/srv/s1/" + page + "?to=x", machine: "s1", page })) : [];
document.getElementById("wrap").style.setProperty("--w", q.get("w") + "px");
const S = await import("/web/src/ui/sidebar.js");
const NOW = Date.now(), MIN = 60000, SRV = q.get("srv");
const local = (i) => ({ id: "t" + i, name: "Local chat " + i, cwd: "/w/demo-app", alive: true, cstatus: "idle", lastAt: NOW - i * MIN, started: NOW - i * MIN });
const remote = (i) => ({ id: "s1~t" + i, name: "Remote chat " + i, cwd: "~remote/w", project: "site", alive: true, cstatus: "idle", lastAt: NOW - i * MIN - 30, started: NOW - i * MIN, loc: { id: "s1", name: SRV, status: "connected", reach: true } });
const st = { route: { dest: "sessions", id: "" }, sessions: [...Array.from({ length: 8 }, (_, i) => local(i + 1)), ...Array.from({ length: 316 }, (_, i) => remote(i + 1))], projects: [{ name: "demo-app", path: "/w/demo-app" }], servers: [], earlierChats: [],
  sidebar: { collapsed: [], order: [], machineOrder: [] }, account: "me", mode: "desktop", linked: true, switching: true, deviceName: q.get("pc"),
  machines: [{ id: "s1", name: SRV, status: "connected", chats: [], sshHosts: [], projects: [], sync: { on: false, images: true } }], gate: { features: [], mode: "desktop" }, serverNav: serverNav(SRV), mux: null, termMax: 0, conn: "open" };
const sb = S.createSidebar({ store: { get: () => st }, nav() {}, newChat() {}, refreshLists() {}, setLayout() {}, createProject() {} });
document.getElementById("wrap").append(sb.el); sb.draw(st); window.__ready = true;
</script></body></html>`;

let server, browser, cdp, origin, profile;
test.before(async () => {
  if (SKIP) return;
  server = http.createServer((req, res) => {
    const u = new URL(req.url, "http://x");
    if (u.pathname === "/h.html") { res.setHeader("Content-Type", "text/html"); return res.end(PAGE); }
    const f = path.join(ROOT, path.normalize(u.pathname));
    if (!f.startsWith(path.join(ROOT, "web", "src") + path.sep) || !fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
    res.setHeader("Content-Type", f.endsWith(".css") ? "text/css" : "text/javascript"); res.end(fs.readFileSync(f));
  });
  await new Promise((r) => server.listen(0, "127.0.0.1", r)); origin = "http://127.0.0.1:" + server.address().port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-sblayout-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { server && server.close(); } catch { /* gone */ } await removeProfile(profile, browser); });

/** Waits until ready is true on the page; a page that is not drawn in time is an error that says what was there, never measured. */
async function drawn(ev, ready) {
  for (const end = Date.now() + 30000; !(await ev(ready));) {
    if (Date.now() > end) throw new Error("the sidebar was not drawn in 30 s (" + ready + "). On the page: " + await ev("JSON.stringify({ url: location.href, ready: !!window.__ready, heads: document.querySelectorAll('.sb-mgroup').length, serverTiles: document.querySelectorAll('.sb-nav .nav-item--srv').length, text: (document.body ? document.body.innerText : '').slice(0, 300) })"));
    await sleep(100);
  }
}

/** The heads and section heads, measured at sidebar width w. */
async function measure(w, { srv = "studio", pc = "DESK-01" } = {}) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  try {
    await S("Runtime.enable"); await S("Emulation.setDeviceMetricsOverride", { width: 1200, height: 1400, deviceScaleFactor: 1, mobile: false });
    await S("Page.navigate", { url: origin + "/h.html?" + new URLSearchParams({ w: String(w), srv, pc }) });
    const ev = async (expression) => { const r = await S("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
    await drawn(ev, "!!window.__ready && document.querySelectorAll('.sb-mgroup').length >= 2");
    return await ev(`(() => { const R = (e) => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right) }; }, shown = (e) => !!e && getComputedStyle(e).display !== "none" && e.getBoundingClientRect().width > 0;
      return { heads: [...document.querySelectorAll(".sb-mgroup")].map((g) => { const b = g.querySelector(".sb-mgroup-h"), n = g.querySelector(".sb-mgroup-n"), t = g.querySelector(".sb-mgroup-tag"), nm = g.querySelector(".srv-hid-t");
          return { local: g.classList.contains("sb-mgroup--local"), btn: R(b), count: R(n), countWraps: n.getBoundingClientRect().height > 22, tag: shown(t) ? R(t) : null, nameEnd: R(nm).r, over: b.scrollWidth > b.clientWidth + 1, title: nm.title }; }),
        acts: [...document.querySelectorAll(".sb-sec")].map((s) => s.lastElementChild && !s.lastElementChild.classList.contains("sec-toggle") ? R(s.lastElementChild).r : null).filter((x) => x != null) }; })()`);
  } finally { await cdp.send("Target.closeTarget", { targetId }); }
}

test("machine group heads (Projects): counts share a right edge, tags line up with the section heads' actions, nothing overflows; a narrow sidebar hides the tags first", { skip: SKIP, timeout: 120000 }, async () => {
  for (const [w, o] of [[320, {}], [320, { srv: "a-very-long-server-name-on-the-tailnet", pc: "DESKTOP-WITH-A-VERY-LONG-NAME" }], [243, {}], [200, { srv: "a-very-long-server-name-on-the-tailnet" }]]) {
    const m = await measure(w, o), say = w + "px " + JSON.stringify(o) + ": ";
    assert.equal(m.heads.length, 2, say + "This computer and the Server, in Projects (Chats is one list)");
    assert.equal(new Set(m.heads.map((h) => h.count.r)).size, 1, say + "every count ends at the same x: " + JSON.stringify(m.heads.map((h) => h.count)));
    for (const h of m.heads) {
      assert.ok(!h.over && h.count.r <= h.btn.r && h.nameEnd <= h.count.l, say + "nothing overflows or overlaps: " + JSON.stringify(h));
      assert.ok(!h.countWraps, say + "the count stays on one line");
      if (!h.local) assert.ok(h.title.startsWith(o.srv || "studio"), say + "the full name is in the title");
    }
    if (w >= 320) {
      assert.ok(m.heads.every((h) => h.tag), say + "the tags show");
      assert.equal(new Set(m.heads.map((h) => h.tag.l + ":" + h.tag.r)).size, 1, say + "every tag has the same edges");
      assert.ok(m.acts.every((r) => r === m.heads[0].tag.r), say + "the tags end where the section heads' actions end: " + JSON.stringify(m.acts) + " vs " + m.heads[0].tag.r);
    } else {
      assert.ok(m.heads.every((h) => !h.tag), say + "too narrow: the tags go first (the name's title keeps their words)");
      assert.ok(m.acts.every((r) => r === m.heads[0].count.r), say + "the counts end where the section heads' actions end");
    }
  }
});

/** The destination tiles (the redesign's one row of icon tiles), measured at sidebar width w in a window view px wide. */
async function measureNav(w, { srv = "studio", view = 1200 } = {}) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  try {
    await S("Runtime.enable"); await S("Emulation.setDeviceMetricsOverride", { width: view, height: 1400, deviceScaleFactor: 1, mobile: false });
    await S("Page.navigate", { url: origin + "/h.html?" + new URLSearchParams({ w: String(w), srv, pc: "DESK-01", serverNav: "1" }) });
    const ev = async (expression) => { const r = await S("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
    await drawn(ev, "!!window.__ready && document.querySelectorAll('.sb-nav .nav-item--srv').length >= 2");
    await ev("document.fonts.ready.then(() => true)");
    return await ev(`(() => { const R = (e) => { const b = e.getBoundingClientRect(); return { l: b.left, r: b.right, t: b.top, b: b.bottom, w: b.width, h: b.height }; }, cut = (e) => e.scrollWidth > e.clientWidth + 1;
      return { sidebar: R(document.querySelector(".sidebar")),
        tiles: [...document.querySelectorAll(".sb-nav .nav-tile")].map((a) => { const n = a.querySelector(".nav-label"), b = a.querySelector(".nav-n");
          return { srv: a.classList.contains("nav-item--srv"), say: a.getAttribute("aria-label"), tile: R(a), label: R(n), labelCut: cut(n), badge: b ? R(b) : null, badgeText: b ? b.textContent : "" }; }) }; })()`);
  } finally { await cdp.send("Target.closeTarget", { targetId }); }
}

test("a Linked Server's pages are tiles like the rest: inside the sidebar, never over each other, the badge on its own tile, the Server's name in the label", { skip: SKIP, timeout: 120000 }, async () => {
  const long = "a-very-long-server-name-on-the-tailnet";
  for (const w of [200, 248, 264]) for (const srv of ["studio", long]) {
    const m = await measureNav(w, { srv }), say = w + "px " + srv + ": ";
    const mine = m.tiles.filter((t) => t.srv);
    assert.equal(mine.length, 2, say + "Tasks and Usage");
    for (const t of mine) assert.ok(t.say.includes(srv), say + "the Server's name is in the tile's label: " + t.say);
    assert.ok(mine.some((t) => t.badge && t.badgeText), say + "a Server page's badge shows its number");
    m.tiles.forEach((t, k) => {
      const at = say + JSON.stringify(t);
      assert.ok(t.tile.l >= m.sidebar.l - .5 && t.tile.r <= m.sidebar.r + .5, "the tile is inside the sidebar: " + at);
      if (t.badge) assert.ok(t.badge.l >= t.tile.l - .5 && t.badge.r <= t.tile.r + .5 && t.badge.t >= t.tile.t - .5, "the badge sits on its own tile: " + at);
      for (const o of m.tiles.slice(k + 1)) assert.ok(o.tile.l >= t.tile.r - .5 || o.tile.t >= t.tile.b - .5, "tiles never overlap: " + at + " / " + JSON.stringify(o));
      if (w >= 248) assert.ok(!t.labelCut, "the label shows whole at " + w + " px: " + at);
    });
  }
  const phone = await measureNav(320, { view: 800 });
  for (const t of phone.tiles) assert.ok(t.tile.h >= 44 && t.tile.w >= 44, "44 px tap targets below 900px: " + JSON.stringify(t));
});
