"use strict";
// Two ways a message was lost in the Phase 8 real run, with a fake TUI on a fake PTY (the screen is read by the real emulator):
//  - a fresh Claude config stops at first-run questions (the theme, the folder trust, a Code Mode question that comes after the session started). The first message
//    used to be dropped after 90 s; now it waits for the person to answer them (nothing is pressed on their behalf) and is typed once they are gone.
//  - a message sent to a busy Claude: the paste landed but its Enter was swallowed, so the text sat unsent in the input box. Now the box is read after Enter, and
//    Enter is pressed once more when the text is still in it; and a spinner that never stops no longer holds the Enter back until the paste-wait cap.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { createTerminals } = require("../server/terminals");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const RULE = "\u2500".repeat(60);
// The fake TUI: a status line, then Claude Code's input box between two rules. A paste shows in the box pasteMs later; the first `swallow` Enters are lost
// (as on the loaded host); a later Enter submits what the box holds (the box empties and onSubmit fires). spin: the status line redraws every 20 ms (a busy turn).
function fakeTui({ swallow = 0, pasteMs = 150, spin = false } = {}) {
  const spawned = [];
  return { spawned, spawn() {
    const h = { written: [], times: [], dataCb: null, exitCb: null, box: "", enters: 0, n: 0, onSubmit: null, shownAt: 0, screen: null, onPaste: null, approved: 0, inDialog: [], hint: "", vis: 0 };
    h.draw = () => { if (!h.dataCb) return; h.n++; const bang = h.box[0] === "!", box = h.box ? h.box.slice(bang ? 1 : 0).replace(/\n/g, "\r\n  ") : h.hint || ""; h.dataCb(h.screen != null ? "\x1b[2J\x1b[H" + h.screen : "\x1b[2J\x1b[H\u25cf Working " + h.n + "\r\n\r\n" + RULE + "\r\n" + (bang ? "!" : "\u276f") + " " + box + "\r\n" + RULE + "\r\n  ? for shortcuts"); };
    h.p = { pid: 7000 + spawned.length, onData: (cb) => { h.dataCb = cb; }, onExit: (cb) => { h.exitCb = cb; }, resize() {}, kill() { clearInterval(h.iv); if (h.exitCb) h.exitCb({ exitCode: 0 }); },
      write: (d) => { h.written.push(d); h.times.push(Date.now());
        if (d.startsWith("\x1b[200~")) setTimeout(() => { h.box += d.slice(6, -6); h.shownAt = Date.now(); if (h.onPaste) h.onPaste(); h.draw(); }, pasteMs);
        else if (d === "\r" && h.dialog) h.approved++;      // Enter answers the highlighted "Yes"
        else if (d === "\x15") { if (h.screen == null) { h.box = h.box[0] === "!" ? (h.box.length > 1 ? "!" : "") : h.vis ? h.box.slice(0, Math.max(0, Math.ceil(h.box.length / h.vis) - 1) * h.vis) : h.box.split("\n").slice(0, -1).join("\n"); h.draw(); } }      // (vis: the box's width, a long line goes a row at a time)
        else if (d === "\r") { h.enters++; if (h.enters <= swallow || !h.box) return; const p = h.box; h.box = ""; h.draw(); if (h.onSubmit) h.onSubmit(p); }
        else if (!d.startsWith("\x1b")) { if (h.dialog) h.inDialog.push(d); else { h.box += d; h.draw(); } }      // keystrokes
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

// A chat on the first-run sign-in screen with a first message queued behind it, marked signed out and seen by the waiting message.
async function signingIn(t, over) {
  const S = setup(t, {}, { pasteWaitMs: 300, ...over });
  const LOGIN = fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", "firstrun-login.txt"), "utf8").split(/\r?\n/).join("\r\n");
  S.h.screen = LOGIN; S.h.draw();
  const msg = { sent: false, err: null, failedAt: 0 };
  S.m.waitReady(S.term, { timeoutMs: 20000 }).then(() => S.m.submit(S.term.id, "build the thing")).then(() => { msg.sent = true; }, (e) => { msg.err = e; msg.failedAt = Date.now(); });
  for (let i = 0; i < 100 && !S.m.info(S.term).needsLogin; i++) { if (i === 30) S.h.draw(); await sleep(50); }
  assert.equal(S.m.info(S.term).needsLogin, true);
  await sleep(250);      // the waiting message has looked at the screen too
  return { ...S, msg };
}
// Holds back the poll's next look at the screen (agents/claude.ts watch() skips it while it has seen the latest output), as a busy host does. Returns the release.
function holdScreenCheck(term) {
  let real = term.needsChk;
  Object.defineProperty(term, "needsChk", { configurable: true, enumerable: true, get: () => term.lastOutAt, set: (v) => { real = v; } });
  return () => Object.defineProperty(term, "needsChk", { configurable: true, enumerable: true, writable: true, value: real });
}
const until = async (done, ms) => { for (const end = Date.now() + ms; !done() && Date.now() < end;) await sleep(50); };

test("a late screen check after the first-run screen goes does not fail the waiting message", async (t) => {
  const S = await signingIn(t, { pollMs: 1000 });
  const release = holdScreenCheck(S.term);
  S.h.screen = null; S.h.draw();      // signed in: one repaint, and the screen is not checked again for a while
  await sleep(3600);                  // longer than the 3 s floor
  assert.equal(S.msg.err, null, String(S.msg.err && S.msg.err.message)); assert.equal(S.h.written.length, 0, "nothing typed while the mark is up");
  release();
  await until(() => !S.m.info(S.term).needsLogin || S.msg.err, 3000);
  assert.equal(S.m.info(S.term).needsLogin, false);
  S.ev({ hook_event_name: "SessionStart" });
  await until(() => S.msg.sent || S.msg.err, 5000);
  assert.equal(S.msg.err, null, String(S.msg.err && S.msg.err.message)); assert.equal(S.msg.sent, true, "the first message went");
});

test("a screen check that ran before the signed-in screen was parsed, on a chat then quiet, is made again and the message goes", async (t) => {
  const S = await signingIn(t, {});
  S.h.screen = null; S.h.draw();
  S.term.needsChk = S.term.lastOutAt; S.term.needsChkAt = Date.now();      // the poll's look came at once, still saw the old screen, and there is no more output
  S.ev({ hook_event_name: "SessionStart" });
  await until(() => S.msg.sent || S.msg.err, 6000);
  assert.equal(S.msg.err, null, String(S.msg.err && S.msg.err.message)); assert.equal(S.msg.sent, true, "the first message went");
});

test("a chat still signed out after the first-run screen fails by the 10 s cap with nothing typed", async (t) => {
  const S = await signingIn(t, {});
  holdScreenCheck(S.term);            // never checked again: the mark never drops
  const t0 = Date.now(); S.h.screen = " Not logged in \u00b7 Run /login"; S.h.draw(); S.ev({ hook_event_name: "SessionStart" });
  await until(() => S.msg.sent || S.msg.err, 15000);
  assert.equal(S.msg.err && S.msg.err.code, "not_logged_in", String(S.msg.err && S.msg.err.message)); assert.equal(S.msg.err.noRetry, true);
  const took = S.msg.failedAt - t0;
  assert.ok(took >= 9000 && took < 11000, "at the cap: " + took + " ms");
  assert.equal(S.h.written.length, 0, "nothing typed");
});

test("a check that runs after the first-run screen went and still says signed out fails at the 3 s floor, not the cap", async (t) => {
  const S = await signingIn(t, {});
  const t0 = Date.now(); S.h.screen = " Not logged in \u00b7 Run /login"; S.h.draw(); S.ev({ hook_event_name: "SessionStart" });
  await until(() => S.msg.sent || S.msg.err, 15000);
  assert.equal(S.msg.err && S.msg.err.code, "not_logged_in", String(S.msg.err && S.msg.err.message)); assert.equal(S.msg.err.noRetry, true);
  const took = S.msg.failedAt - t0;
  assert.ok(took >= 2800 && took < 7000, "at the floor: " + took + " ms");
  assert.equal(S.h.written.length, 0, "nothing typed");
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

// A permission dialog that opens after the paste landed and before the final Enter: that Enter would answer it ("Yes" is highlighted).
const DIALOG_ROWS = fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", "permission-bash-highlight-1.txt"), "utf8").split(/\r?\n/).join("\r\n");
const openDialog = (h) => { h.dialog = true; h.screen = DIALOG_ROWS; h.draw(); }, closeDialog = (h) => { h.dialog = false; h.screen = null; h.draw(); };
const ready = async (S) => { S.h.draw(); S.ev({ hook_event_name: "SessionStart" }); await sleep(200); };
const MSG = "please run the tests\nand tell me what failed";
const send = (S, x = MSG, mid = "m:" + x) => S.m.submit(S.term.id, x, { mid }).then(() => "ok", (e) => e.code || e.message);
const held = async (S, x = MSG) => { S.h.onPaste = () => openDialog(S.h); assert.equal(await send(S, x), "busy"); S.h.onPaste = null; };      // a dialog opened before Enter: the text stays in the box
const sentTexts = (S) => { const got = [], was = S.h.onSubmit; S.h.onSubmit = (p) => { got.push(p); was(p); }; return got; };

test("a permission dialog opens before the final Enter: it is not answered, the message is handed back as busy, and sending it again sends it once", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S);
  S.h.onPaste = () => openDialog(S.h);
  await assert.rejects(S.m.submit(S.term.id, MSG), (e) => e.code === "busy");
  assert.equal(S.h.approved, 0, "the dialog was not answered"); assert.equal(enters(S.h), 0);
  await assert.rejects(S.m.submit(S.term.id, MSG), (e) => e.code === "busy", "still up: nothing is typed into it");
  assert.equal(S.h.written.filter((w) => w.startsWith("\x1b[200~")).length, 1);
  S.h.onPaste = null; closeDialog(S.h); await sleep(100); assert.equal(S.h.box, MSG, "Claude Code shows the unsent text again");
  await S.m.submit(S.term.id, MSG);
  assert.deepEqual(got, [MSG], "once, and not glued to the text that was left in the box"); assert.equal(S.h.approved, 0);
});
test("a dialog known only from the hook (not drawn yet) holds the Enter back too", async (t) => {
  const S = setup(t); await ready(S);
  S.h.onPaste = () => S.ev({ hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission" });
  await assert.rejects(S.m.submit(S.term.id, MSG), (e) => e.code === "busy"); assert.equal(enters(S.h), 0);
});
test("the text left in the box is sent by the person in the terminal: the queued copy does not go a second time", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S);
  await held(S); closeDialog(S.h); S.h.p.write("\r"); await sleep(100); assert.deepEqual(got, [MSG]);
  assert.equal(await send(S), "ok"); assert.deepEqual(got, [MSG]);
});
test("the same words written again are a new message: typed, also when the person sent the held-back one themselves", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S); S.h.onPaste = () => openDialog(S.h); assert.equal(await send(S, "continue", "one"), "busy"); S.h.onPaste = null; closeDialog(S.h); S.h.p.write("\r"); await sleep(100); S.ev({ hook_event_name: "Stop" }); await sleep(60);
  assert.equal(await send(S, "continue", "two"), "ok"); assert.deepEqual(got, ["continue", "continue"], "the new one"); assert.equal(await send(S, "continue", "one"), "ok"); assert.deepEqual(got, ["continue", "continue"], "the held-back one: not again");
  assert.equal(await send(S, "continue", "one"), "ok"); assert.equal(got.length, 2);
});
test("a sender that names no message: a held-back text the person sent themselves is an error once, never a silent success", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S); S.h.onPaste = () => openDialog(S.h); assert.equal(await send(S, "continue", ""), "busy"); S.h.onPaste = null; closeDialog(S.h); S.h.p.write("\r"); await sleep(100);
  assert.equal(await send(S, "continue", ""), "unsure"); assert.deepEqual(got, ["continue"]); assert.equal(await send(S, "continue", ""), "ok"); assert.deepEqual(got, ["continue", "continue"]);
});
test("text that was in the box and is gone with no word of where it went: that message is an error, others go", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S); await held(S); closeDialog(S.h); await sleep(60); S.h.box = ""; S.h.draw(); await sleep(60); S.term.left.seen = true;
  assert.equal(await send(S, "another"), "busy"); await sleep(3100); assert.equal(await send(S, "another"), "ok"); assert.equal(await send(S), "unsure"); assert.deepEqual(got, ["another"]); assert.equal(await send(S), "ok");
});
test("a shell command: Claude Code draws ! in place of its marker (as captured); it goes in, and one left there is cleared", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S); assert.equal(await send(S, "!ls -la"), "ok"); assert.deepEqual(got, ["!ls -la"]); S.ev({ hook_event_name: "Stop" }); await sleep(60);
  await held(S, "!pwd"); closeDialog(S.h); await sleep(60); assert.equal(await send(S, "hello"), "ok"); assert.deepEqual(got, ["!ls -la", "hello"]);
  S.m.write(S.term.id, "!", { person: true }); await sleep(60); assert.equal(await send(S, "typed over"), "busy", "an open shell line is not an empty box"); assert.equal(got.length, 2);
});
test("the same, for a message with a picture: the queued copy names the picture's file anew and is still the same message", async (t) => {
  const S = setup(t), got = sentTexts(S), withPic = (n) => "[image: /x/term-images/t1-176000000000" + n + "-abcde" + n + ".png]\nwhat is this"; await ready(S);
  S.h.onPaste = () => openDialog(S.h); assert.equal(await send(S, withPic(1), "pic"), "busy");
  S.h.onPaste = null; closeDialog(S.h); S.h.p.write("\r"); await sleep(100); assert.equal(await send(S, withPic(2), "pic"), "ok"); assert.deepEqual(got, [withPic(1)]);
});
test("another prompt of the person's that only contains the held-back words is not taken for it: the message is still sent", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S);
  await held(S, "yes"); S.h.box = "yesterday it worked"; closeDialog(S.h); S.h.p.write("\r"); await sleep(100);
  assert.equal(await send(S, "yes"), "ok"); assert.deepEqual(got, ["yesterday it worked", "yes"]);
});
test("text left in the box that cannot be cleared: the next message waits, not glued to it", async (t) => {
  const S = setup(t); await ready(S); await held(S); closeDialog(S.h); await sleep(100);
  const write = S.h.p.write; S.h.p.write = (d) => { if (d === "\x15") S.h.written.push(d); else write(d); };
  assert.equal(await send(S, "another one"), "busy"); assert.equal(enters(S.h), 0); assert.equal(S.h.box, MSG);
});
test("a long line left in the box takes several Ctrl+U: it is emptied before the message is typed again", async (t) => {
  const S = setup(t), got = sentTexts(S), long = "word ".repeat(110) + "end"; S.h.vis = 58; await ready(S);
  await held(S, long); closeDialog(S.h); await sleep(80);
  assert.equal(await send(S, long), "ok"); assert.deepEqual(got, [long]); assert.ok(S.h.written.filter((w) => w === "\x15").length >= 10);
});
test("what Claude Code 2.1.357 shows for a paste is known as Byx's own: the placeholder counts every line break, an accent is one character", async (t) => {
  for (const [typed, box] of [["a\nb\nc\nd\n", "[Pasted text #7 +4 lines]"], ["y".repeat(820), "[Pasted text #1]"], ["cafe\u0301 ok", "caf\u00e9 ok"], ["a\tb  c", "a    b  c"]]) {
    const S = setup(t); await ready(S); S.h.onPaste = () => { S.h.box = box; }; assert.equal(await send(S, typed), "ok", box);
  }
  const S = setup(t); await ready(S); S.h.onPaste = () => { S.h.box = "[Pasted text #1 +9 lines]"; S.m.write(S.term.id, "\x1b[C", { person: true }); }; assert.equal(await send(S, "a\nb\nc\nd"), "busy", "another paste"); assert.equal(enters(S.h), 0);
});
test("the person changed or replaced the text Byx left: it is never wiped, and the message waits until the box is empty", async (t) => {
  for (const box of ["fix the header but keep the logo, my own long addition", "my own notes [Pasted text #2 +40 lines]", "[Pasted text #1 +40 lines]"]) {
    const S = setup(t), got = sentTexts(S); await ready(S); await held(S, "fix the header"); S.h.box = box; closeDialog(S.h); await sleep(80); const n = S.h.written.length;
    assert.equal(await send(S, "fix the header"), "busy"); assert.equal(S.h.box, box); assert.equal(S.h.written.length, n, "nothing typed, nothing cleared"); assert.deepEqual(got, []);
  }
});
test("text typed by hand in the Terminal tab and not sent is not joined to a Chat message; the message goes once the box is empty", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S); S.m.write(S.term.id, "HANDTYPED draft", { person: true }); await sleep(60); const n = S.h.written.length;
  await assert.rejects(S.m.submit(S.term.id, "from the chat"), (e) => e.code === "busy" && e.hold && /unsent text in the input box/.test(e.message));
  await assert.rejects(S.m.typeLine(S.term.id, "/model sonnet"), (e) => e.code === "busy"); assert.match(S.m.blocked(S.term.id), /unsent text/);
  assert.equal(S.h.box, "HANDTYPED draft"); assert.equal(S.h.written.length, n);
  S.h.box = ""; S.h.draw(); await sleep(60); assert.equal(S.m.blocked(S.term.id), ""); assert.equal(await send(S, "from the chat"), "ok"); assert.deepEqual(got, ["from the chat"]);
});
// What Claude Code 2.1.357 made of each paste (the box and the hook's prompt), captured at 120 and 46 columns (the rows of the box are drawn as they were wrapped)
const PASTES = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "pastes.json"), "utf8"));
const asCaptured = (S, c) => { S.term.screen.resize(120, 40); S.h.onPaste = () => { S.h.box = c.box.map((r) => r.slice(2)).join("\n"); if (c.dialog) openDialog(S.h); }; const got = [], was = S.h.onSubmit; S.h.onSubmit = () => { got.push(c.name); was(c.prompt); }; return got; };
for (const cols of [120, 46]) test("pictures, files and long texts as Claude Code shows them at " + cols + " columns: sent once, cleared when held back, and not again when the person sent it", async (t) => {
  const list = PASTES.filter((c) => c.cols === cols); assert.ok(list.length > 25 && list.some((c) => /^.\s\[Image #\d+\]\s*$/.test(c.box[0])));
  await Promise.all(list.map(async (c) => {
    const a = setup(t), sent = asCaptured(a, c); await ready(a); assert.equal(await send(a, c.typed), "ok", c.name); assert.deepEqual(sent, [c.name]); assert.equal(enters(a.h), 1, c.name); assert.ok(!/form of its own/.test(a.logs.join()), c.name + " is known by its look");
    const b = setup(t), again = asCaptured(b, { ...c, dialog: true }); await ready(b); assert.equal(await send(b, c.typed), "busy", c.name); closeDialog(b.h); await until(() => b.m.boxText(b.term.id), 10000); assert.ok(b.m.boxText(b.term.id), c.name + ": the box is back"); b.term.left.shown = ""; assert.equal(b.m.blocked(b.term.id), "", c.name + ": Byx's own, not the person's");
    b.h.onPaste = () => { b.h.box = c.box.map((r) => r.slice(2)).join("\n"); }; assert.equal(await send(b, c.typed), "ok", c.name); assert.deepEqual(again, [c.name]);
    const h = setup(t), hand = asCaptured(h, { ...c, dialog: true }); await ready(h); assert.equal(await send(h, c.typed), "busy"); closeDialog(h.h); h.h.p.write("\r");
    await until(() => h.m.known(h.term.id, "m:" + c.typed), 10000); assert.ok(h.m.known(h.term.id, "m:" + c.typed), c.name + ": Byx has read that it went in"); const n = h.h.written.length;
    assert.equal(await send(h, c.typed), "ok", c.name); assert.equal(h.h.written.length, n, c.name + ": not again"); assert.deepEqual(hand, [c.name]);
  }));
});
test("a form of a paste that Byx does not know goes in while the person has typed nothing; other words around it are the person's", async (t) => {
  const S = setup(t); await ready(S); S.h.onPaste = () => { S.h.box = "[Video #1]"; }; assert.equal(await send(S, "/x/a.mp4"), "ok"); assert.equal(enters(S.h), 1);
  const T = setup(t); await ready(T); T.h.onPaste = () => { T.h.box = "[Video #1]"; }; const p = send(T, "/x/a.mp4"); await sleep(50); T.m.write(T.term.id, "mine ", { person: true }); assert.equal(await p, "busy"); assert.equal(enters(T.h), 0);
  const U = setup(t); await ready(U); await held(U, "/x/a.png"); U.h.box = "[Image #1] and my words"; closeDialog(U.h); await sleep(80); assert.equal(await send(U, "/x/a.png"), "busy"); assert.equal(U.h.box, "[Image #1] and my words");
});
test("a paste that comes after it was given up on and typed again is Byx's own: cleared, and the next message goes", async (t) => {
  const S = setup(t, { pasteMs: 2500 }, { pasteWaitMs: 1500 }), got = sentTexts(S); await ready(S); setTimeout(() => openDialog(S.h), 50); assert.equal(await send(S), "busy"); closeDialog(S.h); await sleep(50);
  assert.equal(await send(S), "busy"); S.term.left.emptyAt = 1; assert.equal(S.m.blocked(S.term.id), ""); assert.equal(S.term.left, null); await sleep(2700); assert.equal(S.h.box, MSG); assert.equal(S.m.blocked(S.term.id), ""); assert.equal(S.term.left.restored, true); assert.deepEqual(got, []);
});
test("a message that went in is not typed again under the same id (the page's answer was lost); a note may be", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S); assert.equal(await send(S, "hello", "q1"), "ok"); await sleep(60); S.ev({ hook_event_name: "Stop" }); await sleep(60);
  assert.equal(await send(S, "hello", "q1"), "ok"); assert.deepEqual(got, ["hello"]); assert.equal(await send(S, "hello", "q2"), "ok"); assert.equal(got.length, 2);
  for (let i = 0; i < 2; i++) await S.m.submit(S.term.id, "note", { mid: "note:x", again: true }); assert.equal(got.length, 4);
});
test("known(): a held message that the person sent by hand is known to be with Claude, before it is tried again; another one is not", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S); await held(S); assert.equal(S.m.known(S.term.id, "m:" + MSG), false, "still waiting");
  closeDialog(S.h); await sleep(60); S.m.write(S.term.id, "\r"); await sleep(120); assert.equal(got.length, 1);
  assert.equal(S.m.known(S.term.id, "m:" + MSG), true); assert.equal(S.m.known(S.term.id, "m:other"), false); assert.equal(S.m.known(S.term.id, ""), false);
  assert.equal(await send(S), "ok"); assert.equal(got.length, 1, "not typed again"); assert.equal(await send(S, "next one"), "ok"); assert.equal(S.m.known(S.term.id, "m:next one"), true);
});
test("a key pressed just before the paste and drawn after it is the person's: nothing is sent", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S); S.term.lastInputAt = Date.now(); S.h.onPaste = () => { S.h.box = "Q" + S.h.box; };
  assert.equal(await send(S, "short msg"), "busy"); assert.deepEqual(got, []);
});
test("the text of a first message that was not sent stays until that message goes in", async (t) => {
  const S = setup(t); await ready(S); S.term.firstNote = { note: "not sent", text: "build the thing" }; await send(S, "something else"); await sleep(60); assert.ok(S.term.firstNote); S.ev({ hook_event_name: "Stop" }); await sleep(60);
  await send(S, "build the thing"); await sleep(60); assert.equal(S.term.firstNote, null); S.term.firstNote = { note: "waits" }; S.ev({ hook_event_name: "UserPromptSubmit", prompt: "x" }); await sleep(60); assert.equal(S.term.firstNote, null);
});
test("Claude Code's grey words in an empty box (real captures) are not typed text; typed text is", async (t) => {
  const fx = (n) => fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", n + ".raw"), "utf8").split(/\r?\n/).join("\r\n"), S = setup(t); await ready(S); S.term.screen.resize(100, 40);
  for (const [name, why] of [["input-suggestion", ""], ["input-queued", ""], ["input-typed", "unsent"], ["input-typed-long", "unsent"]]) {
    S.h.screen = fx(name); S.h.draw(); await sleep(60); assert.ok(S.term.screen.lines().some((l) => /^\u276f [a-zP]/.test(l)), name + " shows words");
    assert.equal(/unsent text/.test(S.m.blocked(S.term.id)), !!why, name + ": " + S.m.blocked(S.term.id));
  }
  S.h.screen = null; S.h.hint = "\x1b[7mr\x1b[0m\x1b[2mun the tests\x1b[0m"; S.h.draw(); await sleep(60); const got = sentTexts(S);
  assert.equal(await send(S, "hello"), "ok", "a message goes in over a suggestion"); assert.deepEqual(got, ["hello"]);
});
test("the dialog is gone and the input box is not drawn yet: nothing is typed or cleared until it is back", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S); await held(S);
  S.h.dialog = false; S.h.screen = "\u25cf Working"; S.h.draw(); await sleep(80); const n = S.h.written.length, p = send(S); await sleep(400); assert.equal(S.h.written.length, n);
  closeDialog(S.h); assert.equal(await p, "ok"); assert.deepEqual(got, [MSG]);
});
test("a box that stays out of sight: busy, nothing typed; after a while an error, not forever", async (t) => {
  const S = setup(t, {}, { pasteWaitMs: 7000 }); await ready(S); S.h.screen = "\u25cf Working"; S.h.draw(); await sleep(60);
  assert.equal(await send(S), "busy"); assert.equal(await send(S), "unseen"); assert.deepEqual(S.h.written, []);
  S.h.screen = null; S.h.draw(); await sleep(60); assert.equal(await send(S), "ok");
});
test("a paste that arrives only after the dialog has gone is not typed a second time beside itself", async (t) => {
  const S = setup(t, { pasteMs: 900 }), got = sentTexts(S); await ready(S); setTimeout(() => openDialog(S.h), 50);
  assert.equal(await send(S), "busy"); closeDialog(S.h); await sleep(50); assert.equal(await send(S), "busy", "the paste can still arrive"); assert.equal(S.h.written.length, 1);
  await sleep(900); assert.equal(S.h.box, MSG); assert.equal(await send(S), "ok"); assert.deepEqual(got, [MSG]); assert.equal(await send(S, "next message"), "ok"); assert.deepEqual(got, [MSG, "next message"]);
});
test("a paste that the dialog swallowed is typed again once it is clear that it will not arrive", async (t) => {
  const S = setup(t, { pasteMs: 30 }, { pasteWaitMs: 600 }), got = sentTexts(S); await ready(S); setTimeout(() => openDialog(S.h), 5); S.h.onPaste = () => { S.h.box = ""; };
  assert.equal(await send(S), "busy"); S.h.onPaste = null; closeDialog(S.h); await sleep(50); assert.equal(await send(S), "busy"); await sleep(700); assert.equal(await send(S), "ok"); assert.deepEqual(got, [MSG]);
});
test("the person sent the left text and then another prompt: the queued copy still does not go again", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S); await held(S); closeDialog(S.h); S.h.p.write("\r"); await sleep(100); S.h.p.write("next one"); S.h.p.write("\r"); await sleep(100);
  assert.equal(await send(S), "ok"); assert.deepEqual(got, [MSG, "next one"]);
});
test("a dialog drawn between two rules is not taken for the box that holds a short message", async (t) => {
  for (const x of ["1", "Yes", "hello"]) {
    const S = setup(t); await ready(S); S.h.onPaste = () => { S.h.dialog = true; S.h.screen = "Do you want to proceed?\r\n" + RULE + "\r\n\u276f 1. Yes\r\n  2. No\r\n" + RULE + "\r\n Esc to cancel"; S.h.draw(); };
    assert.equal(await send(S, x), "busy", x); assert.equal(S.h.approved, 0, x);
  }
});
test("a question known only from the hook refuses the next message and a slash command too: submit does not drop the flag", async (t) => {
  const S = setup(t); await ready(S);
  S.h.onPaste = () => { S.ev({ hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission" }); S.h.dialog = true; S.h.screen = "unreadable question"; S.h.draw(); };
  assert.equal(await send(S, "from A"), "busy"); S.h.onPaste = null; const n = S.h.written.length;
  assert.equal(await send(S, "from B"), "busy"); await assert.rejects(S.m.typeLine(S.term.id, "/model sonnet"), (e) => e.code === "busy"); assert.equal(S.h.approved, 0); assert.equal(S.h.written.length, n); assert.ok(S.term.needsInput);
});
test("a slash command (typeLine) is not typed into a dialog that is already open", async (t) => {
  const S = setup(t); await ready(S); openDialog(S.h); await sleep(60);
  await assert.rejects(S.m.typeLine(S.term.id, "/model sonnet"), (e) => e.code === "busy"); assert.deepEqual(S.h.written, []); assert.equal(S.h.approved, 0);
});
test("the program ends before Enter: an error, not a message reported as sent", async (t) => {
  const S = setup(t); await ready(S); S.h.onPaste = () => setTimeout(() => S.h.p.kill(), 5); assert.equal(await send(S), "exited");
});
test("a prompt that Esc put back into the box is cleared, all of it, before the next message; changed by the person it stays", async (t) => {
  for (const edited of [false, true]) {
    const S = setup(t), got = sentTexts(S); await ready(S); assert.equal(await send(S), "ok"); await sleep(100);
    S.m.interrupt(S.term.id, { person: true, settleMs: 50 }); S.h.box = MSG + (edited ? " and more" : ""); S.h.draw(); await sleep(150);
    assert.equal(await send(S, "something else"), edited ? "busy" : "ok"); assert.deepEqual(got, edited ? [MSG] : [MSG, "something else"]); if (edited) assert.equal(S.h.box, MSG + " and more");
  }
});
// Codex and Copilot: their box is not read
const cx = (n) => fs.readFileSync(path.join(__dirname, "fixtures", "codex-term", n + ".txt"), "utf8").split(/\r?\n/);
async function codex(t, account = "codex") {
  const S = setup(t), banner = cx("idle").slice(0, 7), h = S.h; S.term.account = account; S.term.sessionStarted = true; S.term.status = "idle"; h.above = [];
  const seen = []; S.term.cdx = { found: true, loginChk: -1, tail: { read: () => ({ lines: seen.splice(0) }) }, tr: { push: (e) => [e] } }; h.onSubmit = (p) => seen.push({ hook_event_name: "UserPromptSubmit", prompt: p, t: Date.now() });      // (what the reader of Codex's session file makes of it)
  h.draw = () => h.dataCb("\x1b[2J\x1b[H" + [...banner, ...h.above, ...(h.dialog ? cx("approval-exec") : ["", "\u203a " + h.box.replace(/\n/g, "\r\n  "), "", "  ? for shortcuts"])].join("\r\n")); h.draw(); await sleep(150); return S;
}
test("Codex: its startup banner is not an input box, so a dialog under it is seen before typing and before Enter; text left there is never typed beside", async (t) => {
  const S = await codex(t); S.h.onPaste = () => { S.h.dialog = true; };
  assert.equal(await send(S, "fix the header"), "busy"); assert.equal(S.h.approved, 0); S.h.onPaste = null; const n = S.h.written.length;
  assert.equal(await send(S, "second"), "busy"); assert.equal(S.h.approved, 0); assert.equal(S.h.written.length, n);
  S.h.dialog = false; S.h.draw(); await sleep(60); await assert.rejects(S.m.submit(S.term.id, "fix the header"), (e) => e.code === "busy" && /Byx's own text is still in the input box in the Terminal tab/.test(e.message)); assert.equal(S.h.written.length, n);
  S.h.p.write("\r"); await sleep(100); assert.equal(await send(S, "fix the header"), "ok", "the person sent it: not again"); assert.equal(S.h.written.length, n + 1);
});
test("Codex: text left there that the person deletes lets the next message go", async (t) => {
  const S = await codex(t); S.h.onPaste = () => { S.h.dialog = true; }; assert.equal(await send(S, "fix the header"), "busy"); S.h.onPaste = null; S.h.dialog = false; S.h.box = ""; S.m.write(S.term.id, "\x1b[3~", { person: true }); S.h.draw(); await sleep(60);
  for (let i = 0; i < 40 && (await send(S, "another")) !== "ok"; i++) await sleep(200);
  assert.ok(S.h.written.some((w) => w.includes("another")));
});
// The person sends the left text themselves; Codex's session file (its real reader) says a turn began, and then what was asked.
for (const [name, asked, want, times] of [["its text is in the session file", "fix the header", "ok", 1], ["another text is", "something else", "ok", 2], ["no text is", null, "unsure", 1]]) test("Codex: a left text sent by hand, " + name, async (t) => {
  const S = await codex(t), lines = [], L = (type, payload) => lines.push(JSON.stringify({ timestamp: new Date().toISOString(), type, payload })), got = [];
  S.term.cdx.tail = { read: () => ({ lines: lines.splice(0) }) }; S.term.cdx.tr = require("../server/codex-events").createTranslator();
  const user = (text) => L("response_item", { type: "message", role: "user", content: [{ type: "input_text", text }] });
  S.h.onSubmit = (p) => { got.push(p); L("event_msg", { type: "task_started", turn_id: "x" }); user("<environment_context>x</environment_context>"); if (asked) user(got.length > 1 ? p : asked); };
  S.h.onPaste = () => { S.h.dialog = true; }; assert.equal(await send(S, "fix the header"), "busy"); S.h.onPaste = null; S.h.dialog = false; S.h.draw(); await sleep(60); S.h.p.write("\r"); await sleep(100);
  S.h.above = ["\u203a fix the header"]; S.h.draw(); await sleep(60);
  let r = "busy"; for (let i = 0; i < 40 && r === "busy"; i++) { r = await send(S, "fix the header"); if (r === "busy") await sleep(200); }
  assert.equal(r, want); assert.equal(got.length, times);
});
test("Copilot: a long left text sent by hand is known by its whole text", async (t) => {
  const S = await codex(t, "copilot"), lines = [], long = "word ".repeat(900) + "end"; S.term.cop = { loginChk: -1, tail: { read: () => ({ lines: lines.splice(0) }) }, tr: require("../server/copilot-events").createTranslator() };
  S.h.onSubmit = (p) => lines.push(JSON.stringify({ type: "user.message", timestamp: new Date().toISOString(), data: { content: p, messageId: "m" } }));
  S.h.onPaste = () => { S.h.dialog = true; }; assert.equal(await send(S, long), "busy"); S.h.onPaste = null; S.h.dialog = false; S.h.draw(); await sleep(60); S.h.p.write("\r"); await sleep(150); const n = S.h.written.length;
  assert.equal(await send(S, long), "ok"); assert.equal(S.h.written.length, n);
});
test("Codex: a paste the dialog swallowed is not waited for forever, also when the chat shows the same words", async (t) => {
  const S = await codex(t); S.h.above = ["\u203a fix the header"]; setTimeout(() => { S.h.dialog = true; S.h.draw(); }, 20); S.h.onPaste = () => { S.h.box = ""; };
  assert.equal(await send(S, "fix the header"), "busy"); await sleep(300); S.h.onPaste = null; S.h.dialog = false; S.h.draw(); await sleep(60);
  let r = "busy"; for (let i = 0; i < 40 && r === "busy"; i++) { r = await send(S, "fix the header"); if (r === "busy") await sleep(200); } assert.equal(r, "ok"); assert.equal(await send(S, "another"), "ok");
});
test("Codex: a short left text is not found in the footer, and another prompt ends the wait for it", async (t) => {
  const S = await codex(t); S.h.above = ["\u203a 1"]; setTimeout(() => { S.h.dialog = true; S.h.draw(); }, 20); S.h.onPaste = () => { S.h.box = ""; }; const draw = S.h.draw; S.h.draw = () => { draw(); if (!S.h.dialog) S.h.dataCb("   100% context left"); };
  assert.equal(await send(S, "1"), "busy"); await sleep(300); S.h.onPaste = null; S.h.dialog = false; S.h.draw(); await sleep(60); assert.match(S.m.blocked(S.term.id), /does not still arrive/);
  S.h.p.write("by hand"); S.h.p.write("\r"); await sleep(100); assert.equal(await send(S, "another"), "ok");
});
test("Codex and Copilot: a numbered message is not taken for a dialog, in the input box or above it", async (t) => {
  for (const a of ["codex", "copilot"]) { const S = await codex(t, a), x = "1. Rename the button\n2. Remove the hint 'Esc to cancel'"; assert.equal(await send(S, x), "ok", a); S.h.above = ["\u203a " + x.split("\n").join("\r\n  ")]; S.h.draw(); await sleep(60); assert.equal(await send(S, x), "ok", a); }
});
test("Copilot's permission dialog (captured) holds a message back", async (t) => {
  const S = await codex(t, "copilot"); S.h.dataCb("\x1b[2J\x1b[H" + JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "copilot-term", "permission-screen.json"), "utf8")).slice(-16).join("\r\n")); await sleep(60);
  assert.equal(await send(S, "hello"), "busy"); assert.deepEqual(S.h.written, []);
});
test("a slash command (typeLine) does not answer a dialog that opens before its Enter", async (t) => {
  const S = setup(t); await ready(S);
  setTimeout(() => openDialog(S.h), 200);
  await assert.rejects(S.m.typeLine(S.term.id, "/model sonnet"), (e) => e.code === "busy"); assert.equal(S.h.approved, 0);
});
test("the first message of a new chat that met a dialog is typed again once it is answered", async () => {
  const { createChatStarter } = require("../server/chat-start"); const sent = [], logs = []; let n = 0;
  const terms = { create: () => ({ id: "t1" }), waitReady: async () => { n++; }, submit: async (id, text) => { if (n < 3) throw Object.assign(new Error("a question is open"), { code: "busy" }); sent.push(text); } };
  createChatStarter({ terms, creatable: [], log: (l) => logs.push(l) }).start({ cwd: "/", message: "hello" });
  for (let i = 0; i < 60 && !sent.length; i++) await sleep(50);
  assert.deepEqual(sent, ["hello"]); assert.deepEqual(logs, []);
});

test("a message is known by its id until the turn is cut off: after a turn that ended it is not typed again, after one that was stopped, failed or cleared it is", async (t) => {
  const TEXT = "please run the tests", types = (h) => h.written.filter((w) => w.includes(TEXT)).length;
  for (const [name, cut, again] of [
    ["the turn ended", (S) => S.ev({ hook_event_name: "Stop" }), 1],
    ["nothing happened yet", () => {}, 1],
    ["compacted", (S) => S.ev({ hook_event_name: "SessionStart", source: "compact" }), 1],
    ["arrow keys in the Terminal tab", (S) => S.m.write(S.term.id, "\x1b[A", { person: true }), 1],
    ["Stop", (S) => S.m.interrupt(S.term.id, { person: true, settleMs: 50 }), 2],
    ["Esc in the Terminal tab", (S) => S.m.write(S.term.id, "\x1b", { person: true }), 2],
    ["Ctrl+C in the Terminal tab", (S) => S.m.write(S.term.id, "\x03", { person: true }), 2],
    ["the transcript says it was interrupted", (S) => S.m.settleInterrupted(S.term.id, Date.now() + 5), 2],
    ["the turn failed", (S) => S.ev({ hook_event_name: "StopFailure", error: "rate_limit" }), 2],
    ["the CLI says it was aborted", (S) => S.ev({ hook_event_name: "Abort" }), 2],
    ["/clear", (S) => S.ev({ hook_event_name: "SessionStart", source: "clear" }), 2],
    ["/resume of another conversation", (S) => S.ev({ hook_event_name: "SessionStart", source: "resume", session_id: "11111111-2222-4333-8444-555555555555" }), 2],
    ["the same conversation again", (S) => S.ev({ hook_event_name: "SessionStart", source: "resume" }), 1],
  ]) {
    const S = setup(t); S.h.draw(); S.ev({ hook_event_name: "SessionStart" }); await sleep(200);
    await S.m.submit(S.term.id, TEXT, { mid: "m1" }); await sleep(60); cut(S); await sleep(120); await S.m.submit(S.term.id, TEXT, { mid: "m1" }); assert.equal(types(S.h), again, name);
  }
  const S = setup(t); S.h.draw(); S.ev({ hook_event_name: "SessionStart" }); await sleep(200);
  const going = S.m.submit(S.term.id, TEXT, { mid: "m1" }); await sleep(60); S.m.interrupt(S.term.id, { settleMs: 50 }); await going.catch(() => {}); await sleep(200); await S.m.submit(S.term.id, TEXT, { mid: "m1" }); assert.equal(types(S.h), 2, "stopped while it was being typed");
  const F = setup(t); F.h.draw(); await sleep(60); await F.m.submit(F.term.id, TEXT, { mid: "m1" }); F.ev({ hook_event_name: "SessionStart", source: "resume", session_id: "11111111-2222-4333-8444-555555555555" }); await sleep(120); await F.m.submit(F.term.id, TEXT, { mid: "m1" }); assert.equal(types(F.h), 1, "the CLI's own start");
});
test("a held-back message the person sent by hand is not sent again by its queue, whatever became of its turn", async (t) => {
  for (const [name, after] of [
    ["the turn failed", async (S) => S.ev({ hook_event_name: "StopFailure", error: "rate_limit" })],
    ["Esc", async (S) => { S.m.write(S.term.id, "\x1b", { person: true }); S.ev({ hook_event_name: "Abort" }); }],
    ["Esc for a menu, then a normal end", async (S) => { S.m.write(S.term.id, "\x1b", { person: true }); await sleep(60); S.ev({ hook_event_name: "Stop" }); }],
  ]) {
    const S = setup(t), got = sentTexts(S); await ready(S); await held(S); closeDialog(S.h); await sleep(60); S.m.write(S.term.id, "\r", { person: true }); await sleep(100); assert.deepEqual(got, [MSG], name);
    await after(S); await sleep(120); assert.equal(await send(S), "ok", name); assert.deepEqual(got, [MSG], name);
  }
});

// A long message in a phone-wide terminal: Claude Code's input box scrolls, its upper rule says "↑ 8 more" and the row with the ❯ is above the view (a 2.1.x screen, 47 columns).
const SCROLLED = fs.readFileSync(path.join(__dirname, "fixtures", "v2-term", "screens", "input-box-scrolled-47.txt"), "utf8").split(/\r?\n/).join("\r\n").trimEnd();
const TAIL = ["the old pages, and a short list of the ones", "that can go. Keep the names of the folders", "as they are and tell me before you remove", "anything. Does that sound right to you"];
const LONG = "Please go through the docs folder of this project. " + "Some pages are out of date and a reader cannot tell which ones. ".repeat(5) + "Write down what each page is for, mark " + TAIL.join(" ");
const pastes = (h) => h.written.filter((w) => w.startsWith("\x1b[200~")).length;

test("a scrolled input box (↑ 8 more, no ❯ row in view) is read: the end of the paste shows, so Enter is pressed", async (t) => {
  const { inputBox } = await import("../src/terminals/input.ts");
  assert.equal(inputBox(SCROLLED.split("\r\n")), TAIL.join("").replace(/\s+/g, ""));
  const S = setup(t); await ready(S);
  S.h.onPaste = () => { S.h.screen = SCROLLED; };
  S.h.onSubmit = (p) => { S.h.screen = null; S.h.draw(); S.ev({ hook_event_name: "UserPromptSubmit", prompt: p }); };
  await S.m.submit(S.term.id, LONG);
  assert.equal(enters(S.h), 1, "Enter once: " + S.logs.join("\n")); assert.equal(S.h.box, ""); assert.equal(pastes(S.h), 1);
  assert.match(S.logs.join("\n"), /paste on screen after \d+ ms, pressing Enter/);
});

test("the person presses Enter on the paste in the Terminal tab while Byx still looks for it: it went, Byx presses nothing and does not type it again; after Stop the same id is typed again", async (t) => {
  const S = setup(t, {}, { pasteWaitMs: 3000 }); await ready(S);
  S.h.onPaste = () => { S.h.screen = "a screen Byx cannot read a box on"; setTimeout(() => S.m.write(S.term.id, "\r", { person: true }), 150); };      // (the fake sends what its box holds and says UserPromptSubmit)
  await S.m.submit(S.term.id, LONG, { mid: "first" });
  assert.equal(enters(S.h), 1, "the person's Enter, none of Byx's"); assert.equal(pastes(S.h), 1, "pasted once");
  assert.match(S.logs.join("\n"), /the paste was sent from the Terminal tab/);
  assert.equal(S.m.known(S.term.id, "first"), true, "the id is known: it went in");
  S.h.onPaste = null; S.h.screen = null; S.h.draw(); await sleep(60);
  await S.m.submit(S.term.id, LONG, { mid: "first" }); assert.equal(pastes(S.h), 1, "tried again under its id: not typed");
  S.m.interrupt(S.term.id, { person: true, settleMs: 50 }); await sleep(120);
  await S.m.submit(S.term.id, LONG, { mid: "first" }); assert.equal(pastes(S.h), 2, "after Stop the id is forgotten: typed again"); assert.equal(enters(S.h), 2);
});

test("a prompt with the paste's words and no key of the person's since the paste is not taken for their Enter: the message is handed back, not reported as sent", async (t) => {
  const S = setup(t, {}, { pasteWaitMs: 600 }); await ready(S);
  S.h.onPaste = () => { S.h.screen = "a screen Byx cannot read a box on"; setTimeout(() => S.ev({ hook_event_name: "UserPromptSubmit", prompt: LONG }), 100); };
  await assert.rejects(S.m.submit(S.term.id, LONG, { mid: "first" }), (e) => e.code === "busy");
  assert.doesNotMatch(S.logs.join("\n"), /sent from the Terminal tab/);
});

test("the same words sent twice on purpose both go: an earlier prompt with these words does not end the wait, whenever its event is read", async (t) => {
  const TEXT = "please run the tests and tell me what failed", say = (S, at) => S.ev({ hook_event_name: "UserPromptSubmit", prompt: TEXT, ...(at ? { t: at } : {}) });
  for (const [name, late] of [
    ["the first one's event is read late, with its own earlier time", (S) => { S.h.onPaste = () => say(S, Date.now() - 4000); }],
    ["a prompt with these words comes while the paste is in the box", (S) => { S.h.onPaste = () => setTimeout(() => say(S), 20); }],
    ["the first one's event comes late, after the second paste was written and before it is drawn", (S) => { const iv = setInterval(() => { if (pastes(S.h) === 2) { clearInterval(iv); say(S); } }, 5); }],
  ]) {
    const S = setup(t, { pasteMs: 250 }), got = sentTexts(S); await ready(S);
    await S.m.submit(S.term.id, TEXT, { mid: "a" }); await sleep(60); S.ev({ hook_event_name: "Stop" }); await sleep(120); assert.deepEqual(got, [TEXT], name);
    late(S);
    await S.m.submit(S.term.id, TEXT, { mid: "b" });
    assert.equal(enters(S.h), 2, name + ": Enter for each"); assert.deepEqual(got, [TEXT, TEXT], name); assert.doesNotMatch(S.logs.join("\n"), /sent from the Terminal tab/, name);
  }
});

test("the end of Byx's text in the box is Byx's own only when the box is scrolled: in a plain box it is what the person made of it, and it is never wiped", async (t) => {
  const end = TAIL.slice(-2).join(" ");
  const P = setup(t), gotP = sentTexts(P); await ready(P); await held(P, LONG); P.h.box = end; closeDialog(P.h); await sleep(80); const n = P.h.written.length;
  assert.equal(await send(P, LONG), "busy"); assert.equal(P.h.box, end); assert.equal(P.h.written.length, n, "nothing typed, nothing cleared"); assert.deepEqual(gotP, []);

  const S = setup(t), got = sentTexts(S); await ready(S); await held(S, LONG); closeDialog(S.h);
  const write = S.h.p.write; S.h.p.write = (d) => { if (d === "\x15" && S.h.screen != null) { S.h.written.push(d); S.h.box = ""; S.h.screen = null; S.h.draw(); } else write(d); };      // (the fake clears nothing while a screen is set)
  S.h.screen = SCROLLED; S.h.draw(); await sleep(80);
  assert.equal(await send(S, LONG), "ok", S.logs.join("\n")); assert.ok(S.h.written.includes("\x15"), "the scrolled box held Byx's own text: cleared"); assert.deepEqual(got, [LONG]);
});

test("a scrolled box after a key of the person's: its rows out of view cannot be read, so the text is theirs and is not wiped; what the Terminal tab sends by itself is not a key", async (t) => {
  const scrolledLeft = async () => {
    const S = setup(t), got = sentTexts(S); await ready(S); await held(S, LONG); closeDialog(S.h);
    const write = S.h.p.write; S.h.p.write = (d) => { if (d === "\x15" && S.h.screen != null) { S.h.written.push(d); S.h.box = ""; S.h.screen = null; S.h.draw(); } else write(d); };
    S.h.screen = SCROLLED; S.h.draw(); await sleep(80);
    return { S, got };
  };
  const A = await scrolledLeft(); A.S.m.write(A.S.term.id, "\x1b[D", { person: true }); await sleep(30);      // an arrow key: the person is in the box
  assert.equal(await send(A.S, LONG), "busy"); assert.ok(!A.S.h.written.includes("\x15"), "nothing cleared"); assert.deepEqual(A.got, []);

  const B = await scrolledLeft(), was = B.S.m.get(B.S.term.id).lastInputAt || 0;
  for (const auto of ["\x1b[I", "\x1b[O", "\x1b[12;40R", "\x1b[?1;2c", "\x1b]11;rgb:0000/0000/0000\x07"]) B.S.m.write(B.S.term.id, auto, { person: true });      // focus in and out, a cursor report, a device report, a colour answer
  assert.equal(B.S.m.get(B.S.term.id).lastInputAt || 0, was, "the view's own replies are not the person's keys");
  assert.equal(await send(B.S, LONG), "ok", B.S.logs.join("\n")); assert.ok(B.S.h.written.includes("\x15")); assert.deepEqual(B.got, [LONG]);
});

test("a paste that shows scrolled right after a key of the person's is not sent: what they typed may be in the rows out of view", async (t) => {
  const S = setup(t, {}, { pasteWaitMs: 4000 }); await ready(S);
  S.h.onPaste = () => { S.h.screen = SCROLLED; };
  S.m.write(S.term.id, "\x1b[D", { person: true });
  await assert.rejects(S.m.submit(S.term.id, LONG), (e) => e.code === "busy"); assert.equal(enters(S.h), 0);
});

test("isLeft: the end or a part of Byx's text counts only with the tail flag (a scrolled box, no key since), by its words or as the screen shows it", async () => {
  const { isLeft } = await import("../src/terminals/input.ts");
  const flat = (x) => x.replace(/\s+/g, ""), typed = "deploy with the key sk-live-1234567890 and then run the long check of every page", shown = typed.replace("sk-live-1234567890", "••••••••");
  const l = { mid: "m", typed, text: flat(typed), raw: flat(shown), head: flat(typed).slice(0, 12), seen: true, at: 1 };
  const end = flat("run the long check of every page"), masked = flat("the key •••••••• and then run the long check of every page"), part = flat("then run the long check");
  assert.equal(isLeft(end, l, true), true); assert.equal(isLeft(end, l, false), false, "not scrolled, or a key since: the person's");
  assert.equal(isLeft(end, { ...l, shown: end, part: true }, false), false, "also when that end is what the box showed before"); assert.equal(isLeft(end, { ...l, shown: end, part: true }, true), true);
  assert.equal(isLeft(end.slice(0, 14), { ...l, cut: true, shown: end, part: true }, false), false, "nor the start of that end, while it is being cleared");
  assert.equal(isLeft("[Video#1]", { ...l, shown: "[Video#1]" }, false), true, "a form of Claude Code's own is Byx's");
  assert.equal(isLeft(masked, l, true), true, "a masked value in the visible end"); assert.equal(isLeft(masked, l, false), false);
  assert.equal(isLeft(flat("every page"), l, true), false, "under 12 characters proves nothing");
  assert.equal(isLeft(part, l, true), false, "a part counts only while Byx clears it"); assert.equal(isLeft(part, { ...l, cut: true }, true), true); assert.equal(isLeft(part, { ...l, cut: true }, false), false);
  assert.equal(isLeft(flat("the key •••••••• and then"), { ...l, cut: true }, true), true); assert.equal(isLeft(flat(typed), l, false), true, "the whole text is Byx's own either way");
});

test("a key during the paste holds the message back; the retry does not clear the scrolled box: what the person typed may be in the rows out of view", async (t) => {
  const S = setup(t, {}, { pasteWaitMs: 4000 }), got = sentTexts(S); await ready(S);
  S.h.onPaste = () => { S.h.screen = SCROLLED; };
  S.m.write(S.term.id, "\x1b[D", { person: true });
  assert.equal(await send(S, LONG), "busy"); await sleep(1200);      // (well past the moment the message was held back)
  assert.equal(await send(S, LONG), "busy", "the retry waits too"); assert.ok(!S.h.written.includes("\x15"), "the box is not cleared"); assert.deepEqual(got, []); assert.equal(enters(S.h), 0);
});

test("a question that opens after the paste showed in a scrolled box: the retry clears it only while the person has pressed no key", async (t) => {
  for (const key of [true, false]) {
    const S = setup(t, {}, { pasteWaitMs: 6000, pasteQuietMs: 2000 }), got = sentTexts(S); await ready(S);
    S.h.onPaste = () => { S.h.screen = SCROLLED; setTimeout(() => openDialog(S.h), 300); };
    assert.equal(await send(S, LONG), "busy"); S.h.onPaste = null; assert.ok(S.m.get(S.term.id).left.shown, "the visible end was seen before the question");
    closeDialog(S.h); S.h.screen = SCROLLED; S.h.draw(); await sleep(80);
    const write = S.h.p.write; S.h.p.write = (d) => { if (d === "\x15" && S.h.screen != null) { S.h.written.push(d); S.h.box = ""; S.h.screen = null; S.h.onPaste = null; S.h.draw(); } else write(d); };
    if (key) { S.m.write(S.term.id, "\x1b[H", { person: true }); await sleep(30); }      // Home: the person edits rows that are out of view, the visible end stays the same
    assert.equal(await send(S, LONG), key ? "busy" : "ok", S.logs.join("\n")); assert.equal(S.h.written.includes("\x15"), !key); assert.deepEqual(got, key ? [] : [LONG]);
  }
});

test("pictures in a scrolled box: a start the person trimmed away is their edit and is not wiped; with no key pressed the box is cleared to the end and the message goes once", async (t) => {
  const END = ["[Image #5] [Image #6]", ...TAIL.slice(1)], PICS = SCROLLED.replace(TAIL[0], END[0]); assert.notEqual(PICS, SCROLLED);
  for (const key of [true, false]) {
    const S = setup(t, {}, { pasteWaitMs: 6000, pasteQuietMs: 2000 }), got = sentTexts(S); await ready(S);
    S.h.onPaste = () => { S.h.screen = PICS; setTimeout(() => openDialog(S.h), 300); };
    assert.equal(await send(S, LONG), "busy"); S.h.onPaste = null; closeDialog(S.h);
    if (key) { S.m.write(S.term.id, "\x1b[3~", { person: true }); S.h.box = END.join("\n"); S.h.draw(); }      // the start is deleted: the box is no longer scrolled
    else { S.h.screen = PICS; S.h.draw(); }
    await sleep(80);
    const write = S.h.p.write; S.h.p.write = (d) => { if (d === "\x15" && S.h.screen != null) { S.h.written.push(d); S.h.box = END.slice(0, 3).join("\n"); S.h.screen = null; S.h.draw(); } else write(d); };      // one row less: the rest fits the box
    assert.equal(await send(S, LONG), key ? "busy" : "ok", S.logs.join("\n")); assert.equal(S.h.written.includes("\x15"), !key); assert.deepEqual(got, key ? [] : [LONG]);
    if (key) assert.equal(S.h.box, END.join("\n"));
  }
});

test("what is left of Byx's text while it is being cleared: other text is not wiped after a Stop, behind a prompt that Stop put back, or on a later try", async (t) => {
  const swap = (S, box) => { const write = S.h.p.write; S.h.p.write = (d) => { if (d === "\x15" && S.h.screen != null) { S.h.written.push(d); S.h.box = box; S.h.screen = null; S.h.draw(); } else write(d); }; }, cuts = (S) => S.h.written.filter((w) => w === "\x15").length;
  // a prompt that Stop put back in front of words that were there before the Stop
  const A = setup(t), gotA = sentTexts(A); await ready(A); assert.equal(await send(A, LONG), "ok"); await sleep(80); A.m.interrupt(A.term.id, { person: true, settleMs: 50 }); await sleep(120);
  A.h.box = LONG; A.h.screen = SCROLLED; A.h.draw(); await sleep(80); swap(A, "my own half written words");
  assert.equal(await send(A, "next"), "busy"); assert.equal(A.h.box, "my own half written words"); assert.equal(cuts(A), 1); assert.deepEqual(gotA, [LONG]);
  // a held-back message, then a Stop that put other text above it
  const B = setup(t), gotB = sentTexts(B); await ready(B); await held(B, LONG); closeDialog(B.h); B.m.interrupt(B.term.id, { settleMs: 50 }); await sleep(120);
  B.h.screen = SCROLLED; B.h.draw(); await sleep(80); swap(B, "a message of mine that was waiting");
  assert.equal(await send(B, LONG), "busy"); assert.equal(B.h.box, "a message of mine that was waiting"); assert.equal(cuts(B), 1); assert.deepEqual(gotB, []);
  // half cleared on an earlier try, then other text without a key (an editor's file mention)
  const C = setup(t), gotC = sentTexts(C); await ready(C); await held(C, LONG); closeDialog(C.h); C.m.get(C.term.id).left.cut = true; C.h.box = "@src/other-file.js"; C.h.draw(); await sleep(80);
  assert.equal(await send(C, LONG), "busy"); assert.equal(C.h.box, "@src/other-file.js"); assert.equal(cuts(C), 0); assert.deepEqual(gotC, []);
});

test("Stop puts the prompt back into a scrolled box and the person presses a key there: the next message does not clear it", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S);
  assert.equal(await send(S, LONG), "ok"); await sleep(80); assert.deepEqual(got, [LONG]);
  S.m.interrupt(S.term.id, { person: true, settleMs: 50 }); await sleep(120);
  S.h.box = LONG; S.h.screen = SCROLLED; S.h.draw(); await sleep(80);      // Esc put the stopped prompt back; it is taller than the box
  S.m.write(S.term.id, "\x1b[D", { person: true }); await sleep(60);      // the person is in it
  const n = S.h.written.filter((w) => w === "\x15").length;
  assert.equal(await send(S, "and now something else"), "busy"); assert.equal(S.h.written.filter((w) => w === "\x15").length, n, "the box is not cleared"); assert.equal(got.length, 1);
});

