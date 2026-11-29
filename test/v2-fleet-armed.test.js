// Fleet's two-press buttons (Stop on cards, rows, orphan rows, Remove, Take over) keep their armed state across a redraw: web/src/lib/armed.js holds it, keyed by
// what the button acts on, and components.js armedButton() reads it back when the button is rebuilt. Fleet redraws on every terminals update (about once a second),
// so before this the first press was lost whenever an update landed before the second.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const fakeDoc = () => {
  const mk = (tag) => ({ tag, attrs: {}, listeners: {}, children: [], style: {}, dataset: {}, nodeType: 1, className: "", textContent: "",
    setAttribute(k, v) { this.attrs[k] = v; }, addEventListener(k, f) { (this.listeners[k] = this.listeners[k] || []).push(f); }, append(...k) { this.children.push(...k); this.textContent = k.map((c) => c.text || "").join(""); },
    click() { for (const f of this.listeners.click || []) f({ stopPropagation() {} }); } });
  return { createElement: mk, createTextNode: (s) => ({ nodeType: 3, text: String(s) }) };
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

test("createArms: a key stays armed for ms, then disarms itself; disarm clears it; keys are independent", async () => {
  const { createArms, ARM_MS } = await imp("lib/armed.js");
  assert.equal(ARM_MS, 4000, "the same 4 s window as before");
  let t = 1000; const a = createArms({ now: () => t });
  assert.equal(a.armed("stop:card:terminal:1"), false); assert.equal(a.left("x"), 0);
  a.arm("stop:card:terminal:1"); assert.equal(a.armed("stop:card:terminal:1"), true); assert.equal(a.armed("stop:card:terminal:2"), false);
  t += 3999; assert.equal(a.left("stop:card:terminal:1"), 1);
  t += 1; assert.equal(a.armed("stop:card:terminal:1"), false, "timed out after 4 s");
  a.arm("orphan:byx-7"); a.disarm("orphan:byx-7"); assert.equal(a.armed("orphan:byx-7"), false);
});

test("armedButton with arms + armKey: a button rebuilt between the two presses is still armed, the second press confirms once, and it times out", async (t) => {
  const prev = globalThis.document; globalThis.document = fakeDoc(); t.after(() => { globalThis.document = prev; });
  const { armedButton } = await imp("components.js"); const { createArms } = await imp("lib/armed.js");
  const arms = createArms(); let confirmed = 0;
  const make = (key) => armedButton({ label: "Stop", confirmLabel: "Confirm", arms, armKey: key, onConfirm: () => confirmed++ });
  const first = make("stop:card:terminal:t1");
  assert.equal(first.textContent, "Stop"); first.click(); assert.equal(first.className, "btn btn--armed"); assert.equal(first.textContent, "Confirm");
  // the redraw: Fleet throws the old button away and builds a new one for the same terminal
  const second = make("stop:card:terminal:t1"), other = make("stop:card:terminal:t2"), orphan = make("orphan:byx-9");
  assert.equal(second.className, "btn btn--armed", "the rebuilt button comes back armed"); assert.equal(second.textContent, "Confirm");
  assert.equal(other.textContent, "Stop", "another terminal's Stop is not armed"); assert.equal(orphan.textContent, "Stop");
  second.click(); assert.equal(confirmed, 1, "the press after the redraw confirms"); assert.equal(second.textContent, "Stop");
  assert.equal(make("stop:card:terminal:t1").textContent, "Stop", "after confirming, a rebuilt button starts unarmed");
  // without a key the button keeps its own state, as before (other screens that do not redraw)
  const plain = armedButton({ label: "Remove", confirmLabel: "Remove it", onConfirm: () => confirmed++ });
  plain.click(); assert.equal(plain.textContent, "Remove it"); assert.equal(armedButton({ label: "Remove", onConfirm() {} }).textContent, "Remove", "unkeyed buttons share nothing");
  // timing out: a short window, and the rebuilt button disarms itself on time (600 ms, not 60: on a loaded Mac the 20 ms wait alone took longer than 60)
  const quick = createArms({ ms: 600 }), q1 = armedButton({ label: "Stop", confirmLabel: "Confirm", arms: quick, armKey: "orphan:x", onConfirm: () => confirmed++ });
  q1.click(); await sleep(20); const q2 = armedButton({ label: "Stop", confirmLabel: "Confirm", arms: quick, armKey: "orphan:x", onConfirm: () => confirmed++ });
  assert.equal(q2.textContent, "Confirm"); await sleep(800); assert.equal(q2.textContent, "Stop", "the rebuilt button disarms when the original window ends");
  q2.click(); assert.equal(confirmed, 1, "a press after the timeout arms again and does not confirm"); assert.equal(q2.textContent, "Confirm");
});

test("fleet.js: every two-press button is keyed into the page's arms (cards, drawer, rows, orphan rows, Remove, Take over), and Stop all live confirms in a modal outside the redrawn page", () => {
  const src = fs.readFileSync(path.join(ROOT, "web", "src", "ui", "fleet.js"), "utf8");
  const calls = src.match(/armedButton\(\{[^}]*\}/g) || [];
  assert.ok(calls.length >= 4, "stop, take over, orphan stop and remove (" + calls.length + ")");
  for (const c of calls) assert.match(c, /\barms\b.*armKey:/, "keyed: " + c.slice(0, 80));
  assert.match(src, /armKey: "orphan:" \+ o\.name/); assert.match(src, /armKey: "remove:" \+ a\.id/);
  for (const at of ["drawer", "row"])      // R14: the agent cards are gone (one row per agent, its Stop is in the detail sheet, "drawer") assert.match(src, new RegExp('stopButton\\(a, \\{[^}]*at: "' + at + '"'), "Stop on the " + at + " is keyed");
  assert.ok(!/stopButton\(a\)/.test(src), "no unkeyed Stop left"); assert.ok(!/takeOverButton\(a\)/.test(src), "no unkeyed Take over left");
  assert.match(src, /const arms = createArms\(\)/, "one arms per Fleet page, so it survives render()");
  // Stop all live is not a two-press button: it opens a modal (appended to document.body, not to the page render() clears), and its Stop N now lives there.
  assert.match(src, /function openStopAll\(\)[\s\S]*?const m = modal\(/);
});
