// The Byx mark in the console: one set of shapes everywhere, colours from the theme tokens, and the places it is shown.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const root = path.join(__dirname, "..");
const rd = (f) => fs.readFileSync(path.join(root, f), "utf8");
const pathsOf = (s) => [...s.matchAll(/\bd="([^"]+)"/g)].map((m) => m[1]);

test("the in-console mark, the page mark and the shipped SVG files all draw the same two shapes", () => {
  const want = ["M43.57 48.11A19 19 0 1 1 43.57 15.89", "M31 22L49 32L31 42"];
  for (const f of ["public/brand/byx-mark.svg", "public/brand/byx-app-icon.svg", "public/icon.svg"]) assert.deepEqual(pathsOf(rd(f)), want, f);
  const js = rd("web/src/lib/brand.js");
  assert.ok(want.every((p) => js.includes(p)), "web/src/lib/brand.js has the shapes");
  assert.deepEqual(pathsOf(require("../server/brand-svg").MARK_SVG), want);
});

test("the in-console mark takes its colours from the theme tokens, never from a fixed colour", () => {
  assert.doesNotMatch(rd("web/src/lib/brand.js"), /#[0-9a-fA-F]{3,8}\b|rgb\(/, "no raw colour in the script");
  const css = rd("web/src/sidebar.css");
  assert.match(css, /\.brand-mark \{[^}]*stroke: var\(--tx\)/);
  assert.match(css, /\.brand-mark \.brand-chev \{[^}]*stroke: var\(--accl\)/);
  assert.match(css, /\.brand-tile rect \{ fill: var\(--acc\)/);
  assert.match(css, /\.brand-tile g \{[^}]*stroke: var\(--on-acc\)/);
});

test("the mark is shown beside New session, on the new-chat screen and on the pages the server renders", () => {
  assert.match(rd("web/src/ui/sidebar.js"), /sb-toprow[\s\S]{0,400}sb-brand[\s\S]{0,200}mark\([\s\S]{0,400}sb-new/, "the mark comes first in the row: left of New session");
  // R17: Settings (ui/settings.js) follows the concept's #prefs, which has no brand block; the version moves to Settings › Updates (R18).
  assert.match(rd("web/src/ui/newChat.js"), /class: "hero" \}, lockup\(46\)/);
  const { renderUnlock } = require("../server/unlock-page"), { renderTwofa } = require("../server/twofa-page");
  const u = renderUnlock({});
  assert.ok(u.includes('class="brandmark"') && u.indexOf("brandmark") < u.indexOf("<h1>"));
  assert.match(rd("server/twofa-page.js"), /MARK_IMG/); assert.doesNotMatch(renderTwofa({ state: "off" }), /<svg/, "the Security page stays free of inline svg (its tests guard the QR)");
  assert.equal(typeof renderTwofa, "function");
});

test("the installed-app, browser tab and Byx Desktop icons are the current mark (white ring, green chevron), not the old pink one", () => {
  for (const f of ["public/icon.svg", "public/brand/byx-mark.svg", "public/brand/byx-app-icon.svg", "desktop/src-tauri/icons/app-icon.svg"]) { assert.doesNotMatch(rd(f), /c23b7a/i, f + ": no old pink"); assert.match(rd(f), /#2bd373/, f + ": the green chevron"); }
  assert.doesNotMatch(rd("desktop/src-tauri/icons/app-icon.svg"), /<rect/, "the app icon is transparent: no tile behind the mark");
  const conf = JSON.parse(rd("desktop/src-tauri/tauri.conf.json"));
  for (const f of conf.bundle.icon) assert.ok(fs.existsSync(path.join(root, "desktop/src-tauri", f)), f + " exists");
  assert.ok(conf.bundle.icon.includes("icons/icon.ico") && conf.bundle.icon.includes("icons/icon.icns"), "Windows and macOS icons are bundled");
  const html = rd("web/index.html");
  assert.match(html, /rel="icon" href="\/icon\.svg"/); assert.match(html, /rel="apple-touch-icon" href="\/apple-touch-icon\.png"/);
  for (const [f, px] of [["public/icon-192.png", 192], ["public/icon-512.png", 512], ["public/apple-touch-icon.png", 180]]) {
    const b = fs.readFileSync(path.join(root, f));
    assert.ok(b.length > 1500, f + " is the drawn icon, not the old placeholder");
    assert.deepEqual([b.readUInt32BE(16), b.readUInt32BE(20)], [px, px], f + " is " + px + " px square");
  }
});

test("the tab icon is the mark with its chevron in the accent colour (the ring in ink for the tab's theme), and it can only ever be a plain colour", async () => {
  const F = await import("../web/src/lib/favicon.js"), A = await import("../web/src/lib/accent.js");
  const dec = (u) => decodeURIComponent(u.replace("data:image/svg+xml,", ""));
  assert.ok(dec(F.faviconHref("#2a6fd0")).includes('stroke="#2a6fd0"'));
  assert.ok(dec(F.faviconHref('"><script>x</script>')).includes('stroke="#2bd373"'), "anything but #rrggbb falls back to the brand green");
  assert.match(dec(F.faviconHref("#2a6fd0")), /prefers-color-scheme:dark/, "the ring follows the tab strip's theme");
  assert.ok(!dec(F.faviconHref("red")).includes("red"));
  assert.deepEqual(pathsOf(dec(F.faviconHref("#112233"))), ["M43.57 48.11A19 19 0 1 1 43.57 15.89", "M31 22L49 32L31 42"]);
  const link = { rel: "icon", type: "", href: "" }, doc = { querySelector: (s) => (s === 'link[rel="icon"]' ? link : null) };
  F.setFavicon(doc, "#0f7a70"); assert.equal(link.type, "image/svg+xml"); assert.ok(dec(link.href).includes("#0f7a70"));
  F.setFavicon({ querySelector() { throw new Error("no dom"); } }, "#000000");      // no document: nothing thrown
  const root = { style: { setProperty() {} } };
  assert.doesNotThrow(() => A.applyAccent(root, "#6f5cf5", "dark"), "a fake root without a document is left alone");
  assert.match(rd("web/src/lib/accent.js"), /setFavicon\(doc, t\.acc\)/);
});

test("the Byx name is set in Space Grotesk Bold, the font chosen in the logo canvas, served from the app itself", () => {
  const f = path.join(root, "public/fonts/SpaceGrotesk-variable.woff2"), buf = fs.readFileSync(f);
  assert.equal(buf.subarray(0, 4).toString("latin1"), "wOF2", "a real woff2 file");
  assert.ok(buf.length > 10000 && buf.length < 200000);
  const tk = rd("web/src/tokens.css");
  assert.match(tk, /@font-face \{ font-family: "Space Grotesk"; src: url\("\/fonts\/SpaceGrotesk-variable\.woff2"\) format\("woff2"\); font-weight: 300 700/);
  assert.doesNotMatch(rd("web/index.html") + tk, /fonts\.googleapis|fonts\.gstatic/, "no third-party font host: the CSP allows fonts from this origin only");
  assert.match(rd("web/src/sidebar.css"), /\.brand-word, \.byx \{ font-family: "Space Grotesk"[^}]*font-weight: 700[^}]*letter-spacing: -\.027em/);
  assert.match(rd("web/src/lib/brand.js"), /class: "brand-word"/);
});
