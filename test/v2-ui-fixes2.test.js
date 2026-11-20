// Small front-end fixes, guarded by reading the source: workflow memory lives on the Memory page (not in Library), the note editor has a Close button,
// the phone's Chat/Terminal switch is compact with a full-size touch area, the Web tab's large view is not trapped under its own backdrop on a phone,
// and there is one browser tab (the live one) with the account's Chrome status inside Context.
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), path = require("path");
const rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");

test("Library no longer lists Memory; the Memory page embeds workflow memory behind a Notes / Workflow memory switch", () => {
  const lib = rd("web/src/ui/library.js"), mem = rd("web/src/ui/claudeMemory.js"), app = rd("web/src/app.js");
  assert.match(lib, /export const LIBRARY_TABS = \["skill", "workflow", "mcp", "prompt"\]/);
  assert.match(lib, /tabs = LIBRARY_TABS, embedded = false/);
  assert.ok(!/and memory, and where/.test(lib), "the Library's subtitle no longer mentions memory");
  assert.match(app, /library: createLibrary\(\{[^}]*setLayout/, "the Library page keeps the default tabs");
  assert.match(app, /memory: createClaudeMemory\(\{ workflow: createLibrary\(\{[^}]*tabs: \["memory"\], embedded: true/);
  assert.ok(mem.includes('"Workflow memory"') && mem.includes('"Notes"') && mem.includes("workflow.update(lastSt)"));
  assert.ok(mem.includes('pi.v2.memory.mode'), "the choice is remembered per browser");
});

test("the note editor has a Close button next to History and Delete, and it asks before dropping unsaved edits (it is the same back as the breadcrumb)", () => {
  const mem = rd("web/src/ui/claudeMemory.js");
  assert.match(mem, /const closeBtn = h\("button", \{[^}]*onClick: back \}, "Close"\)/);
  assert.ok(/h\("span", \{ class: "grow" \}\), closeBtn, \.\.\.\(note\.isNew/.test(mem), "Close sits with History and Delete");
  assert.match(mem, /const back = \(\) => guarded\(/);
});

test("phone switch: 36px frame, 32px buttons inside it, and a 44px touch area from the ::after", () => {
  const c = rd("web/src/components.css"), t = rd("web/src/term.css");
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

test("one browser tab: Web is called Browser, the old Browser tab is gone, and the account's Chrome status is a Context section", () => {
  const p = rd("web/src/ui/panel.js");
  assert.match(p, /\["web", "Browser"\]/);
  assert.ok(!/\["browser", "Browser"\]/.test(p));
  assert.ok(p.includes("function chromeSection(session, td)") && p.includes("body.append(chromeSection(session, td));"));
});
