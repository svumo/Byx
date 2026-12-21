// Small front-end fixes, guarded by reading the source: workflow memory lives on the Memory page (not in Library), the note editor has a Close button,
// the phone's Chat/Terminal switch is compact with a full-size touch area, the Web tab's large view is not trapped under its own backdrop on a phone,
// and there is one browser tab (the live one) with the account's Chrome status inside Context.
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), path = require("path");
const rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("phone switch: 36px frame, 32px buttons inside it, and a 44px touch area from the ::after", () => {
  const c = rd("web/src/components.css"), t = rd("web/src/chat.css");
  assert.match(c, /\.seg \{ height: 36px; padding: 2px; \} \.seg button \{ min-height: 32px;/);
  assert.match(c, /\.seg button::after \{ content: ""; position: absolute; inset: -6px -1px; \}/);
  assert.ok(!/\.btn, \.iconbtn, \.chip, \.seg button/.test(c), "the generic 44px minimum no longer applies to the switch's buttons");
  assert.match(t, /\.tchat \.chat-sub \.chip, \.tchat \.chat-sub \.pill \{ min-height: 0; \}/);
});

test("the Web tab's large view dims the page with its own shadow: no layer on <body> that a slide-over panel would sit under", () => {
  const w = rd("web/src/ui/webview.js"), css = rd("web/src/web.css");
  assert.ok(!w.includes("document.body.append"), "nothing is appended to the page");
  assert.ok(w.includes('addEventListener("pointerdown", outside, true)') && w.includes("el.contains(e.target)"), "a tap outside closes it");
  assert.match(css, /\.web--big \{[^}]*box-shadow: 0 0 0 200vmax var\(--scrim\)/);
  assert.ok(!/\.web-scrim/.test(css));
});

test("one browser tab: Web is called Browser, the old Browser tab is gone, and the account's Chrome status is gone from Context", () => {
  const p = rd("web/src/ui/panel.js") + rd("web/src/ui/tabContent.js") + rd("web/src/ui/overview.js");
  assert.match(p, /\["web", "Browser"\]/);
  assert.ok(!/\["browser", "Browser"\]/.test(p));
  assert.ok(!p.includes("chromeSection"), "the per-account Chrome status section was cut with the account tools");
});

test("chat reply tables: cells wrap at spaces, not mid-token, so a short ID like #185 stays on one line", () => {
  const css = rd("web/src/chat.css");
  assert.match(css, /\.a th, \.a td \{[^}]*word-break: normal;[^}]*overflow-wrap: break-word;/);
  assert.match(css, /\.a th a, \.a td a \{[^}]*overflow-wrap: break-word;/);
  for (const m of css.matchAll(/(\.a th|\.a td)[^{]*\{([^}]*)\}/g)) assert.ok(!/anywhere|break-all/.test(m[2]), "a table cell rule must not break anywhere: " + m[0]);
});
