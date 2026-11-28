"use strict";
// web/src/lib/shell.js: the console's way to Byx Desktop's shell commands (start at login, Quit). Only inside the desktop window (the transport in desktop mode and
// Tauri's IPC object present); in a browser every call refuses and nothing reaches an IPC object a page might have planted.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const LIB = path.join(__dirname, "..", "web", "src", "lib");
const load = (f) => import(pathToFileURL(path.join(LIB, f)).href);
const CFG = { baseUrl: "http://127.0.0.1:43117", headers: { "X-Byx-Launch": "k".repeat(40) } };

test("shell.js: the three commands go to Tauri's IPC by name, only in Byx Desktop", async (t) => {
  const [T, S] = await Promise.all([load("transport.js"), load("shell.js")]);
  const calls = [];
  globalThis.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => { calls.push([cmd, args]); return cmd === "quit_app" ? null : cmd === "set_start_at_login" ? args.on : false; } };
  t.after(() => { delete globalThis.__TAURI_INTERNALS__; T.configure(null); });

  T.configure(null);
  assert.equal(S.hasShell(), false, "browser mode: no shell, even with an IPC object on the page");
  await assert.rejects(S.setStartAtLogin(true), /not in the desktop app/);
  assert.deepEqual(calls, []);

  T.configure(CFG);
  assert.equal(S.hasShell(), true);
  assert.equal(await S.startAtLogin(), false);
  assert.equal(await S.setStartAtLogin(true), true);
  assert.equal(await S.setStartAtLogin(0), false, "the value is a boolean");
  await S.quitApp();
  assert.deepEqual(calls, [["start_at_login", {}], ["set_start_at_login", { on: true }], ["set_start_at_login", { on: false }], ["quit_app", {}]]);

  delete globalThis.__TAURI_INTERNALS__;
  assert.equal(S.hasShell(), false, "no IPC object (not the Tauri window): no shell");
});
