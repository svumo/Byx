"use strict";
// Remove a test browser's profile folder after the browser was told to stop.
// On Windows Chrome's helper processes keep files in the folder open for a moment after kill(), so one fs.rmSync right away fails (EBUSY, EPERM, ENOTEMPTY)
// and the whole profile stays in the temp folder: a machine that often ran these files directly with `node --test` had collected more than 80 GB of them.
//   test.after(async () => { browser.kill(); await removeProfile(profile, browser); });
const fs = require("fs");

const exited = (child) => !child || child.exitCode !== null || child.signalCode !== null;

/** Wait (up to ms each) for the browsers to end, then remove dir, trying again while a file in it is still open. -> true when the folder is gone. Never throws. */
async function removeProfile(dir, ...browsers) {
  if (!dir) return true;
  await Promise.all(browsers.map((b) => exited(b) ? null : new Promise((resolve) => {
    const timer = setTimeout(resolve, 5000);
    b.once("exit", () => { clearTimeout(timer); resolve(); });
  })));
  try { await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); return true; }      // waits 100, 200 ... 1000 ms: about 5 s in all
  catch (e) { console.warn("could not remove the test profile " + dir + ": " + e.message); return false; }
}

module.exports = { removeProfile };
