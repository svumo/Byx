// The Web tab's pure parts (web/src/lib/webView.js) and the wiring of the tab (panel, app, styles, gate, MCP): no browser needed.
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
let W;
test.before(async () => { W = await import("../web/src/lib/webView.js"); });

test("reduceWeb: state, starting, closing, log and errors; messages that mean nothing change nothing", () => {
  const b = W.blank();
  assert.equal(W.reduceWeb(b, null), b); assert.equal(W.reduceWeb(b, { type: "v2_term_state" }), b);
  const starting = W.reduceWeb(b, { type: "v2_web_state", id: "t1", open: true, starting: true });
  assert.deepEqual([starting.open, starting.starting], [true, true]);
  const open = W.reduceWeb(starting, { type: "v2_web_state", id: "t1", open: true, url: "https://a.com/", title: "A", loading: false, paused: false, busy: true, log: [{ t: 1, who: "agent", text: "Open a.com" }] });
  assert.deepEqual([open.open, open.starting, open.busy, open.url, open.log.length], [true, false, true, "https://a.com/", 1]);
  const slim = W.reduceWeb(open, { type: "v2_web_state", id: "t1", open: true, url: "https://a.com/b", title: "B", busy: false });
  assert.equal(slim.log.length, 1, "a state without a log keeps the log it has");
  let l = slim; for (let i = 0; i < 60; i++) l = W.reduceWeb(l, { type: "v2_web_log", id: "t1", entry: { t: i, who: "you", text: "x" + i } });
  assert.equal(l.log.length, 40); assert.equal(l.log[39].text, "x59");
  assert.equal(W.reduceWeb(l, { type: "v2_web_error", id: "t1", error: "nope" }).error, "nope");
  const closed = W.reduceWeb(l, { type: "v2_web_state", id: "t1", open: false, reason: "Closed after being idle." });
  assert.deepEqual([closed.open, closed.log.length, closed.reason], [false, 0, "Closed after being idle."]);
  assert.equal(W.reduceWeb(b, { type: "v2_web_state", id: "t1", open: false, error: "no Chrome" }).error, "no Chrome");
});

test("statusOf says who is driving", () => {
  const s = (o) => W.statusOf({ ...W.blank(), ...o });
  assert.equal(s({}).kind, "closed"); assert.match(s({ error: "no Chrome is installed" }).text, /no Chrome/);
  assert.equal(s({ open: true, starting: true }).kind, "busy");
  assert.equal(s({ open: true, paused: true }).kind, "you"); assert.match(s({ open: true, paused: true }).text, /You are driving/);
  assert.equal(s({ open: true, busy: true }).kind, "agent"); assert.equal(s({ open: true, paused: true, busy: true }).kind, "you", "the person's hold wins");
  assert.equal(s({ open: true, loading: true }).kind, "busy"); assert.equal(s({ open: true }).kind, "idle");
});

test("mapPoint: the picture's own box to the 1280x800 page, clamped; keyMsg and the mouse messages are what the server expects", () => {
  const rect = { left: 100, top: 50, width: 640, height: 400 };
  assert.deepEqual(W.mapPoint(rect, 100, 50), { x: 0, y: 0 }); assert.deepEqual(W.mapPoint(rect, 740, 450), { x: 1280, y: 800 }); assert.deepEqual(W.mapPoint(rect, 420, 250), { x: 640, y: 400 });
  assert.deepEqual(W.mapPoint(rect, -500, 9999), { x: 0, y: 800 }); assert.deepEqual(W.mapPoint({ left: 0, top: 0, width: 0, height: 0 }, 5, 5), { x: 0, y: 0 }); assert.deepEqual(W.mapPoint(null, 5, 5), { x: 0, y: 0 });
  const plain = W.keyMsg({ key: "a", code: "KeyA", keyCode: 65 }, true); assert.deepEqual([plain.t, plain.down, plain.key, plain.text, plain.vk], ["key", true, "a", "a", 65]);
  assert.equal(W.keyMsg({ key: "a", code: "KeyA", keyCode: 65, ctrlKey: true }, true).text, "", "Ctrl+A is a shortcut, not the letter a");
  assert.equal(W.keyMsg({ key: "Enter", code: "Enter", keyCode: 13 }, true).text, ""); assert.equal(W.keyMsg({ key: "A", shiftKey: true }, false).text, "A"); assert.equal(W.keyMsg({ key: "A", shiftKey: true }, false).mods.Shift, true);
  assert.deepEqual(W.mouseMsg("down", { x: 3, y: 4 }, 2, 2), { t: "mouse", type: "down", x: 3, y: 4, button: "right", clicks: 2 }); assert.equal(W.mouseMsg("move", { x: 1, y: 1 }, 9).button, "left");
  assert.deepEqual(W.wheelMsg({ x: 1, y: 2 }, 0, 99999), { t: "mouse", type: "wheel", x: 1, y: 2, dx: 0, dy: 3000 });
  assert.equal(W.hostOf("https://a.com:8080/x"), "a.com:8080"); assert.equal(W.hostOf("about:blank"), ""); assert.equal(W.hostOf("nonsense"), "");
});

