// The details panel (and its Files tab) is reachable below 1100px as a slide-over. The behaviour was driven in headless Chrome; these keep the wiring from being undone by accident.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const read = (p) => fs.readFileSync(path.join(__dirname, "..", "web", "src", p), "utf8");
const { viewSource } = require("./helpers/web-src");

test("the header's details button is on every width (desktop header and phone header), and is not the desktop-only class", () => {
  const s = viewSource("termView");
  // The desktop header's details button is the pane icon at the far right ("Show details" / "Hide details"); the phone header has "Details and files" in its ... menu
  assert.match(s, /\{ label: "Details and files", value: "panel" \}/, "the phone's ... menu has Details and files");
  assert.match(s, /it\.value === "panel" \? onTogglePanel\(\)/, "and it opens the panel");
  assert.match(s, /det \? "Hide details" : "Show details"/, "the desktop header's pane toggle says Show / Hide details");
  assert.ok(!/only-wide/.test(s), "nothing in the chat header hides it on narrow screens");
});

test("below 1100px the panel opens as a fixed slide-over with a scrim and a close button; Esc, the scrim and the X close it; another chat closes it", async () => {
  const css = read("details.css"), app = read("app.js");
  const m = /@media \(max-width: 1099px\) \{[^}]*\.app--sheet \.panel \{[^}]*position: fixed[^}]*\}/.exec(css);
  assert.ok(m, "a .app--sheet .panel rule inside the 1099px media query");
  assert.match(css, /\.app--sheet \.pn-scrim \{ display: block/); assert.match(css, /\.app--sheet \.panel-x \{ display: inline-flex/);
  assert.match(app, /e\.key === "Escape" && sheet/); assert.match(app, /onClick: \(\) => setSheet\(false\)/);
  const S = await import(require("url").pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "showing.js")).href);
  const st = { v2terms: [{ id: "t1", status: "idle" }, { id: "t2", status: "idle" }], panel: true }, open = { open: true, for: "t1" };
  assert.deepEqual(S.panelShows(st, { key: "term", id: "t1", sheet: { open: true, for: null }, narrow: true }).sheet, { open: true, for: "t1", on: true }, "it opens on the chat on screen");
  assert.equal(S.panelShows(st, { key: "term", id: "t2", sheet: open, narrow: true }).sheet.open, false, "a different chat closes it");
  assert.equal(S.panelShows(st, { key: "fleet", id: null, sheet: open, narrow: true }).sheet.open, false, "another page closes it");
  assert.match(app, /sheet = p\.sheet\.open; sheetFor = p\.sheet\.for;/, "the draw takes the decision");
  assert.match(app, /narrowPanel\.matches\) setSheet\(!sheet\); else if \(inSplit\(\)\) toggleSplitPanel\(\); else togglePanel\(\)/, "desktop keeps its remembered toggle (the split view its own)");
});

test("the panel tabs fit the default 340px panel (a narrower one scrolls them): the tab row never overflows the page", () => {
  const css = read("details.css");
  assert.match(css, /\.panel-tabs \{[^}]*overflow-x: auto/); assert.match(css, /\.ptab \{[^}]*flex: none/);
});
