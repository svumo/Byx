"use strict";
// The whole route table of v2/index.js in process, with everything wired in, and the list of what each route gives a Read only device (test/v2-routes.test.js checks the two against each
// other; test/read-only-walk.test.js asks a real server for every GET of the table).
const fs = require("fs"), os = require("os"), path = require("path");
const { Readable } = require("node:stream");
const { createV2 } = require("../../v2");
const { createCredentialStore } = require("../../server/credentials");
const { createSetupMcp } = require("../../v2/setup-mcp");

// [method, a path of that route, what a Read only device gets], in the table's order. "same": the same answer as everyone. "refused": nothing (the gate). "view": an answer of its own. "less": the usual answer without
// some things (test/read-only-walk.test.js looks for them).
// Before you write "same" for a new GET: it goes, whole, to a device the person allowed only to look.
const ROUTES = [
  ["GET", "/api/v2/security", "refused"], ["GET", "/api/v2/security/link-requests", "refused"], ["POST", "/api/v2/security/devices/approve-options"],
  ["POST", "/api/v2/security/devices/approve"], ["POST", "/api/v2/security/devices/deny"], ["POST", "/api/v2/security/devices/revoke"], ["POST", "/api/v2/security/lock"],
  ["POST", "/api/v2/security/panic"], ["GET", "/api/v2/claude-memory", "view"], ["GET", "/api/v2/claude-memory/notes", "view"], ["GET", "/api/v2/claude-memory/note", "view"],
  ["GET", "/api/v2/claude-memory/history", "view"], ["GET", "/api/v2/claude-memory/search", "view"], ["POST", "/api/v2/claude-memory/note"], ["POST", "/api/v2/claude-memory/create"],
  ["GET", "/api/v2/synced", "refused"], ["POST", "/api/v2/synced/accept"], ["GET", "/api/v2/synced/record", "refused"], ["GET", "/api/v2/synced/image", "refused"],
  ["POST", "/api/v2/synced/delete"], ["POST", "/api/v2/synced/delete-device"], ["POST", "/api/v2/synced/continue"], ["GET", "/api/v2/sync-out", "same"], ["POST", "/api/v2/sync-out"],
  ["GET", "/api/v2/bypass", "same"], ["POST", "/api/v2/bypass"], ["GET", "/api/v2/flows", "less"], ["GET", "/api/v2/flows/run", "less"], ["POST", "/api/v2/flows"],
  ["GET", "/api/v2/term/t1/file", "less"], ["GET", "/api/v2/push/key", "same"], ["GET", "/api/v2/push/status", "same"], ["POST", "/api/v2/push/subscribe"],
  ["POST", "/api/v2/push/unsubscribe"], ["POST", "/api/v2/push/test"], ["GET", "/api/v2/term", "less"], ["GET", "/api/v2/term-images/t1-1700000000000-0a1b2c.png", "same"],
  ["GET", "/api/v2/term/t1/agents", "same"], ["GET", "/api/v2/term/t1/transcript", "less"], ["GET", "/api/v2/term/t1/call", "same"], ["POST", "/api/v2/term-files/remove"], ["POST", "/api/v2/term-files"], ["GET", "/api/v2/skills", "less"], ["GET", "/api/v2/setup", "view"],
  ["POST", "/api/v2/setup", "view"], ["GET", "/api/v2/server-usage", "same"], ["GET", "/api/v2/accounts", "view"], ["GET", "/api/v2/attachments", "less"], ["POST", "/api/v2/attachments"],
  ["GET", "/api/v2/credentials", "view"], ["GET", "/api/v2/credentials/status", "same"], ["POST", "/api/v2/credentials"], ["GET", "/api/v2/mcp", "view"], ["GET", "/api/v2/setup/mcp", "view"],
  ["POST", "/api/v2/setup/mcp"], ["GET", "/api/v2/custom-providers", "view"], ["POST", "/api/v2/custom-providers"], ["GET", "/api/v2/clis", "same"], ["GET", "/api/v2/logins", "view"],
  ["POST", "/api/v2/logins"], ["POST", "/api/v2/logins/chrome-profile"], ["POST", "/api/v2/logins/chrome-browsers"], ["GET", "/api/v2/shared", "view"], ["POST", "/api/v2/shared"], ["GET", "/api/v2/crosstalk", "view"], ["POST", "/api/v2/crosstalk"], ["GET", "/api/v2/setup/adopt", "view"], ["GET", "/api/v2/setup/item", "view"],
  ["POST", "/api/v2/setup/adopt"], ["GET", "/api/v2/earlier-chats", "same"], ["GET", "/api/v2/earlier-chats/a%20b", "same"], ["GET", "/api/v2/changelog", "same"],
  ["GET", "/api/v2/setup/memory", "view"], ["POST", "/api/v2/setup/memory", "view"], ["GET", "/api/v2/settings", "less"], ["POST", "/api/v2/settings"], ["GET", "/api/v2/prompts", "same"],
  ["POST", "/api/v2/prompts"], ["GET", "/api/v2/voice", "same"], ["POST", "/api/v2/voice/setup"], ["POST", "/api/v2/voice/transcribe"], ["POST", "/api/v2/voice/live"],
];

function rig(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "v2r-")), dataDir = path.join(dir, "data");
  const v2 = createV2({ dataDir, home: dir, projScan: () => [], bcast() {}, sendJson: (res, code, o) => { res.code = code; res.body = o; },
    writeAllowed: (req, type) => req.headers["x-byx"] === "1" && (!type || type.test(req.headers["content-type"] || "")), deviceScope: (req) => req.headers["x-device"] || "",
    terminals: { list: () => [], get: () => null, subscribe: () => () => {} }, termAccounts: () => ["default"],
    credentials: createCredentialStore({ file: path.join(dir, "credentials.json") }), setupMcp: createSetupMcp({ home: dir, dataDir, mcpFile: () => path.join(dir, "mcp.json") }),
    customProviders: { presets: () => [], list: () => [] }, clis: { status: async () => ({ clis: [] }) }, accountStore: { list: () => [], tools: () => ({}) }, chromeBrowsers: { check: async () => [], stop() {} }, chromeSetup: { offered: false, open: { stop() {} } },
    crosstalk: { view: () => ({ accounts: [], checkedAt: 0, folder: dir }), stop() {} },
    sharedSetup: { dir: () => "", view: () => ({ enabled: true, dir, items: { mcp: true }, sources: { instructions: "Text", skills: 1 }, accounts: [{ id: "a", folder: dir }], mcp: { file: dir, servers: [{ name: "x" }] } }), state: () => ({}) }, synced: { list: () => [] }, syncOut: { out: {}, recordOf: () => null }, pushSender: () => {} });
  t.after(() => { v2.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  const call = async (method, p, { headers = { "x-byx": "1" }, body = "" } = {}) => { const res = { statusCode: 200, setHeader() {}, end(b) { if (this.code === undefined) { this.code = this.statusCode; this.body = b; } } }; await v2.handleApi(Object.assign(Readable.from(body ? [Buffer.from(body)] : []), { method, headers }), res, new URL(p, "http://x")); return res; };
  return { dir, v2, call };
}
const fits = (r, p) => (r.pattern instanceof RegExp ? r.pattern.test(p) : r.pattern === p);
const says = (r) => (typeof r.readOnly !== "function" ? r.readOnly : ROUTES.some(([m, p, how]) => m === r.method && how === "less" && fits(r, p)) ? "less" : "view");

module.exports = { ROUTES, rig, fits, says };
