// R20 (spec 6.13, concept #signin): the server-rendered sign-in pages in the console's look.
// The unlock page markup per state (passkey, waiting for the passkey, wrong code, locked, no second factor yet), the token file kept in step with
// web/src/tokens.css, the theme script, and the private gate (no Workflows / Tasks / btw / Move / usage trace before sign-in).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), vm = require("vm");
const root = path.join(__dirname, "..");
const rd = (f) => fs.readFileSync(path.join(root, f), "utf8").replace(/\r\n/g, "\n"); // LF, so a Windows (CRLF) checkout matches the block starts below
const { renderUnlock } = require("../server/unlock-page");
const { renderTwofa, renderSetup } = require("../server/twofa-page");

// the colour tokens of one block: { "--bg0": "#0c0d10", ... } (only literal colours: hex and rgba)
const block = (css, start) => { const i = css.indexOf(start); assert.ok(i >= 0, "block " + start); return css.slice(i, css.indexOf("}", i)); };
const colours = (b) => Object.fromEntries([...b.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8}|rgba?\([^)]*\))/g)].map((m) => [m[1], m[2].toLowerCase()]));
const before = (html, a, b) => { const i = html.indexOf(a), j = html.indexOf(b); assert.ok(i >= 0 && j >= 0 && i < j, a + " comes before " + b); };

test("public/design/tokens.css has the console's palette (spec 5.1) in all three blocks", () => {
  const web = rd("web/src/tokens.css"), pub = rd("public/design/tokens.css");
  const pairs = [[":root {", ":root {"], [':root[data-theme="light"] {', ':root[data-theme="light"] {'], [':root:not([data-theme="dark"]):not([data-theme="light"]) {', ':root:not([data-theme="dark"]):not([data-theme="light"]) {']];
  for (const [w, p] of pairs) {
    const want = colours(block(web, w)), got = colours(block(pub, p));
    assert.ok(Object.keys(want).length > 30, "read the console palette " + w);
    assert.deepEqual(got, want, "public/design/tokens.css " + p + " matches web/src/tokens.css");
  }
  // dark first, light by data-theme (theme.js), the system fallback for no script
  assert.ok(pub.indexOf(":root {") < pub.indexOf(':root[data-theme="light"]'));
  const dark = colours(block(pub, ":root {")), light = colours(block(pub, ':root[data-theme="light"] {'));
  assert.equal(dark["--bg0"], "#0c0d10"); assert.equal(light["--bg0"], "#f4f3ef"); assert.equal(light["--acc"], "#1b8046"); assert.equal(light["--on-acc"], "#ffffff"); assert.equal(light["--err"], "#b83838");
});

test("the older names the Security and setup pages use map onto the palette, and the design-system copy has them resolved", () => {
  const pub = rd("public/design/tokens.css"), root0 = block(pub, ":root {");
  const alias = Object.fromEntries([...root0.matchAll(/(--[a-z0-9-]+)\s*:\s*var\((--[a-z0-9-]+)\)\s*;/g)].map((m) => [m[1], m[2]]));
  for (const n of ["--bg-canvas", "--surface", "--text-primary", "--text-secondary", "--text-muted", "--border", "--accent", "--accent-deep", "--status-error", "--status-error-bg"]) assert.ok(alias[n], n + " is mapped");
  const web = rd("web/src/tokens.css"), D = colours(block(web, ":root {")), L = { ...D, ...colours(block(web, ':root[data-theme="light"] {')) };
  const doc = rd("docs/design/byx-design-system/colors_and_type.css");
  const dl = colours(block(doc, ':root,\n[data-theme="light"] {')), dd = colours(block(doc, '[data-theme="dark"] {'));
  for (const [n, t] of Object.entries(alias)) {
    if (dl[n]) assert.equal(dl[n], L[t], "docs light " + n + " = " + t);
    if (dd[n]) assert.equal(dd[n], D[t], "docs dark " + n + " = " + t);
  }
});