test("the page's size follows the picture: the server's w and h are kept, clicks are mapped with them, and the picture's width is sent (debounced, only when it moved)", () => {
  const b = W.blank(); assert.deepEqual([b.w, b.h], [1280, 800]);
  const st = W.reduceWeb(b, { type: "v2_web_state", id: "t1", open: true, w: 720, h: 450, url: "https://a.com/" }); assert.deepEqual([st.w, st.h], [720, 450]);
  assert.deepEqual(W.reduceWeb(st, { type: "v2_web_state", id: "t1", open: true, url: "https://a.com/b" }).w, 720, "a state with no size keeps the one it has");
  assert.deepEqual(W.mapPoint({ left: 0, top: 0, width: 360, height: 225 }, 180, 112.5, { w: st.w, h: st.h }), { x: 360, y: 225 }, "half way across a 720 wide page");
  const v = read("web/src/ui/webview.js");
  assert.ok(v.includes("mapPoint(img.getBoundingClientRect(), e.clientX, e.clientY, { w: st.w, h: st.h })"), "clicks use the size the server says the page has");
  assert.ok(v.includes("new ResizeObserver(sendView).observe(stage)")); assert.ok(v.includes("type: \"v2_web_view\", id, width: w, dpr: window.devicePixelRatio")); assert.ok(v.includes("clearTimeout(viewTimer);") && v.includes("viewTimer = setTimeout(") && v.includes("}, 300);"), "debounced");
});