test("Stop puts the prompt back into a scrolled box and no key is pressed: it is Byx's own, cleared, and the next message goes", async (t) => {
  const S = setup(t), got = sentTexts(S); await ready(S);
  assert.equal(await send(S, LONG), "ok"); await sleep(80);
  S.m.interrupt(S.term.id, { person: true, settleMs: 50 }); await sleep(120);
  const write = S.h.p.write; S.h.p.write = (d) => { if (d === "\x15" && S.h.screen != null) { S.h.written.push(d); S.h.box = ""; S.h.screen = null; S.h.draw(); } else write(d); };
  S.h.box = LONG; S.h.screen = SCROLLED; S.h.draw(); await sleep(80);
  assert.equal(await send(S, "and now something else"), "ok", S.logs.join("\n")); assert.deepEqual(got, [LONG, "and now something else"]);
});

// The person's own Enter during the wait for a paste (sendPrompt) needs every one of: a prompt that went in since, its time after the paste, the paste's words, a box without the paste, a key of theirs.
test("the person's own Enter is not assumed when one of its signs is missing: an earlier time, other words, no new prompt, or a box that still holds the paste", async (t) => {
  const blind = (S, then) => { S.h.onPaste = () => { S.h.screen = "a screen Byx cannot read a box on"; S.m.write(S.term.id, "\x1b[D", { person: true }); setTimeout(then, 100); }; };      // (a key of the person's since the paste: that sign is there in every case)
  const notTaken = (S) => assert.doesNotMatch(S.logs.join("\n"), /sent from the Terminal tab/);

  const A = setup(t, {}, { pasteWaitMs: 600 }); await ready(A);
  blind(A, () => A.ev({ hook_event_name: "UserPromptSubmit", prompt: LONG, t: Date.now() - 5000 }));
  assert.equal(await send(A, LONG), "busy", "a prompt from before the paste"); notTaken(A);

  const B = setup(t, {}, { pasteWaitMs: 600 }); await ready(B);
  blind(B, () => B.ev({ hook_event_name: "UserPromptSubmit", prompt: "something else the person asked meanwhile" }));
  assert.equal(await send(B, LONG), "busy", "other words"); notTaken(B);

  const C = setup(t, {}, { pasteWaitMs: 600 }); await ready(C);
  C.ev({ hook_event_name: "UserPromptSubmit", prompt: LONG, t: Date.now() + 60000 }); await sleep(80); C.ev({ hook_event_name: "Stop" }); await sleep(80);      // an earlier prompt with these words, its clock ahead
  assert.ok(C.term.lastTyped.at > Date.now() + 30000); blind(C, () => {});
  assert.equal(await send(C, LONG), "busy", "no prompt went in since the paste"); notTaken(C);

  const D = setup(t, {}, { pasteQuietMs: 500 }), got = sentTexts(D); await ready(D);      // (Byx looks at the drawn paste for half a second before its Enter)
  D.h.onPaste = () => setTimeout(() => { D.m.write(D.term.id, "\x1b[D", { person: true }); D.ev({ hook_event_name: "UserPromptSubmit", prompt: "hello there, a short one" }); }, 120);
  assert.equal(await send(D, "hello there, a short one"), "ok"); notTaken(D); assert.equal(enters(D.h), 1, "the paste is still in the box: Byx sends it"); assert.deepEqual(got, ["hello there, a short one"]);
});

