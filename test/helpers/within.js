"use strict";
// Bounded waits for tests. A test that awaits an event which never comes must FAIL with a clear message, never hang the suite
// (a hung CI job once burned 23 minutes inside one `await exited`).
//
//   await within(10000, exited, "the chat to fire its exit event");
//   const settled = eventOnce((fn) => reg.on("settled", id, fn));     // resolves with the first argument the event passes
//   await within(10000, settled, "the chat to settle");
const DEFAULT_MS = 15000;

// `p` must settle within `ms`, else reject with "timed out after <ms> ms waiting for <what>". The timer is cleared and never keeps the process alive.
function within(ms, p, what = "the awaited event") {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("timed out after " + ms + " ms waiting for " + what)), ms);
    if (timer.unref) timer.unref();
  });
  return Promise.race([Promise.resolve(p), limit]).finally(() => clearTimeout(timer));
}

// A promise for the next call of a subscriber: `subscribe(fn)` registers fn (and may return an unsubscribe, which is called once it fires).
function eventOnce(subscribe) {
  return new Promise((resolve) => {
    let off = null, fired = false;
    off = subscribe((...args) => { if (fired) return; fired = true; if (typeof off === "function") off(); resolve(args[0]); });
    if (fired && typeof off === "function") off();
  });
}

module.exports = { within, eventOnce, DEFAULT_MS };