test("the tab is wired in: Web tab in the panel with its own persistent element, the socket and bus handed over, the stylesheet imported, no innerHTML", () => {
  const p = read("web/src/ui/panel.js") + read("web/src/ui/tabContent.js"), a = read("web/src/app.js"), v = read("web/src/ui/webview.js");
  assert.match(p, /\["web", "Browser"\]/); assert.match(p, /createWebView\(\{ \.\.\.webIO/); assert.match(p, /keepWeb/, "redraws keep the address field and focus"); assert.match(p, /web\.hide\(\)/, "the picture stream stops when another tab shows");
  assert.match(a, /web: \{ send: \(m\) => ws\.send\(m\), on: \(t, fn\) => bus\.on\(t, fn\) \}/);
  assert.match(read("web/src/main.js"), /import "\.\/web\.css"/);
  assert.doesNotMatch(v, /innerHTML|insertAdjacentHTML/, "the page is a picture; nothing is built from markup");
  assert.match(v, /v2_web_input/); assert.match(v, /st\.paused/, "input only goes out while the person has taken over");
});

test("the address boxes survive redraws: the panel redraws the app about once a second, so the start form is built once and only its notes change", () => {
  const v = read("web/src/ui/webview.js"), body = v.slice(v.indexOf("function drawEmpty"), v.indexOf("// ---- the panel's calls"));
  assert.doesNotMatch(body, /clear\(empty\)|h\("input"/, "drawEmpty must not rebuild the form or its input");
  assert.match(v, /const start = h\("input"/); assert.match(v, /empty\.append\(/); assert.equal((v.match(/empty\.append\(/g) || []).length, 1, "the form goes into the empty state once, at creation");
});

test("the picture scales with the panel in both directions and the tab never scrolls: it fills the panel, the picture takes what the controls leave", () => {
  const css = read("web/src/web.css"), v = read("web/src/ui/webview.js");
  assert.match(css, /\.panel-body:has\(> \.web\) \{[^}]*overflow: hidden/, "no scroller of its own in the panel");
  assert.match(css, /\.web-fit \{[^}]*flex: 1 1 0[^}]*min-height: 0[^}]*container-type: size/, "the room left under the controls");
  assert.match(css, /\.web-stage \{[^}]*width: min\(100cqw, calc\(100cqh \* 1\.6\)\)[^}]*aspect-ratio: 16 \/ 10/, "as large as fits, at the page's own 16:10 shape");
  assert.match(v, /h\("div", \{ class: "web" \}, empty, bar, status, actions, fit, hintEl, logEl\)/, "the controls above the picture, so they do not sit at the far end of a tall panel");
});

test("the server side is wired in: the agent's door on the gate (loopback, POST), the MCP file added to terminals, the browser handed to V2, its key never written to a file", () => {
  const g = read("server/gate.js"), s = read("server/server.js"), t = read("server/terminals.js"), i = read("v2/index.js");
  assert.match(g, /\/api\/browser-agent\//); assert.match(g, /!isLoopback\(req\)/); assert.match(s, /gate\.route === "browser-agent"/);
  assert.match(t, /const liveBrowser = !ext && !!o\.browserMcp;/, "added to every Claude terminal when the server offers it (Copilot and Codex terminals do not get it)");
  assert.match(t, /BROWSER_READ_ONLY = \["snapshot", "screenshot", "scroll", "wait_for"\]/, "only its read-only tools are pre-approved"); assert.match(t, /"--mcp-config", f\);/, "added next to the person's own MCP servers, not instead of them (no strict flag on this one)");
  assert.match(s, /liveBrowser: LIVEBROWSER/); assert.match(i, /liveBrowser\.handleWs/); assert.match(i, /liveBrowser\.stop\(\)/);
  assert.match(s, /const BLOCKED_PORTS = \[PORT\];/); assert.match(s, /blockedPorts: BLOCKED_PORTS/, "byx's own port is off limits to the browser (the real one is added once listening)");
});

test("details redesign: no page open is one card (address box + Open) and a one-line sign-in note; an open page has Take over / Hand back with who drives, and an X to close", () => {
  const src = read("web/src/ui/webview.js"), css = read("web/src/web.css");
  assert.match(src, /class: "web-card"/); assert.match(src, /"No browser open"/); assert.match(src, /"submit", class: "btn btn--primary" }, "Open"\)/);
  assert.match(src, /class: "web-signin"/); assert.match(src, /Agents never type passwords\./);
  assert.ok(!/Recent in this chat/.test(src), "Byx keeps no list of pages a chat opened: no Recent section");
  assert.match(src, /st\.paused \? "Hand back" : "Take over"/);
  assert.match(src, /explain\.textContent = explainOf\(st\)/);
  assert.match(src, /class: "iconbtn web-x", "aria-label": "Close the browser"/); assert.match(src, /type: "v2_web_close", id/);
  for (const c of [".web-card", ".web-signin"]) assert.ok(css.includes(c), c + " is styled");
});

test("explainOf: says the agent is driving only while it is", async () => {
  const { explainOf } = await import("../web/src/lib/webView.js");
  assert.match(explainOf({ open: true, paused: true }), /^You are driving\. The agent waits until you hand back\.$/);
  assert.match(explainOf({ open: true, busy: true }), /^The agent is driving\. Take over to sign in or click yourself\.$/);
  assert.doesNotMatch(explainOf({ open: true }), /driving/, "nothing drives: it does not say the agent is driving");
});

test("tap targets: the Overview's attachment X, the Browser's X and arrows and the Files Refresh are 44 px under 900 px", () => {
  const css = read("web/src/details.css") + "\n" + read("web/src/web.css");
  const narrow = [...css.matchAll(/@media \(max-width: 899px\) \{([^\n]*)\}/g)].map((m) => m[1]).join(" ");
  const size = (sel, prop) => { const m = new RegExp("(?:^|[ ,}])" + sel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[^{]*\\{([^}]*)\\}").exec(narrow); const v = m && new RegExp(prop + ":\\s*(\\d+)px").exec(m[1]); return v ? +v[1] : 0; };
  for (const [sel, props] of [[".ov-att-x", ["width", "height"]], [".web-x", ["width", "height"]], [".web-nav", ["width", "height"]], [".ffind-r", ["height"]]]) for (const p of props) assert.ok(size(sel, p) >= 44, sel + " " + p + " is " + size(sel, p));
  assert.match(css, /\.web-x \{[^}]*margin-left: 12px/, "the Browser's X keeps away from the address field");
});