test("the time a prompt went in is the event's own, for Claude Code's hook and for the text a Codex turn began with", async (t) => {
  const S = setup(t); await ready(S);
  S.ev({ hook_event_name: "UserPromptSubmit", prompt: "first words", t: 1234567 }); await sleep(80);
  assert.equal(S.term.lastTyped.typed, "first words"); assert.equal(S.term.lastTyped.at, 1234567);
  S.ev({ hook_event_name: "PromptText", prompt: "second words", t: 7654321 }); await sleep(80);
  assert.equal(S.term.lastTyped.typed, "second words"); assert.equal(S.term.lastTyped.at, 7654321);
});

test("a paste that was given up on and shows late in a scrolled box: Byx's own while no key was pressed since it began, the person's after one", async (t) => {
  const flat = LONG.replace(/\s+/g, ""), late = (at) => ({ mid: "m", typed: LONG, text: flat, raw: flat, head: flat.slice(0, 12), seen: false, at });
  const S = setup(t); await ready(S); S.h.box = LONG; S.h.screen = SCROLLED; S.h.draw(); await sleep(80);
  S.term.left = null; S.term.late = late(Date.now() - 500);
  assert.equal(S.m.blocked(S.term.id), "", "no key since: it is the paste, late"); assert.equal(S.term.left.restored, true); assert.equal(S.term.late, null);

  const K = setup(t); await ready(K); K.h.box = LONG; K.h.screen = SCROLLED; K.h.draw(); await sleep(80);
  K.term.left = null; K.term.late = late(Date.now() - 500); K.m.write(K.term.id, "\x1b[D", { person: true });
  assert.match(K.m.blocked(K.term.id), /unsent text/, "a key since: the person's text"); assert.equal(K.term.left, null); assert.ok(K.term.late);

  const N = setup(t); await ready(N); N.h.box = LONG; N.h.screen = SCROLLED; N.h.draw(); await sleep(80);
  N.term.left = null; N.term.late = late(0);
  assert.match(N.m.blocked(N.term.id), /unsent text/, "no time known: in doubt it is not Byx's to clear");
});

