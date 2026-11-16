// Touch scrolling of the raw terminal (web/src/lib/termTouch.js): a swipe becomes mouse-wheel reports for Claude's alternate screen.
const test = require("node:test");
const assert = require("node:assert");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "termTouch.js")).href);

test("wheelSeq: SGR wheel report, up = 64 and down = 65, cells are 1-based", async () => {
  const { wheelSeq } = await lib();
  assert.equal(wheelSeq(true, 10, 5), "\x1b[<64;10;5M");
  assert.equal(wheelSeq(false, 10, 5), "\x1b[<65;10;5M");
  assert.equal(wheelSeq(true, 0, -3), "\x1b[<64;1;1M", "never below cell 1;1");
});

test("createSwipe: finger down scrolls towards older history, whole lines only, the fraction is kept", async () => {
  const { createSwipe } = await lib();
  const s = createSwipe(20);
  s.start(100);
  assert.equal(s.move(110), 0, "half a line is not a step yet");
  assert.equal(s.move(125), 1, "the carried half plus 15px passes one line");
  assert.equal(s.move(85), -1, "finger up 40px = 2 lines, minus the 0.25 line already carried: 1 step, 0.75 line still owed");
  assert.equal(s.move(75), -1, "10px more completes the second line");
  assert.equal(s.move(75), 0, "no movement, no step");
  s.end(); assert.equal(s.move(500), 0, "moves after the touch ended are ignored");
});