test("unlock, passkey registered: the lockup, the passkey button (primary), its status line, 'or', then the code form with a quiet Unlock", () => {
  const h = renderUnlock({ passkey: true, totp: true });
  assert.match(h, /<body class="center unlock"><main class="gpage"><div class="glock"><svg class="brandmark"[^>]*width="28" height="28" aria-hidden="true">/);
  assert.ok(h.includes('<h1><span class="byx">Byx</span></h1></div>'));
  assert.match(h, /<button type="button" id="pk-login" class="pri" data-passkey="login">Unlock with a passkey<\/button>/);
  before(h, 'id="pk-login"', 'id="pk-msg"'); before(h, 'id="pk-msg"', '<p class="or">or</p>'); before(h, '<p class="or">or</p>', '<form class="gform"');
  assert.match(h, /<p id="pk-msg" class="note" role="status" hidden><\/p>/);
  assert.match(h, /<input id="c" class="field" name="code" inputmode="numeric"[^>]*required>/); assert.doesNotMatch(h, /autofocus/, "the passkey goes first, so the code box does not grab focus");
  assert.match(h, /<button type="submit" class="ghost">Unlock<\/button>/);
  assert.match(h, /<label for="c">Enter the 6-digit code from your authenticator app<\/label>/);
  assert.match(h, /<script src="\/passkey\.js"><\/script>/); assert.doesNotMatch(h, /<script(?![^>]*\ssrc=)/, "no inline script");
  assert.doesNotMatch(h, /\sstyle=/, "no inline style (the CSP has no unsafe-inline)");
});

test("unlock, passkey only (no authenticator): no 'or' and no code form", () => {
  const h = renderUnlock({ passkey: true, totp: false });
  assert.ok(h.includes('data-passkey="login"')); assert.ok(!h.includes('class="or"') && !h.includes('name="code"'));
});

test("unlock, no passkey and a wrong code: the message in --err above the code form, Unlock is the primary", () => {
  const h = renderUnlock({ message: "That code is not right." });
  assert.ok(h.includes('<p class="bad" role="alert">That code is not right.</p>'));
  before(h, "</div><p class=\"bad\"", '<form class="gform"');
  assert.match(h, /<button type="submit" class="pri">Unlock<\/button>/); assert.match(h, /autofocus/);
  assert.ok(!h.includes("data-passkey") && !h.includes("/passkey.js") && !h.includes('class="or"'));
  assert.ok(rd("server/gate.js").includes('message: "That code is not right."'), "the gate still says it in these words");
});

test("unlock, locked after too many codes: the wait in --err, the form stays (same words as the gate)", () => {
  const h = renderUnlock({ message: "Too many wrong codes. Try again in 5 min." });
  assert.ok(h.includes('<p class="bad" role="alert">Too many wrong codes. Try again in 5 min.</p>') && h.includes('name="code"'));
  assert.ok(rd("server/gate.js").includes('"Too many wrong codes. Try again in " + Math.max(1, Math.ceil(r.retryMs / 60000)) + " min."'));
});

test("unlock, no second factor yet / unreadable secret: one message, no form, no passkey", () => {
  const s = renderUnlock({ setup: true });
  assert.match(s, /<p class="bad"><span class="byx">Byx<\/span> has no second factor yet, so it stays closed\./);
  assert.ok(!s.includes("<form") && !s.includes("data-passkey") && !s.includes("<script src=\"/passkey.js"));
  const b = renderUnlock({ broken: true, passkey: true });
  assert.match(b, /<p class="bad">A second-factor secret file is unreadable/); assert.ok(!b.includes("<form") && !b.includes("data-passkey"));
  const p = renderUnlock({ pending: true });
  assert.ok(p.includes("Enter the first code from your authenticator app to switch on two-step sign-in") && p.includes(">Turn on and unlock</button>"));
});

