"use strict";
// Two ways a message was lost in the Phase 8 real run, with a fake TUI on a fake PTY (the screen is read by the real emulator):
//  - a fresh Claude config stops at first-run questions (the theme, the folder trust, a Code Mode question that comes after the session started). The first message
//    used to be dropped after 90 s; now it waits for the person to answer them (nothing is pressed on their behalf) and is typed once they are gone.
//  - a message sent to a busy Claude: the paste landed but its Enter was swallowed, so the text sat unsent in the input box. Now the box is read after Enter, and
//    Enter is pressed once more when the text is still in it; and a spinner that never stops no longer holds the Enter back until the paste-wait cap.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createTerminals } = require("../terminals");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RULE = "\u2500".repeat(60);
// The fake TUI: a status line, then Claude Code's input box between two rules. A paste shows in the box pasteMs later; the first `swallow` Enters are lost
// (as on the loaded host); a later Enter submits what the box holds (the box empties and onSubmit fires). spin: the status line redraws every 20 ms (a busy turn).
function fakeTui({ swallow = 0, pasteMs = 150, spin = false } = {}) {
  const spawned = [];
  return { spawned, spawn() {
    const h = { written: [], times: [], dataCb: null, exitCb: null, box: "", enters: 0, n: 0, onSubmit: null, shownAt: 0, screen: null };
    h.draw = () => { if (!h.dataCb) return; h.n++; h.dataCb(h.screen != null ? "\x1b[2J\x1b[H" + h.screen : "\x1b[2J\x1b[H\u25cf Working " + h.n + "\r\n\r\n" + RULE + "\r\n\u276f " + h.box + "\r\n" + RULE + "\r\n  ? for shortcuts"); };
    h.p = { pid: 7000 + spawned.length, onData: (cb) => { h.dataCb = cb; }, onExit: (cb) => { h.exitCb = cb; }, resize() {}, kill() { clearInterval(h.iv); if (h.exitCb) h.exitCb({ exitCode: 0 }); },
      write: (d) => { h.written.push(d); h.times.push(Date.now());
        if (d.startsWith("\x1b[200~")) setTimeout(() => { h.box = d.slice(6, -6); h.shownAt = Date.now(); h.draw(); }, pasteMs);
        else if (d === "\r") { h.enters++; if (h.enters <= swallow || !h.box) return; const p = h.box; h.box = ""; h.draw(); if (h.onSubmit) h.onSubmit(p); }
      } };
    if (spin) h.iv = setInterval(() => h.draw(), 20);
    spawned.push(h); return h.p;
  } };
}
function setup(t, tui = {}, over = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-gap-")), cwd = fs.mkdtempSync(path.join(os.tmpdir(), "byx-gap-cwd-")), pty = fakeTui(tui), logs = [];
  const m = createTerminals({ pty, claudeBin: process.execPath, dataDir: dir, pollMs: 15, quietMs: 40, idleGoMs: 120, pasteWaitMs: 5000, pasteQuietMs: 30, enterCheckMs: 400, hookScript: "x.js", nodeBin: process.execPath,
    env: { PATH: "", HOME: dir, USERPROFILE: dir }, log: (l) => logs.push(l), ...over });
  t.after(() => { try { m.stop(); } catch { /* stopped */ } for (const h of pty.spawned) clearInterval(h.iv); fs.rmSync(cwd, { recursive: true, force: true }); });      // (the data folder is left in the temp folder, as in terminals.test.js: removing a folder the OS still watches keeps the process alive on Windows)
  const term = m.create({ cwd, name: "x", account: "" }), h = pty.spawned[0];
  const ev = (e) => fs.appendFileSync(term.eventsFile, JSON.stringify({ t: Date.now(), session_id: term.sid, ...e }) + "\n");
  h.onSubmit = (p) => ev({ hook_event_name: "UserPromptSubmit", prompt: p });
  return { m, h, term, ev, logs };
}
const enters = (h) => h.written.filter((w) => w === "\r").length;

test("a swallowed Enter: the prompt is still in the input box afterwards, so Enter is pressed once more and it goes", async (t) => {
  const S = setup(t, { swallow: 1 }); S.h.draw(); S.ev({ hook_event_name: "SessionStart" }); await sleep(200);
  await S.m.submit(S.term.id, "please run the tests and tell me what failed");
  assert.equal(enters(S.h), 2, "one Enter, then one more: " + JSON.stringify(S.h.written.map((w) => w.slice(0, 10))));
  assert.equal(S.h.box, "", "the input box is empty: the prompt was sent");
  await sleep(100); assert.equal(S.m.info(S.term).status, "busy", "Claude Code took it (UserPromptSubmit)");
  assert.match(S.logs.join("\n"), /still in the input box .* pressing Enter once more/);
});

