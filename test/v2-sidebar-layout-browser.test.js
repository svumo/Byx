// The machine group heads' layout in a REAL headless Chrome (skipped when no Chrome or Edge is installed): the sidebar module and its CSS straight from web/src,
// served by a small static server here, with Byx Desktop's state for This computer and one Linked Server. One layout for every head: the counts share a right
// edge, the tags share both edges and end where the section heads' actions end, nothing overflows; a narrow sidebar hides the tags first. Neutral names only.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), os = require("os"), http = require("http");
require("./helpers/chrome-dir");      // never the real ~/.byx/chrome-profiles (test-chrome-dir.test.js); this file starts its own Chrome on a temp profile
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
document.getElementById("wrap").style.setProperty("--w", q.get("w") + "px");
const S = await import("/web/src/ui/sidebar.js");
const NOW = Date.now(), MIN = 60000, SRV = q.get("srv");
const local = (i) => ({ id: "t" + i, name: "Local chat " + i, cwd: "/w/demo-app", alive: true, cstatus: "idle", lastAt: NOW - i * MIN, started: NOW - i * MIN });
const remote = (i) => ({ id: "s1~t" + i, name: "Remote chat " + i, cwd: "~remote/w", project: "site", alive: true, cstatus: "idle", lastAt: NOW - i * MIN - 30, started: NOW - i * MIN, loc: { id: "s1", name: SRV, status: "connected", reach: true } });
const st = { route: { dest: "sessions", id: "" }, sessions: [...Array.from({ length: 8 }, (_, i) => local(i + 1)), ...Array.from({ length: 316 }, (_, i) => remote(i + 1))], projects: [{ name: "demo-app", path: "/w/demo-app" }], servers: [], earlierChats: [],
  sidebar: { collapsed: [], order: [], machineOrder: [] }, account: "me", mode: "desktop", linked: true, switching: true, deviceName: q.get("pc"),
  machines: [{ id: "s1", name: SRV, status: "connected", chats: [], sshHosts: [], projects: [], sync: { on: false, images: true } }], gate: { features: [], mode: "desktop" }, mux: null, termMax: 0, conn: "open" };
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
test.after(() => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { server && server.close(); } catch { /* gone */ } try { profile && fs.rmSync(profile, { recursive: true, force: true }); } catch { /* busy */ } });

/** The heads and section heads, measured at sidebar width w. */
async function measure(w, { srv = "studio", pc = "DESK-01" } = {}) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  try {
    await S("Runtime.enable"); await S("Emulation.setDeviceMetricsOverride", { width: 1200, height: 1400, deviceScaleFactor: 1, mobile: false });
    await S("Page.navigate", { url: origin + "/h.html?" + new URLSearchParams({ w: String(w), srv, pc }) });
    const ev = async (expression) => { const r = await S("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
    for (let i = 0; i < 100 && !(await ev("!!window.__ready && document.querySelectorAll('.sb-mgroup').length >= 4")); i++) await sleep(100);
    return await ev(`(() => { const R = (e) => { const b = e.getBoundingClientRect(); return { l: Math.round(b.left), r: Math.round(b.right) }; }, shown = (e) => !!e && getComputedStyle(e).display !== "none" && e.getBoundingClientRect().width > 0;
      return { heads: [...document.querySelectorAll(".sb-mgroup")].map((g) => { const b = g.querySelector(".sb-mgroup-h"), n = g.querySelector(".sb-mgroup-n"), t = g.querySelector(".sb-mgroup-tag"), nm = g.querySelector(".srv-hid-t");
          return { local: g.classList.contains("sb-mgroup--local"), btn: R(b), count: R(n), countWraps: n.getBoundingClientRect().height > 22, tag: shown(t) ? R(t) : null, nameEnd: R(nm).r, over: b.scrollWidth > b.clientWidth + 1, title: nm.title }; }),
        acts: [...document.querySelectorAll(".sb-sec")].map((s) => s.lastElementChild && !s.lastElementChild.classList.contains("sec-toggle") ? R(s.lastElementChild).r : null).filter((x) => x != null) }; })()`);
  } finally { await cdp.send("Target.closeTarget", { targetId }); }
}

test("machine group heads: counts share a right edge, tags line up with the section heads' actions, nothing overflows; a narrow sidebar hides the tags first", { skip: SKIP, timeout: 120000 }, async () => {
  for (const [w, o] of [[320, {}], [320, { srv: "a-very-long-server-name-on-the-tailnet", pc: "DESKTOP-WITH-A-VERY-LONG-NAME" }], [243, {}], [200, { srv: "a-very-long-server-name-on-the-tailnet" }]]) {
    const m = await measure(w, o), say = w + "px " + JSON.stringify(o) + ": ";
    assert.equal(m.heads.length, 4, say + "This computer and the Server, in Chats and in Projects");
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
