// THE RULE: wherever the app shows the name "Byx" as text, it is set in Space Grotesk Bold (class "byx").
//   in the console:               byxText("...") from web/src/lib/brand.js
//   on pages the server renders:  byxHtml("...") from brand-svg.js
// Not styleable, so left plain: the window/tab title, aria-label / title / alt attributes, notifications, the install manifest.
// This test fails on a visible "Byx" in those sources that does not go through a helper, so a new screen cannot forget the rule.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const FILES = [...walk(path.join(root, "web", "src")).filter((f) => f.endsWith(".js")), path.join(root, "server", "unlock-page.js"), path.join(root, "server", "twofa-page.js")]
  .filter((f) => path.relative(root, f).split(path.sep).join("/") !== "web/src/lib/brand.js");       // brand.js defines the rule
const word = /\bbyx\b/i;
const SLASH = String.fromCharCode(47), STAR = String.fromCharCode(42);
const stripComments = (line) => line.split(SLASH + STAR).map((p, i) => (i === 0 ? p : p.slice(Math.max(0, p.indexOf(STAR + SLASH) + 2)))).join("").replace(new RegExp("(^|\\s)" + SLASH + SLASH + ".*$"), "$1");
// a line may mention Byx when it goes through a helper, or the place cannot carry a font
const OK = /byxText\(|byxHtml\(|class="byx"|<title>|document\.title|aria-label|title: "Byx"|alt="|alt=|["'`]byx[.:_]|x-byx|application\/x-byx|"~\/byx-/;       // the last four: storage keys, event names, the header and drag types, and a folder path ("~/byx-memory") are identifiers, never the name

test("every visible Byx in the console and the server-rendered pages goes through byxText / byxHtml", () => {
  const bad = [];
  for (const f of FILES) fs.readFileSync(f, "utf8").split(/\r?\n/).forEach((line, i) => { const code = stripComments(line).replace(/https:\/\/github\.com\/svumo\/Byx\//g, "");      /* a link's address, never shown as the name */ if (word.test(code) && !OK.test(code)) bad.push(path.relative(root, f) + ":" + (i + 1) + "  " + code.trim().slice(0, 110)); });
  assert.deepEqual(bad, [], "These show the name Byx without the Byx font. Wrap the text: byxText() in web/src, byxHtml() in the server pages (see the rule at the top of test/v2-byx-rule.test.js).\n" + bad.join("\n"));
});

test("byxParts flags whole-word Byx in any case and leaves other words alone", async () => {
  const { byxParts } = await import("../web/src/lib/brand.js");
  assert.deepEqual(byxParts("What should Byx work on?"), [{ text: "What should ", byx: false }, { text: "Byx", byx: true }, { text: " work on?", byx: false }]);
  assert.deepEqual(byxParts("byx, BYX and Byx").filter((p) => p.byx).map((p) => p.text), ["byx", "BYX", "Byx"]);
  assert.deepEqual(byxParts("Byxes and notByxed and Byx2"), [{ text: "Byxes and notByxed and Byx2", byx: false }], "other words are not the name");
  assert.deepEqual(byxParts(""), []); assert.deepEqual(byxParts(null).map((p) => p.text), ["null"]);
});

test("byxHtml wraps the name in the span, only as a whole word, and adds nothing else", () => {
  const { byxHtml } = require("../server/brand-svg");
  assert.equal(byxHtml("Open Byx now"), 'Open <span class="byx">Byx</span> now');
  assert.equal(byxHtml("Byxes notByxed"), "Byxes notByxed");
  assert.equal(byxHtml("a &lt;b&gt; &amp; Byx"), 'a &lt;b&gt; &amp; <span class="byx">Byx</span>', "escaped text stays escaped");
});

test("the server pages apply it (text, messages), keep titles plain, and carry the font", () => {
  const { renderUnlock } = require("../server/unlock-page"), { renderTwofa } = require("../server/twofa-page");
  const u = renderUnlock({ message: "Wrong code for Byx" }), t = renderTwofa({ state: "off", message: "Byx saved" });
  assert.ok(u.includes("<h1>" + '<span class="byx">Byx</span>' + "</h1>") && u.includes("Wrong code for " + '<span class="byx">Byx</span>'));
  assert.ok(u.includes("<title>Unlock Byx</title>") && t.includes("<title>Security - Byx</title>"), "titles are plain text");
  assert.ok(t.includes('Back to <span class="byx">Byx</span>') && t.includes('<span class="byx">Byx</span> stays closed'));
  const css = fs.readFileSync(path.join(root, "public/design/pages.css"), "utf8");
  assert.ok(css.includes('font-family: "Space Grotesk"') && css.includes(".byx {") && css.includes("/fonts/SpaceGrotesk-variable.woff2"));
  const gate = fs.readFileSync(path.join(root, "server", "gate.js"), "utf8");
  assert.ok(gate.includes("SpaceGrotesk-variable"), "the font is served before sign-in, for these pages");
});

test("the console styles .byx like the wordmark, and the heading uses it", () => {
  const css = fs.readFileSync(path.join(root, "web/src/sidebar.css"), "utf8");
  assert.ok(/\.brand-word, \.byx \{ font-family: "Space Grotesk"/.test(css));
  assert.ok(fs.readFileSync(path.join(root, "web/src/ui/newChat.js"), "utf8").includes("title.replaceChildren(...byxText("));
});
