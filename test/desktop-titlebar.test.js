// Byx Desktop's own title bar: which side the window buttons sit on (web/src/lib/windowButtons.js), and the bar's wiring (main.js, Settings, CSS).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");
const web = (f) => path.join(__dirname, "..", "web", "src", f);
const lib = () => import(pathToFileURL(web("lib/windowButtons.js")).href);

test("window buttons: left on macOS, right elsewhere by default; a stored choice wins; garbage is ignored; a change is announced", async () => {
  const { defaultSide, buttonSide, setButtonSide, onButtonSide } = await lib();
  assert.equal(defaultSide({ userAgentData: { platform: "macOS" } }), "left");
  assert.equal(defaultSide({ platform: "MacIntel" }), "left");
  assert.equal(defaultSide({ platform: "Win32" }), "right");
  assert.equal(defaultSide({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)" }), "right");
  assert.equal(defaultSide(undefined), "right");
  const mem = new Map();
  globalThis.localStorage = { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => mem.set(k, String(v)) };
  try {
    const seen = [];
    const stop = onButtonSide((s) => seen.push(s));
    setButtonSide("left"); assert.equal(buttonSide(), "left");
    setButtonSide("right"); assert.equal(buttonSide(), "right");
    setButtonSide("middle"); assert.equal(buttonSide(), "right", "not a side: nothing changes");
    assert.deepEqual(seen, ["left", "right"]);
    stop(); setButtonSide("left"); assert.deepEqual(seen, ["left", "right"], "unsubscribed");
    mem.set("byx.v2.windowButtons", "<script>"); assert.ok(["left", "right"].includes(buttonSide()));
    globalThis.localStorage = { getItem() { throw new Error("blocked"); }, setItem() { throw new Error("blocked"); } };
    assert.ok(["left", "right"].includes(buttonSide()), "storage off still answers");
  } finally { delete globalThis.localStorage; }
});

test("title bar: drawn only in the desktop app, buttons call window_control with the four actions, Settings offers Left/Right, the CSS classes exist", () => {
  const main = fs.readFileSync(web("main.js"), "utf8"), bar = fs.readFileSync(web("ui/titleBar.js"), "utf8"), css = fs.readFileSync(web("shell.css"), "utf8");
  assert.match(main, /if \(hasShell\(\)\) \{ document\.body\.classList\.add\("has-tb"\); document\.body\.prepend\(createTitleBar\(\)\.el\); \}/);
  for (const a of ['"minimize"', '"toggle_maximize"', '"close"', '"drag"']) assert.ok(bar.includes(a), a);
  assert.match(fs.readFileSync(web("lib/shell.js"), "utf8"), /call\("window_control", \{ action \}\)/);
  assert.match(fs.readFileSync(web("ui/desktopApp.js"), "utf8"), /setButtonSide\(v\)/);
  for (const c of ["tb", "tb-brand", "tb-sp", "tb-dots", "tb-dot", "tb-dot--close", "tb-dot--min", "tb-dot--max", "tb-glyph"]) assert.match(css, new RegExp("\\." + c + "[\\s{,:.]"), c);
  assert.match(css, /body\.has-tb \.app \{ height: calc\(100dvh - var\(--tb-h\)\); \}/, "the console fits under the bar");
});