// a tiny DOM for passkey.js: the button, its status line, a click
function passkeyPage() {
  const msg = { id: "pk-msg", textContent: "", className: "note", hidden: true };
  const btn = { id: "pk-login", dataset: { passkey: "login" }, textContent: "Unlock with a passkey", disabled: false, closest: () => btn };
  let onClick = null;
  const document = { getElementById: (id) => (id === "pk-msg" ? msg : null), querySelectorAll: () => [btn], addEventListener: (t, fn) => { if (t === "click") onClick = fn; }, createElement: () => ({}) };
  const never = () => new Promise(() => {});
  const ctx = { document, window: { isSecureContext: true, PublicKeyCredential: function () {} }, navigator: { credentials: { get: never, create: never } }, fetch: never, location: { hostname: "x", port: "" }, atob, btoa, setTimeout, clearTimeout, Function };
  ctx.window.window = ctx.window;
  vm.runInNewContext(rd("public/passkey.js"), ctx);
  return { msg, btn, click: () => onClick({ target: btn, preventDefault() {} }) };
}

test("unlock, waiting for the passkey: the button says so and is disabled, the note says to follow the prompt (concept figure 2)", () => {
  const p = passkeyPage();
  assert.equal(p.btn.disabled, false); assert.equal(p.msg.hidden, true);
  p.click();
  assert.equal(p.btn.textContent, "Waiting for your passkey..."); assert.equal(p.btn.disabled, true);
  assert.equal(p.msg.textContent, "Follow the prompt from your passkey app..."); assert.equal(p.msg.className, "note"); assert.equal(p.msg.hidden, false);
});

test("pages.css styles every class the unlock page uses, keeps colours in tokens, and gives 44 px targets on phones and touch", () => {
  const css = rd("public/design/pages.css");
  const html = [renderUnlock({ passkey: true }), renderUnlock({ setup: true }), renderUnlock({ message: "x" })].join("");
  const used = new Set([...html.matchAll(/class="([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)));
  for (const c of used) assert.ok(new RegExp("\\." + c + "(?![\\w-])").test(css), "." + c + " has a rule");
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ""), /#[0-9a-fA-F]{3,8}\b(?![^{]*\{)/, "no raw colour");
  assert.match(css, /@media \(max-width: 899px\), \(pointer: coarse\) \{[^}]*body\.unlock input\.field \{ min-height: 44px;[^}]*\}[^}]*body\.unlock button \{ min-height: 44px;/);
  assert.match(css, /svg\.brandmark \{[^}]*stroke: var\(--tx\)/); assert.match(css, /svg\.brandmark \.chev \{ stroke: var\(--accl\)/);
  assert.match(css, /:focus-visible \{ outline: 2px solid var\(--accl\); outline-offset: 2px; \}/);
  assert.doesNotMatch(rd("server/brand-svg.js"), /stroke="#/, "the inline mark takes its colours from the page tokens");
});

test("theme.js: the console's stored choice wins, then the old key, else the OS", () => {
  const run = (store, osDark) => { const root = { dataset: {} }; vm.runInNewContext(rd("public/design/theme.js"), { document: { documentElement: root }, localStorage: { getItem: (k) => store[k] ?? null }, window: { matchMedia: true }, matchMedia: () => ({ matches: osDark, addEventListener() {} }) }); return root.dataset.theme; };
  assert.equal(run({ "byx.v2.theme": "light" }, true), "light");
  assert.equal(run({ "byx.v2.theme": "dark" }, false), "dark");
  assert.equal(run({ "byx.v2.theme": "system" }, true), "dark"); assert.equal(run({ "byx.v2.theme": "system" }, false), "light");
  assert.equal(run({ theme: "dark" }, false), "dark"); assert.equal(run({}, false), "light"); assert.equal(run({}, true), "dark");
});

test("private gate: the pages before sign-in show no Workflows, Tasks, btw, Move-to-account or usage-meter trace", () => {
  const pages = [renderUnlock({ passkey: true }), renderUnlock({ setup: true }), renderUnlock({ message: "That code is not right." }), renderTwofa({ state: "on", totpOn: true }), renderSetup({ state: "pending", seed: "JBSWY3DPEHPK3PXP" })];
  const text = (h) => h.replace(/<[^>]+>/g, " ");
  for (const h of pages) assert.doesNotMatch(text(h), /workflow|automated|\btasks?\b|needs you|\/btw|move (this chat|to another account)|usage|5 ?h limit|7 ?d/i);
});
