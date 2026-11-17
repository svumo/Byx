// web/src/lib/questionsEmail.js: a questions gate's questions as an email the project's owner can answer.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "questionsEmail.js")).href);

test("questionsEmail: numbered questions, lettered options, a how-to-reply line; card numbering is not doubled; mailto carries it all", async () => {
  const { questionsEmail } = await lib();
  const m = questionsEmail({ topic: "CC consent forms: issue → shipped", to: "owner@example.com", questions: [
    { text: "1. Which date does '9/11/26' mean?", options: ["9 November 2026", "11 September 2026", "Not sure"] },
    { text: "Which treatments should get a Link button?", options: [{ label: "Only untreated" }, { label: "None" }], multi: true },
    { text: "   " },
  ] });
  assert.equal(m.subject, "Questions about: CC consent forms: issue → shipped (2)");
  assert.match(m.body, /^Hi,\n\nBefore we make this change, could you answer these 2 questions\?\nReply with the number and letter \(for example "1a, 2c"\)/);
  assert.match(m.body, /\n1\. Which date does '9\/11\/26' mean\?\n   a\) 9 November 2026\n   b\) 11 September 2026\n   c\) Not sure\n/);
  assert.match(m.body, /\n2\. Which treatments should get a Link button\? \(pick any that apply\)\n   a\) Only untreated\n   b\) None\n/);
  assert.ok(!/1\. 1\./.test(m.body), "the card's own numbering is not doubled");
  assert.ok(m.mailto.startsWith("mailto:owner%40example.com?subject=Questions%20about"));
  assert.ok(decodeURIComponent(m.mailto.split("&body=")[1]).includes("\r\n   a) 9 November 2026"));
  const g = new URL(m.gmail);
  assert.equal(g.origin + g.pathname, "https://mail.google.com/mail/"); assert.equal(g.searchParams.get("view"), "cm");
  assert.equal(g.searchParams.get("to"), "owner@example.com"); assert.equal(g.searchParams.get("su"), m.subject); assert.equal(g.searchParams.get("body"), m.body);
  const one = questionsEmail({ questions: [{ text: "Ok?" }] });
  assert.ok(!new URL(one.gmail).searchParams.has("to"), "no address: Gmail's To line is left empty");
  assert.equal(one.to, ""); assert.equal(one.subject, "Questions (1)"); assert.match(one.body, /answer this question\?/);
  assert.ok(one.mailto.startsWith("mailto:?subject="), "no address: the person fills in the To line");
});