test("an Enter that works is never pressed twice", async (t) => {
  const S = setup(t); S.h.draw(); S.ev({ hook_event_name: "SessionStart" }); await sleep(200);
  await S.m.submit(S.term.id, "hello there, a short one");
  assert.equal(enters(S.h), 1); assert.equal(S.h.box, "");
});

test("Enter is pressed at most twice: a box that keeps the text after the second Enter is left as it is", async (t) => {
  const S = setup(t, { swallow: 5 }); S.h.draw(); S.ev({ hook_event_name: "SessionStart" }); await sleep(200);
  await S.m.submit(S.term.id, "this one never goes through");
  assert.equal(enters(S.h), 2, "no third Enter");
});

test("a busy Claude whose spinner never stops: Enter follows the paste once it has settled, not after the whole paste-wait cap", async (t) => {
  const S = setup(t, { spin: true, pasteMs: 200 }, { pasteWaitMs: 10000, pasteQuietMs: 300 });      // (the output never pauses for 300 ms) S.ev({ hook_event_name: "SessionStart" }); await sleep(200);
  const t0 = Date.now(); await S.m.submit(S.term.id, "a message for a busy chat"); const first = S.h.times[S.h.written.indexOf("\r")];
  assert.ok(first - S.h.shownAt >= 900, "it waited for the paste to settle: " + (first - S.h.shownAt) + " ms after it showed");
  assert.ok(first - t0 < 4000, "and did not wait out the 10 s cap: " + (first - t0) + " ms");
  assert.equal(enters(S.h), 1); assert.equal(S.h.box, "");
});

test("a fresh config's first-run questions: the first message waits for the person (nothing is pressed), then is typed once they are answered", async (t) => {
  const S = setup(t, {}, { pasteWaitMs: 300 });
  const THEME = " Choose the text style that looks best with your terminal\r\n\r\n \u276f 1. Dark mode\r\n   2. Light mode\r\n\r\n Enter to select \u00b7 Esc to cancel";
  S.h.screen = THEME; S.h.draw();
  let sent = false, err = null;
  S.m.waitReady(S.term, { timeoutMs: 500 }).then(() => S.m.submit(S.term.id, "build the thing")).then(() => { sent = true; }, (e) => { err = e; });
  await sleep(1500);
  assert.equal(err, null, "not dropped after the timeout while the question is up"); assert.equal(sent, false);
  assert.equal(S.h.written.length, 0, "nothing typed or pressed on the theme screen");
  // the person picks a theme in the Terminal tab; the session starts, and Claude Code asks one more question after it (the Code Mode question)
  S.h.screen = " Try Code Mode?\r\n\r\n \u276f 1. Yes, turn it on\r\n   2. Not now\r\n\r\n Enter to confirm \u00b7 Esc to cancel"; S.h.draw(); S.ev({ hook_event_name: "SessionStart" });
  await sleep(1500);
  assert.equal(err, null); assert.equal(S.h.written.length, 0, "nothing typed or pressed on a question that came after the session started");
  assert.match(S.logs.join("\n"), /waiting for the person to answer/);
  S.h.screen = null; S.h.draw();      // answered: the input box is back
  for (let i = 0; i < 60 && !sent && !err; i++) await sleep(50);
  assert.equal(err, null); assert.equal(sent, true, "the first message went once the questions were gone");
  assert.ok(S.h.written[0].startsWith("\x1b[200~") && S.h.written[0].includes("build the thing")); assert.equal(enters(S.h), 1);
});


