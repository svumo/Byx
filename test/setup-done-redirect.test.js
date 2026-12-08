"use strict";
// The setup page's "done" state sends the host on to Byx's https address, and only ever to an https address.
const test = require("node:test");
const assert = require("node:assert/strict");
const { renderSetup } = require("../server/twofa-page");

test("setup done page: button and a meta refresh to the https address", () => {
  const html = renderSetup({ state: "done", next: "https://box.example.ts.net:8443/" });
  assert.match(html, /<meta http-equiv="refresh" content="6;url=https:\/\/box\.example\.ts\.net:8443\/">/);
  assert.match(html, /<a class="btn wide" href="https:\/\/box\.example\.ts\.net:8443\/">/);
});

test("setup done page: no address, no redirect", () => {
  const html = renderSetup({ state: "done" });
  assert.doesNotMatch(html, /http-equiv="refresh"/);
  assert.match(html, /Two-step sign-in is ON/);
});

test("setup done page: never redirects to anything but a plain https address", () => {
  for (const next of ["http://box.example.ts.net/", "javascript:alert(1)", 'https://x/"><script>alert(1)</script>', "https://a b/", "//evil.example/"]) {
    const html = renderSetup({ state: "done", next });
    assert.doesNotMatch(html, /http-equiv="refresh"/, next);
    assert.doesNotMatch(html, /<script>alert/, next);
  }
});

test("setup pages other than done never redirect", () => {
  assert.doesNotMatch(renderSetup({ state: "closed", message: "x", next: "https://box.example.ts.net/" }), /http-equiv="refresh"/);
});
