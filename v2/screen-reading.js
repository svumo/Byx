"use strict";
// One reading of a terminal screen. The CLI draws its dialogs, its input box, its footer and its first-run questions on the same rows, and every caller used to parse
// those rows for itself (the needs cards, the form keys, the typing guard, the held-request watch, the mode chip). A reading answers all of them for one screen, and
// works each answer out once: v2/screen.js hands out the same frozen rows until the screen changes, so the reading of those rows is kept and every caller gets the same one.
//
//   readingOf(rows) -> Reading | null      (null: no rows, so no emulator: nothing is known)
//     .rows            the rows it was read from
//     .dialog          the dialog on the screen (v2/dialog.js shape: question, review, plan, permission) or null
//     .live            that dialog when it is a permission prompt the person can answer right now, else null
//     .movedOn         proof that a dialog which was up is over: no menu, and the input box or the working line is back
//     .inputEmpty      Claude Code's input box is on the screen with nothing typed in it
//     .promptRows / .promptText / .promptLines     the dialog's own words above its answers (rows, one squashed text, the card's lines)
//     .mode            the permission mode the footer shows, or null (v2/screen-mode.js)
//     .input           the input box and its Input target: { target, cursor, tasks, box, scrolled } or null (v2/screen-target.js)
//     .target          .input.target, or null
//     .placeholder     the agent an empty input box names as its placeholder ("Message @Explore…"), or null
//     .boxRows(typed)  the rows of the input box without its frame; typed: the same screen without its dim words (v2/screen.js typedLines)
//     .startup(opts)   the question the CLI is stopped at before the chat started, or null (v2/startup-prompt.js)
//     .matchRequest(req)   "yes" | "maybe" | "no": is the dialog this held request's (v2/about-request.js), worked out once per request id
//   createTwice() -> { see(sig), miss(held), forget() }
//     Two reads in a row confirm, two misses end, so a half-painted frame never shows or hides anything. One per thing that is watched (a dialog, a startup
//     question, the footer's mode); the caller keeps what is held. see(sig): this read shows sig; true once it has been read twice in a row. miss(held): this read
//     shows nothing; true when that ends what is held (the second miss in a row). forget(): the next read starts again from one.
// The layouts themselves stay in v2/dialog.js, v2/screen-target.js, v2/screen-mode.js and v2/startup-prompt.js. Pure; test/v2-screen-reading.test.js.
const DIALOG = require("./dialog");
const TARGET = require("./screen-target");
const { modeOfRows } = require("./screen-mode");

class Reading {
  constructor(rows) { this.rows = rows; this.memo = new Map(); }
  once(key, read) { if (!this.memo.has(key)) this.memo.set(key, read()); return this.memo.get(key); }
  get dialog() { return this.once("dialog", () => DIALOG.parseScreen(this.rows)); }
  get live() { return this.once("live", () => DIALOG.livePermission(this.rows, this.dialog)); }
  get movedOn() { return this.once("movedOn", () => DIALOG.movedOn(this.rows, this.dialog)); }
  get inputEmpty() { return this.once("inputEmpty", () => DIALOG.inputEmpty(this.rows, this.dialog)); }
  get promptRows() { return this.once("promptRows", () => DIALOG.promptRows(this.rows)); }
  get promptText() { return this.once("promptText", () => DIALOG.squash(this.promptRows.join("\n"))); }
  get promptLines() { return this.once("promptLines", () => DIALOG.promptLines(this.rows)); }
  get mode() { return this.once("mode", () => modeOfRows(this.rows)); }
  get input() { return this.once("input", () => TARGET.readScreen(this.rows)); }
  get target() { return this.input ? this.input.target : null; }
  get placeholder() { return TARGET.placeholderOf(this.boxRows()); }
  boxRows(typed) { return typed ? TARGET.boxRows(this.rows, typed) : this.once("box", () => TARGET.boxRows(this.rows)); }
  startup(opts) { return require("./startup-prompt").startupPrompt(this.rows, opts); }      // (required here: that file reads its menu from a reading)
  matchRequest(req) { return this.once("request:" + (req && req.rid), () => require("./about-request").matchRequest(req, this.rows)); }
}

const kept = new WeakMap();      // frozen rows -> their reading. Only frozen rows are kept: rows that can still change are read each time
function readingOf(rows) {
  if (!Array.isArray(rows)) return null;
  if (!Object.isFrozen(rows)) return new Reading(rows);
  let r = kept.get(rows); if (!r) kept.set(rows, (r = new Reading(rows)));
  return r;
}

function createTwice() {
  let cand = "", seen = 0, misses = 0;
  return {
    see(sig) { if (cand === sig) seen++; else { cand = sig; seen = 1; } misses = 0; return seen >= 2; },
    miss(held) { cand = ""; seen = 0; if (!held || ++misses < 2) return false; misses = 0; return true; },
    forget() { cand = ""; seen = 0; },
  };
}

module.exports = { readingOf, createTwice };