test("Claude Code's first-run sign-in screen: the chat is marked signed out, but the first message waits (no not_logged_in) and is typed once the sign-in is done", async (t) => {
  const S = setup(t, {}, { pasteWaitMs: 300 });
  const LOGIN = fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", "firstrun-login.txt"), "utf8").split(/\r?\n/).join("\r\n");      // (a CRLF checkout would otherwise send \r\r\n)
  S.h.screen = LOGIN; S.h.draw();
  let sent = false, err = null;
  S.m.waitReady(S.term, { timeoutMs: 500 }).then(() => S.m.submit(S.term.id, "build the thing")).then(() => { sent = true; }, (e) => { err = e; });
  // Painted again if half a second has not been enough, as a TUI repaints. The emulator parses later, so a poll tick already due (after a slow file read or write, as
  // Windows can have) looks at the first paint before it is parsed, and does not look again until there is new output.
  for (let i = 0; i < 40 && !S.m.info(S.term).needsLogin; i++) { if (i === 10) S.h.draw(); await sleep(50); }
  assert.equal(S.m.info(S.term).needsLogin, true, "the sign-in screen marks the chat signed out (the Log in button); the terminal (" + S.term.cols + " columns) showed " + JSON.stringify(S.term.screen && S.term.screen.lines()));
  await sleep(1000);
  assert.equal(err, null, "not failed with not_logged_in, not dropped after the timeout"); assert.equal(sent, false);
  assert.equal(S.h.written.length, 0, "nothing typed or pressed on the sign-in screen");
  // the person signs in in the Terminal tab: the screen moves on, the session starts, the input box is back
  S.h.screen = null; S.h.draw(); S.ev({ hook_event_name: "SessionStart" });
  for (let i = 0; i < 60 && !sent && !err; i++) await sleep(50);
  assert.equal(err, null); assert.equal(sent, true, "the first message went once the sign-in was done");
  for (let i = 0; i < 40 && S.m.info(S.term).needsLogin; i++) await sleep(50);      // (the mark drops at the next look at the screen)
  assert.equal(S.m.info(S.term).needsLogin, false, "no longer signed out");
  assert.ok(S.h.written[0].startsWith("\x1b[200~") && S.h.written[0].includes("build the thing"));
});

test("sign-in just done: SessionStart is read before the screen watch has looked again, and the waiting message is not failed with not_logged_in", async (t) => {
  const S = setup(t, {}, { pasteWaitMs: 300 });
  const LOGIN = fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", "firstrun-login.txt"), "utf8").split("\n").join("\r\n");
  S.h.screen = LOGIN; S.h.draw();
  let sent = false, err = null;
  S.m.waitReady(S.term, { timeoutMs: 500 }).then(() => S.m.submit(S.term.id, "build the thing")).then(() => { sent = true; }, (e) => { err = e; });
  for (let i = 0; i < 40 && !S.m.info(S.term).needsLogin; i++) await sleep(50);
  await sleep(1100); S.h.draw(); await sleep(80);      // the watch has just looked at the sign-in screen, so while output is fresh it holds its next look back
  S.h.screen = null; S.h.draw(); S.ev({ hook_event_name: "SessionStart" });
  for (let i = 0; i < 60 && !sent && !err; i++) await sleep(50);
  assert.equal(err, null, "the stale sign-in flag does not fail the message"); assert.equal(sent, true);
  assert.equal(S.m.info(S.term).needsLogin, false);
});

// The signed-out mark is read off the screen by the poll (agents/claude.ts), which can come after the waiting message's own look. A slow poll makes that every time.
test("after the first-run sign-in screen goes, the waiting message is not failed by a signed-out mark the poll has yet to drop; a chat that stays signed out still fails", async (t) => {
  const LOGIN = fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", "firstrun-login.txt"), "utf8").split(/\r?\n/).join("\r\n");
  for (const signedIn of [true, false]) {
    const S = setup(t, {}, { pollMs: 1000, pasteWaitMs: 300 });
    S.h.screen = LOGIN; S.h.draw();
    let sent = false, err = null;
    S.m.waitReady(S.term, { timeoutMs: 20000 }).then(() => S.m.submit(S.term.id, "build the thing")).then(() => { sent = true; }, (e) => { err = e; });
    for (let i = 0; i < 100 && !S.m.info(S.term).needsLogin; i++) { if (i === 30) S.h.draw(); await sleep(50); }
    assert.equal(S.m.info(S.term).needsLogin, true);
    await sleep(250);      // the waiting message has looked at the screen too
    S.h.screen = signedIn ? null : " Not logged in \u00b7 Run /login"; S.h.draw(); if (signedIn) S.ev({ hook_event_name: "SessionStart" });
    for (let i = 0; i < 160 && !sent && !err; i++) await sleep(50);
    if (signedIn) { assert.equal(err, null); assert.equal(sent, true, "the first message went"); }
    else { assert.equal(err && err.code, "not_logged_in"); assert.equal(S.h.written.length, 0, "nothing typed"); }
    S.m.stop();
  }
});