// Stop with Claude Code's queue, through the real input code and the real bridge. The fake TUI shows its queue as Claude Code does: the dim hint in an empty box,
// and Up takes the queued texts back into the box.
async function withQueue(t) {
  const B = require("../v2/terminal-bridge"), A = require("../v2/attachments");
  const S = setup(t, { spin: true }, { pasteWaitMs: 5000 }), { h, term, ev, m } = S;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-q-")), transcript = path.join(dir, "session.jsonl");
  fs.writeFileSync(transcript, "");
  const line = (o) => fs.appendFileSync(transcript, JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + "\n");
  h.draw(); ev({ hook_event_name: "SessionStart", transcript_path: transcript }); await sleep(200);
  const queued = [];
  h.onSubmit = (p) => { queued.push(p); h.hint = "\x1b[2mPress up to edit queued messages\x1b[0m"; h.draw(); line({ type: "queue-operation", operation: "enqueue", content: p }); };
  const write = h.p.write;
  h.p.write = (d) => { write(d); if (d === "\x1b[A" && queued.length) { h.box = queued.splice(0).join("\n"); h.hint = ""; h.draw(); line({ type: "queue-operation", operation: "popAll" }); } };
  ev({ hook_event_name: "UserPromptSubmit", prompt: "start the work", transcript_path: transcript }); await sleep(100);
  const store = A.createStore({ file: path.join(dir, "attachments.json") });
  const bridge = B.createBridge({ terms: m, dataDir: dir, home: dir, projScan: () => [], attachments: store, accounts: ["spare"], pollMs: 30, interruptMs: 50, noteDelayMs: 1, typingQuietMs: 1, log: () => {} });
  t.after(() => bridge.stop());
  const got = []; let seq = 0;
  const call = (msg) => new Promise((ok) => { const rid = "r" + ++seq; bridge.handleWs({ ...msg, rid }, { reply: (a) => { got.push(a); if (a.rid === rid) ok(a); } }); });
  bridge.start(); bridge.handleWs({ type: "v2_term_open", id: term.id }, { reply: (a) => got.push(a) });
  const queue = () => got.filter((x) => x.queue).at(-1)?.queue || { waiting: [], returned: 0 };
  const attach = () => { const r = store.setItem("chat:" + term.id, "skill", "ui-check", "on"); bridge.attachmentsChanged(r.before, r.after); };
  return { ...S, call, queue, attach, send: (text) => call({ type: "v2_term_send", id: term.id, mid: "m-" + ++seq, text }) };
}
const soon = async (cond, ms = 4000) => { const end = Date.now() + ms; while (Date.now() < end) { if (cond()) return true; await sleep(20); } return cond(); };

