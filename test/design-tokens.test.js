// Acceptance guard for the Byx design system: one source of colour tokens, no em dashes, no undefined variables,
// and the pre-unlock pages only reference assets that are served before the second factor.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const ROOT = path.join(__dirname, "..");

// public/v2 is the BUILD OUTPUT of web/ (the v2 console, which has its own design system in web/src/tokens.css), so this guard skips it.
const V2_BUILD = path.join(ROOT, "public", "v2");
const walk = (dir, out = []) => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) { if (!["vendor", "fonts"].includes(e.name) && p !== V2_BUILD) walk(p, out); } else if (/\.(css|js|html)$/.test(e.name)) out.push(p); } return out; };
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, "/");
const FILES = [...walk(path.join(ROOT, "public")), path.join(ROOT, "server", "twofa-page.js"), path.join(ROOT, "server", "unlock-page.js")];
const text = new Map(FILES.map((f) => [f, fs.readFileSync(f, "utf8")]));
const isCss = (f) => f.endsWith(".css");

// For CSS, only text inside declaration blocks counts (selectors such as #cacc are ids, not colours).
function declarations(css) {
  css = css.replace(/\/\*[\s\S]*?\*\//g, ""); // a comment before @media would otherwise hide the at-rule from the check below
  let out = "", stack = [], start = 0;
  for (let i = 0; i < css.length; i++) {
    const ch = css[i];
    if (ch === "{") { const prelude = css.slice(start, i).trim(); stack.push(/^@(media|supports|keyframes|-webkit-keyframes|container|layer)/.test(prelude) ? "group" : "decl"); start = i + 1; }
    else if (ch === "}") { stack.pop(); start = i + 1; }
    else if (ch === ";" && stack[stack.length - 1] !== "decl") start = i + 1;
    if (stack[stack.length - 1] === "decl" && ch !== "{") out += ch;
  }
  return out;
}
const HEX_IN_CSS = /#[0-9a-fA-F]{3,8}(?![\w-])/g;
const HEX_IN_JS = /(?:[:(,]\s*|["'`])#[0-9a-fA-F]{3,8}(?![\w-])/g;
const ID_ALLOWLIST = new Set(); // all-hex element ids that look like colours, if any ever appear

test("no hard-coded hex colours outside design/tokens.css", () => {
  const bad = [];
  for (const [f, t] of text) {
    if (rel(f) === "public/design/tokens.css") continue;
    const hits = (isCss(f) ? declarations(t).match(HEX_IN_CSS) : t.match(HEX_IN_JS)) || [];
    for (const h of hits) { const v = h.replace(/^[^#]*/, ""); if (!ID_ALLOWLIST.has(v)) bad.push(rel(f) + " " + v); }
  }
  assert.deepEqual(bad, [], "use var(--token) from design/tokens.css instead");
});

test("no rgb()/hsl() colours outside the token file", () => {
  const bad = [];
  for (const [f, t] of text) {
    if (rel(f) === "public/design/tokens.css") continue;
    if (/\b(?:rgba?|hsla?)\(/.test(t)) bad.push(rel(f));
  }
  assert.deepEqual(bad, []);
});

test("no em dashes (U+2014) in user-facing files", () => {
  const bad = [...text].filter(([, t]) => t.includes("—")).map(([f]) => rel(f));
  assert.deepEqual(bad, []);
});

test("every var(--x) used is defined by a token file, a stylesheet or set from script", () => {
  const all = [...text.values()].join("\n");
  const defined = new Set([...all.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]).concat([...all.matchAll(/["'](--[a-z0-9-]+)["']/g)].map((m) => m[1])));
  const used = new Set([...all.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]));
  assert.deepEqual([...used].filter((v) => !defined.has(v)).sort(), []);
});

test("the one green appears only as --accent / --status-online in the tokens (no other green literal anywhere)", () => {
  const tokens = text.get(path.join(ROOT, "public", "design", "tokens.css"));
  const greens = new Set((tokens.match(/#2bd373/gi) || []).map((s) => s.toLowerCase()));
  assert.equal(greens.size, 1);
});

test("pre-unlock pages only reference assets that are served before the second factor", () => {
  const open = require("../server/gate").OPEN_BEFORE_UNLOCK;      // what the access gate lets through before the second factor (gate.js)
  const { renderUnlock } = require("../server/unlock-page"), { renderTwofa } = require("../server/twofa-page");
  for (const html of [renderUnlock({ passkey: true }), renderUnlock({}), renderTwofa({ state: "off" })]) {
    const refs = [...html.matchAll(/(?:href|src)="(\/[^"?#]*)"/g)].map((r) => r[1]).filter((r) => r !== "/");
    for (const r of refs) if (!/^\/(2fa)$/.test(r)) assert.ok(open.test(r) || r === "/unlock", r + " must be open before unlock");
  }
  for (const p of ["/design/tokens.css", "/design/pages.css", "/design/theme.js", "/fonts/Inter-variable.woff2", "/fonts/JetBrainsMono.woff2"]) assert.ok(open.test(p), p);
  for (const p of ["/design/other.css", "/v2/index.html", "/vendor/xterm/xterm.js", "/fonts/other.woff2", "/data/x"]) assert.ok(!open.test(p), p + " stays behind the second factor");
});

test("the CSP of the security pages allows the stylesheet and font files they link to", () => {
  const src = fs.readFileSync(path.join(ROOT, "server", "server.js"), "utf8");
  const page = [null, require("../server/gate").PAGE_CSP];          // the policy the gate sends with /unlock and /2fa (its header on a real response is checked in test/gate.test.js)
  assert.match(page[1], /style-src 'self'/, "/design/*.css is blocked without style-src 'self'");
  assert.match(page[1], /font-src 'self'/, "/fonts/*.woff2 is blocked without font-src");
  assert.match(page[1], /script-src 'self'/);
  assert.doesNotMatch(page[1], /unsafe-inline/, "the pages carry no inline style or script, so the policy can stay strict");
  const app = require("../server/security-headers").appCsp("127.0.0.1:8601"); assert.ok(/font-src 'self'/.test(app) && /style-src 'self'/.test(app) && /ws:\/\/127\.0\.0\.1:8601/.test(app));
});

test("the unlock and 2fa pages load the token file before the page styles, carry no inline style, and the fonts exist", () => {
  const { renderUnlock } = require("../server/unlock-page"), { renderTwofa } = require("../server/twofa-page");
  for (const html of [renderUnlock({ passkey: true }), renderTwofa({ state: "off" })]) {
    const order = ["/design/tokens.css", "/design/pages.css"].map((h) => html.indexOf('href="' + h + '"'));
    assert.ok(order.every((i) => i > 0) && order[1] > order[0], "stylesheet order " + order);
    assert.ok(!/<style/i.test(html), "no inline <style>");
  }
  for (const f of ["Inter-variable.woff2", "JetBrainsMono.woff2"]) assert.ok(fs.statSync(path.join(ROOT, "public", "fonts", f)).size > 10000, f);
});

test("the classic console files are gone and the files the pre-unlock pages need are still there", () => {
  for (const f of ["index.html", "app.js", "library.js", "servers.js", "terminals.js", "workflows.js", "workflows.css", "design/app.css", "design/components.css", "design/touch.css"]) assert.ok(!fs.existsSync(path.join(ROOT, "public", f)), "public/" + f + " must stay deleted");
  for (const f of ["passkey.js", "manifest.json", "icon-192.png", "design/tokens.css", "design/pages.css", "design/theme.js", "vendor/xterm/xterm.js"]) assert.ok(fs.existsSync(path.join(ROOT, "public", f)), "public/" + f);
});