test("signed out after the first-run screen: SessionStart with 'Not logged in \u00b7 Run /login' waits out the grace window, then fails not_logged_in without typing", async (t) => {
  const S = setup(t, {}, { pollMs: 1000, pasteWaitMs: 300 });      // (a slow poll: the signed-out mark is still up while the grace window is open)
  const LOGIN = fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", "firstrun-login.txt"), "utf8").split(/\r?\n/).join("\r\n");
  S.h.screen = LOGIN; S.h.draw();
  let sent = false, err = null;
  S.m.waitReady(S.term, { timeoutMs: 1500 }).then(() => S.m.submit(S.term.id, "build the thing")).then(() => { sent = true; }, (e) => { err = e; });
  for (let i = 0; i < 100 && !S.m.info(S.term).needsLogin; i++) { if (i === 30) S.h.draw(); await sleep(50); }
  assert.equal(S.m.info(S.term).needsLogin, true);
  await sleep(250);      // the waiting message has looked at the screen too
  S.h.screen = " Not logged in \u00b7 Run /login"; S.h.draw(); S.ev({ hook_event_name: "SessionStart" });      // quiet and idle are met well inside the window
  for (let i = 0; i < 200 && !sent && !err; i++) await sleep(50);
  assert.equal(S.h.written.length, 0, "nothing typed into a chat that is still signed out");
  assert.equal(sent, false);
  assert.equal(err && err.code, "not_logged_in", String(err && err.message)); assert.equal(err.noRetry, true);
});

test("the time spent waiting out the grace window does not use up timeoutMs", async (t) => {
  const S = setup(t, {}, { pasteWaitMs: 300 });
  const LOGIN = fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", "firstrun-login.txt"), "utf8").split(/\r?\n/).join("\r\n");
  S.h.screen = LOGIN; S.h.draw();
  let sent = false, err = null;
  S.m.waitReady(S.term, { timeoutMs: 1000 }).then(() => S.m.submit(S.term.id, "build the thing")).then(() => { sent = true; }, (e) => { err = e; });
  for (let i = 0; i < 100 && !S.m.info(S.term).needsLogin; i++) { if (i === 10) S.h.draw(); await sleep(50); }
  assert.equal(S.m.info(S.term).needsLogin, true);
  await sleep(250);
  S.h.screen = " Not logged in \u00b7 Run /login"; S.h.draw(); await sleep(1700);      // longer than timeoutMs, shorter than the window
  assert.equal(err, null, String(err && err.message));
  S.h.screen = null; for (let i = 0; i < 40; i++) S.h.draw();      // signed in: the input box is back (enough output that the old words leave the buffer's tail), so the mark drops
  for (let i = 0; i < 60 && S.m.info(S.term).needsLogin; i++) await sleep(20);
  assert.equal(S.m.info(S.term).needsLogin, false);
  S.ev({ hook_event_name: "SessionStart" });
  for (let i = 0; i < 100 && !sent && !err; i++) await sleep(50);
  assert.equal(err, null, String(err && err.message)); assert.equal(sent, true);
});

test("a chat that never showed the first-run screen and is signed out fails at once, with no grace window", async (t) => {
  const S = setup(t, {}, { pasteWaitMs: 300 });
  S.h.screen = " Not logged in \u00b7 Run /login"; S.h.draw(); S.ev({ hook_event_name: "SessionStart" });
  for (let i = 0; i < 100 && !S.m.info(S.term).needsLogin; i++) { if (i === 10) S.h.draw(); await sleep(50); }
  assert.equal(S.m.info(S.term).needsLogin, true);
  const t0 = Date.now();
  await assert.rejects(S.m.waitReady(S.term, { timeoutMs: 20000 }), (e) => e.code === "not_logged_in" && e.noRetry === true);
  assert.ok(Date.now() - t0 < 1500, "at once: " + (Date.now() - t0) + " ms");
  assert.equal(S.h.written.length, 0);
});

test("a started chat whose screen shows the sign-in screen's words (Claude's own output) is not marked signed out, and a message still goes", async (t) => {
  const S = setup(t); S.h.draw(); S.ev({ hook_event_name: "SessionStart" }); await sleep(200);
  const LOGIN = fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", "firstrun-login.txt"), "utf8").split(/\r?\n/).join("\r\n");      // (a CRLF checkout would otherwise send \r\r\n)
  S.h.screen = "\u25cf Here is the fixture:\r\n" + LOGIN; S.h.draw(); await sleep(1500);      // (watch looks once the output has been still for 300 ms)
  assert.equal(S.m.info(S.term).needsLogin, false);
  S.h.screen = null; S.h.draw(); await sleep(100);
  await S.m.submit(S.term.id, "thanks, carry on");
  assert.equal(enters(S.h), 1); assert.equal(S.m.info(S.term).needsLogin, false);
});