test("Stop while a message is being typed: Enter is never pressed, the pasted text is taken out, and it is not sent and returned both", async (t) => {
  const S = await withQueue(t);
  const sending = S.send("do not send this one");
  assert.ok(await soon(() => S.h.box === "do not send this one"));
  await S.call({ type: "v2_term_interrupt", id: S.term.id });
  const a = await sending;
  assert.equal(a.type, "v2_term_error"); assert.equal(a.code, "failed");
  assert.equal(enters(S.h), 0); assert.ok(await soon(() => S.h.box === ""), "cleared: " + S.h.box);
  await sleep(200); assert.deepEqual(S.queue(), { waiting: [], returned: 0 });
});

test("Stop takes the queue out with Up before Esc, returns it, and no attachment note starts a turn until the person sends", async (t) => {
  const S = await withQueue(t);
  await S.send("first queued message"); await S.send("second queued message");
  assert.ok(await soon(() => S.queue().waiting.length === 2));
  S.attach();
  await S.call({ type: "v2_term_interrupt", id: S.term.id });
  assert.ok(await soon(() => S.queue().returned === 2), JSON.stringify(S.queue()));
  const esc = S.h.written.indexOf("\x1b");
  assert.ok(S.h.written.indexOf("\x1b[A") >= 0 && S.h.written.indexOf("\x1b[A") < esc, "Up first");
  await sleep(500);      // idle, the note owed
  assert.deepEqual(S.h.written.slice(esc + 1), [], "nothing is written after the Esc");
  const sent = await S.send("now go on");
  const later = S.h.written.slice(esc + 1);
  assert.ok(later.includes("\x15"), "Byx's own text is cleared");
  assert.match(later.find((w) => w.startsWith("\x1b[200~")), /\[Byx note\][^]*now go on/);
});

