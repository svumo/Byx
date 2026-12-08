"use strict";
// Parity: the HTTP API as the console sees it (the owner, unlocked), on a fresh server: the status, the content type and the shape of every GET answer
// are the same on every OS (test/parity/expected/api.json). Values that hold paths, times or this machine's name are compared by type only.
const test = require("node:test");
const assert = require("node:assert/strict");
const P = require("./helpers");
const { shape, matchExpected } = require("./observed");
const { expect } = require("./differences");

const GETS = ["/", "/ver", "/api/stepup", "/api/terminals", "/api/projects", "/api/library", "/api/servers", "/api/v2/accounts", "/api/v2/attachments", "/api/v2/changelog", "/api/v2/claude-memory",
  "/api/v2/custom-providers", "/api/v2/logins", "/api/v2/shared", "/api/v2/mcp", "/api/v2/earlier-chats", "/api/v2/prompts", "/api/v2/push/key", "/api/v2/push/status", "/api/v2/security",
  "/api/v2/settings", "/api/v2/skills", "/api/v2/server-usage", "/api/v2/term", "/api/v2/term/t1/transcript", "/api/v2/nothing-here", "/v2/index.html", "/manifest.json", "/fonts/Inter-variable.woff2", "/fonts/JetBrainsMono.woff2", "/nonexistent", "/server.js"];

test("parity: every GET of the API answers with the same status, type and shape on every OS", { timeout: 60000 }, async (t) => {
  const s = await P.boot(t, { prefix: "byx-par-api-" });
  const seen = {};
  for (const p of GETS) {
    const r = await s.req("GET", p);
    const type = String(r.headers["content-type"] || "").split(";")[0];
    seen[p] = { status: r.status, type, body: r.json ? shape(r.json) : type === "text/html" ? "html" : typeof r.body };
  }
  // which agent CLIs are installed is this machine's business, not the OS's (an error string comes with "not found"): only the list of tools is compared
  const tools = seen["/api/v2/logins"].body.tools; for (const k of Object.keys(tools)) tools[k] = "found or not, with the error when not";
  // Server usage has numbers only where the OS has a system reader (usage.supported); its caps are an object there and null elsewhere, the rest is the same shape
  const usage = (await s.req("GET", "/api/v2/server-usage")).json;
  assert.equal(usage.supported, expect("usage.supported"), "Server usage is supported on this OS as the table says");
  assert.equal(usage.caps === null, !expect("usage.supported"));
  seen["/api/v2/server-usage"].body.caps = "an object where usage.supported, else null";
  // a few values that must be the same everywhere, not just their type
  const term = (await s.req("GET", "/api/terminals")).json;
  seen.values = { accounts: term.accounts, account: term.account, modes: term.modes, available: term.available, capacity: term.capacity, logins: (await s.req("GET", "/api/v2/logins")).json.accounts.map((a) => a.id) };
  matchExpected("api", seen);
  assert.ok(Object.keys(seen).length > GETS.length);
});