test("Up is pressed only when the box itself says there is a queue: the same words in the chat above do not count", async (t) => {
  const S = await withQueue(t);
  S.h.screen = "Press up to edit queued messages\r\n\r\n" + RULE + "\r\n\u276f \r\n" + RULE; S.h.draw(); await sleep(150);
  assert.equal(S.m.takeQueue(S.term.id), null);
});

test("Stop with an attachment note on one of the waiting messages: all come back, the box is Byx's own to clear, and the next message goes", async (t) => {
  for (const noteFirst of [false, true]) {
    const S = await withQueue(t);
    if (noteFirst) S.attach();
    await S.send("first queued message"); if (!noteFirst) S.attach(); await S.send("second queued message");
    assert.ok(await soon(() => S.queue().waiting.length === 2));
    await S.call({ type: "v2_term_interrupt", id: S.term.id });
    assert.ok(await soon(() => S.queue().returned === 2), JSON.stringify(S.queue()));
    assert.match(S.h.box, /\[Byx note\]/);
    const back = await S.call({ type: "v2_term_returned", id: S.term.id }); assert.deepEqual(back.returned.map((m) => [m.text, m.note]), [["first queued message", ""], ["second queued message", ""]]);
    await S.call({ type: "v2_term_returned", id: S.term.id, done: back.returned.map((m) => m.key) });
    const next = await S.send("now go on"); assert.equal(next.type, "v2_term_ack", next.error + " box " + S.h.box);
    assert.match(S.h.written.findLast((w) => w.startsWith("\x1b[200~")), /^\x1b\[200~\[Byx note\][^]*now go on/, "the note goes with the next message, and nothing else does");
  }
});

test("Stop on two devices at once, and once more right after: one Up", async (t) => {
  const S = await withQueue(t), stop = () => S.call({ type: "v2_term_interrupt", id: S.term.id }), ups = () => S.h.written.filter((w) => w === "\x1b[A").length;
  await S.send("first queued message"); assert.ok(await soon(() => S.queue().waiting.length === 1));
  const both = await Promise.all([stop(), stop()]); assert.deepEqual(both.map((a) => a.type), ["v2_term_ack", "v2_term_ack"]);
  assert.equal(ups(), 1); assert.equal(S.h.written.filter((w) => w === "\x1b").length, 1);
  S.h.box = ""; S.h.hint = "\x1b[2mPress up to edit queued messages\x1b[0m"; S.h.draw(); await sleep(100); await stop(); assert.equal(ups(), 1);
});

test("a message sent before Claude Code has said that the turn began is kept too: Stop brings it back with the others, and the next one goes", async (t) => {
  const S = await withQueue(t), queueUp = S.h.onSubmit;
  S.ev({ hook_event_name: "Stop" }); assert.ok(await soon(() => S.m.info(S.term).status === "idle"));
  S.h.onSubmit = () => {};      // it runs, but its hook is late
  await S.send("start the long work");
  S.h.onSubmit = queueUp; await S.send("second one, sent at once"); await S.send("third one, right after");
  assert.ok(await soon(() => S.queue().waiting.length === 2), JSON.stringify(S.queue()));
  await S.call({ type: "v2_term_interrupt", id: S.term.id });
  assert.ok(await soon(() => S.queue().returned === 2), JSON.stringify(S.queue()));
  assert.equal((await S.send("now go on")).type, "v2_term_ack");
});

// an idle chat whose session file is written by hand
async function idleQueue(t) {
  const S = await withQueue(t); S.ev({ hook_event_name: "Stop" }); assert.ok(await soon(() => S.m.info(S.term).status === "idle"));
  const line = (o) => fs.appendFileSync(S.term.transcript, JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + "\n");
  return { ...S, line, prompt: (content) => line({ type: "user", uuid: "p-" + Math.random(), promptSource: "typed", message: { role: "user", content } }) };
}

test("the same words twice in an idle chat: the first one's late line is not taken for the second, which is typed when it is tried again", async (t) => {
  const S = await idleQueue(t), queueUp = S.h.onSubmit, typed = () => S.h.written.filter((w) => w === "\r").length;
  S.h.onSubmit = () => {}; await S.send("yes, go on"); assert.equal(typed(), 1);
  const again = () => S.call({ type: "v2_term_send", id: S.term.id, mid: "second", text: "yes, go on" });
  // the first one's line and a question come while the second is in the box, before its Enter
  S.h.onPaste = () => { S.prompt("yes, go on"); S.ev({ hook_event_name: "Notification", notification_type: "permission_prompt", message: "Claude needs your permission" }); };
  assert.equal((await again()).code, "busy"); assert.equal(typed(), 1);
  assert.ok(await soon(() => S.term.owed.length === 0), "the line was the first one's");
  S.h.onPaste = null; S.h.onSubmit = queueUp; S.ev({ hook_event_name: "UserPromptSubmit", prompt: "yes, go on" }); await sleep(100);
  const second = await again(); assert.equal(second.type, "v2_term_ack", second.error); assert.equal(typed(), 2);
  assert.ok(await soon(() => S.queue().waiting.length === 1)); assert.deepEqual(S.term.owed, []);
});

test("two ! commands in an idle chat: no turn starts, so the second is not kept as waiting", async (t) => {
  const S = await idleQueue(t);
  S.h.onSubmit = (p) => S.line({ type: "user", uuid: "b-" + p, message: { role: "user", content: "<bash-input>" + p.replace(/^!/, "") + "</bash-input>" } });
  for (const c of ["!ls", "!pwd"]) { assert.equal((await S.send(c)).type, "v2_term_ack"); assert.deepEqual(S.queue(), { waiting: [], returned: 0 }); }
  assert.ok(await soon(() => S.term.owed.length === 0)); assert.equal(S.term.sentAt || 0, 0);
});

test("messages Claude had taken and a Stop put back together: known as Byx's own, so the next message goes; two Stops at once press Esc once", async (t) => {
  const S = await withQueue(t), line = (o) => fs.appendFileSync(S.term.transcript, JSON.stringify({ timestamp: new Date().toISOString(), ...o }) + "\n");
  for (const text of ["say the first word", "say the second word"]) { await S.send(text); line({ type: "attachment", uuid: "a-" + text, attachment: { type: "queued_command", commandMode: "prompt", prompt: text, origin: { kind: "human" } } }); line({ type: "queue-operation", operation: "remove", content: text }); }
  assert.ok(await soon(() => S.queue().waiting.length === 0)); S.h.hint = ""; S.h.draw(); await sleep(100);
  const stop = () => S.call({ type: "v2_term_interrupt", id: S.term.id }); await Promise.all([stop(), stop()]);
  assert.equal(S.h.written.filter((w) => w === "\x1b").length, 1);
  S.h.box = "say the second word\nsay the first word"; S.h.draw(); await sleep(100);
  const next = await S.send("now go on"); assert.equal(next.type, "v2_term_ack", next.error); assert.equal(S.queue().returned, 0);
  // the person's own words among them are never cleared
  await stop(); await sleep(1100); S.h.box = "say the first word, please"; S.h.draw(); await sleep(100);
  assert.match((await S.send("another")).error, /unsent text/); assert.equal(S.h.box, "say the first word, please");
});

// A held-back message the person then sends by hand: it must never be typed a second time. The person's keys go through write(..., { person: true }), as from the Terminal tab.
const press = (S, key = "\r") => S.m.write(S.term.id, key, { person: true });
// The next Enter is taken by the program at once, and its hook comes lateMs later. drawn: false leaves the old text on the screen until something else redraws it.
const lateEnter = (S, { drawn = true, lateMs = 500 } = {}) => {
  const write = S.h.p.write;
  S.h.p.write = (d) => { if (d !== "\r") return write(d); S.h.p.write = write; S.h.written.push(d); const p = S.h.box; S.h.box = ""; if (drawn) S.h.draw(); setTimeout(() => S.h.onSubmit(p), lateMs); };
};
const leftInBox = async (t) => { const S = setup(t), got = sentTexts(S); await ready(S); await held(S); closeDialog(S.h); assert.ok(await soon(() => S.term.screen.lines().some((l) => l.includes("please run the tests"))), "the left text is drawn"); await sleep(100); return { ...S, got }; };
const ctrlU = (h) => h.written.filter((w) => w === "\x15").length;

test("the retry itself reads the event of the Enter pressed by hand: the message does not go again, and no new turn is noted", async (t) => {
  const S = await leftInBox(t);
  press(S); assert.equal(await send(S), "ok");
  assert.deepEqual(S.got, [MSG]); assert.equal(pastes(S.h), 1);
  assert.ok(!S.term.sentAt, "the retry typed nothing, so it started no turn");
});

test("the Enter pressed by hand is not drawn yet when the message is tried again: Ctrl+U empties the box, and the message still goes only once", async (t) => {
  const S = await leftInBox(t);
  lateEnter(S, { drawn: false }); press(S);
  assert.equal(await send(S), "ok");
  assert.ok(ctrlU(S.h) > 0, "the retry did see its own text and cleared it");
  assert.deepEqual(S.got, [MSG]); assert.equal(pastes(S.h), 1);
});

test("the event of the Enter pressed by hand comes late: busy first, then ok, sent once", async (t) => {
  const S = await leftInBox(t);
  lateEnter(S); press(S); await sleep(60);
  assert.equal(await send(S), "busy"); await sleep(700);
  assert.equal(await send(S), "ok"); assert.deepEqual(S.got, [MSG]); assert.equal(pastes(S.h), 1);
});

test("an undrawn Enter while another message is being sent: the new one is typed once, and the held-back one is known to have gone", async (t) => {
  const S = await leftInBox(t);
  lateEnter(S, { drawn: false }); press(S);
  assert.equal(await send(S, "another one"), "ok"); assert.equal(await send(S), "ok");
  assert.deepEqual(S.got, [MSG, "another one"]); assert.equal(pastes(S.h), 2);
});

test("the late event of another prompt does not end the wait for the held-back message's own", async (t) => {
  const S = await leftInBox(t);
  lateEnter(S, { drawn: false, lateMs: 900 }); press(S); const sending = send(S);
  assert.ok(await soon(() => ctrlU(S.h) > 0), "cleared"); S.ev({ hook_event_name: "UserPromptSubmit", prompt: "something sent before" });
  assert.equal(await sending, "ok"); assert.deepEqual(S.got, [MSG]); assert.equal(pastes(S.h), 1);
});

test("text deleted by hand, with no event: the message is not lost, it goes once on a later try", async (t) => {
  const S = await leftInBox(t);
  S.m.blocked(S.term.id);      // (Byx has seen its text in the box)
  S.h.box = ""; press(S, "\x1b[3~"); S.h.draw(); await sleep(60);
  const seen = []; for (let i = 0; i < 60 && seen.at(-1) !== "ok"; i++) { seen.push(await send(S)); await sleep(200); }
  assert.deepEqual([...new Set(seen)], ["busy", "unsure", "ok"]); assert.equal(seen.filter((x) => x === "unsure").length, 1); assert.deepEqual(S.got, [MSG]);
});

test("Byx's own clearing: with an old key it types at once; with a recent key and no event it types once the wait is over", async (t) => {
  const old = await leftInBox(t);
  old.term.lastInputAt = Date.now() - 60000;
  let from = Date.now(); assert.equal(await send(old), "ok"); assert.ok(Date.now() - from < 3000, "no added wait: " + (Date.now() - from) + " ms"); assert.deepEqual(old.got, [MSG]);
  const recent = await leftInBox(t);
  press(recent, "\x1b[C"); from = Date.now(); assert.equal(await send(recent), "ok");
  const took = Date.now() - from; assert.ok(took >= 2500 && took < 12000, "waited for the event, but not for ever: " + took + " ms");
  assert.deepEqual(recent.got, [MSG]); assert.equal(pastes(recent.h), 2);
});

for (const [name, act, want] of [
  ["a Stop", (S) => S.m.stopping(S.term.id), "stopped"],
  ["a question that opens", (S) => openDialog(S.h), "busy"],
  ["text that appears in the box", (S) => { S.h.box = "my own words"; S.h.draw(); }, "busy"],
  ["a program that ends", (S) => S.h.p.kill(), "exited"],
]) test("the wait after Byx's own clearing is ended by " + name + ": nothing is typed", async (t) => {
  const S = await leftInBox(t);
  press(S, "\x1b[C"); const sending = send(S);
  assert.ok(await soon(() => ctrlU(S.h) > 0 && S.h.box === ""), "cleared"); await sleep(150);
  const n = S.h.written.length; act(S);
  assert.equal(await sending, want); const after = Date.now() - S.term.lastInputAt; assert.ok(after < 3000, "before the wait was over: " + after + " ms after the key");
  assert.equal(pastes(S.h), 1); assert.deepEqual(S.h.written.slice(n), [], "nothing typed, nothing cleared"); assert.deepEqual(S.got, []);
});

test("Copilot: the retry itself reads the event of a left text sent by hand: it does not go again", async (t) => {
  const S = await codex(t, "copilot"), lines = [], got = []; S.term.cop = { loginChk: -1, tail: { read: () => ({ lines: lines.splice(0) }) }, tr: require("../server/copilot-events").createTranslator() };
  S.h.onSubmit = (p) => { got.push(p); lines.push(JSON.stringify({ type: "user.message", timestamp: new Date().toISOString(), data: { content: p, messageId: "m" } })); };
  S.h.onPaste = () => { S.h.dialog = true; }; assert.equal(await send(S, "fix the header"), "busy"); S.h.onPaste = null; S.h.dialog = false; S.h.draw(); await sleep(60); const n = S.h.written.length;
  press(S); assert.equal(await send(S, "fix the header"), "ok"); assert.deepEqual(got, ["fix the header"]); assert.equal(S.h.written.length, n + 1, "only the person's Enter");
});
