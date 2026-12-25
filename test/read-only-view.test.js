"use strict";
// What a Read only paired device is sent (devices.js SCOPES), end to end: the real server.js as a Server whose accounts, MCP list, shared setup and memory store hold known words, a Read
// only device and a Full control one played by helpers/device-client.js, and the Server's own console. Every GET a device may ask and everything /ws sends it is searched for those words:
// Read only gets none of them, Full control gets the console's own answer, byte for byte.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { execFileSync } = require("child_process");
const { startServer, request, wsConnect, waitFor } = require("./helpers/server");
const { newDevice } = require("./helpers/device-client");
const { DEVICE_ROUTES: R } = require("../src/protocol.ts");

const J = { "content-type": "application/json", "x-byx": "1" }, APP = "http://tauri.localhost";
const MACHINE = { full: { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.3.3.3" }, read: { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.5.5.5" } };      // helpers/whois-stub.js
const HUB = "-srv-kept-project", NOTE = "kept-note.md";
const M = "/api/v2/claude-memory", hubQ = "hub=" + HUB, noteQ = hubQ + "&file=" + NOTE;
const put = (f, text) => { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof text === "string" ? text : JSON.stringify(text)); };

function setup(home, devs) {
  const now = Date.now(), device = (id, name, k, machine) => ({ id, name, os: "linux", publicKey: devs[k].publicKey, login: "me@example.com", tailnetDevice: machine, pairedAt: now, confirmedAt: now, lastSeen: null, scope: k });
  put(path.join(home, "data", "devices.json"), { v: 1, devices: [device("devFullCtl01", "Laptop", "full", "d-100-3-3-3"), device("devReadOnly1", "Tablet", "read", "d-100-5-5-5")] });
  const login = (n) => ({ oauthAccount: { emailAddress: n + "@identity.example", accountUuid: "acc-" + n, organizationUuid: "org-" + n, organizationName: "Identity " + n } });
  put(path.join(home, ".claude.json"), login("main")); put(path.join(home, ".claude-listed", ".claude.json"), login("listed")); put(path.join(home, ".claude-unlisted", ".claude.json"), login("unlisted"));
  put(path.join(home, "copilot-folder", "config.json"), { last_logged_in_user: { login: "identity-copilot", host: "https://github.com" } });
  put(path.join(home, "accounts.json"), { accounts: [{ id: "listed", label: "Listed", kind: "claude", configDir: path.join(home, ".claude-listed") }, { id: "pilot", label: "Pilot", kind: "copilot", configDir: path.join(home, "copilot-folder") }] });
  put(path.join(home, "mcp.json"), { mcpServers: { "named-server": { command: "hinted-command", args: ["--verbose"], env: { A: "${HINTED_VARIABLE}" } }, web: { type: "http", url: "https://hinted.example/mcp" } } });
  put(path.join(home, "shared-folder", "instructions.md"), "The shared instructions.\n"); put(path.join(home, "shared-folder", "commands", "listed-command.md"), "x\n");
  put(path.join(home, "data", "shared-setup.json"), { enabled: true, items: { memory: true } });
  const git = (...a) => execFileSync("git", ["-C", path.join(home, "byx-memory"), "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { encoding: "utf8" }).trim();
  const note = (text) => put(path.join(home, "byx-memory", HUB, NOTE), "---\nname: Remembered name\ndescription: Remembered summary\n---\n" + text + "\n");
  note("Remembered first text"); git("init", "-q"); git("add", "-A"); git("commit", "-qm", "memory: add by writer@identity.example"); const first = git("rev-parse", "HEAD");
  note("Remembered second text"); git("commit", "-qam", "memory: edit by writer@identity.example");
  return first;
}
// a word that must not reach a Read only device -> what it is
const WORDS = { "identity.example": "who an account is signed in as", "identity-copilot": "who an account is signed in as", "Identity ": "an organisation", ".claude-": "a login folder", "copilot-folder": "a login folder",
  "mcp.json": "the MCP file", hinted: "a server's command or address", HINTED_VARIABLE: "a variable name", "named-server": "an MCP server's name", "shared-folder": "the shared folder", "shared instructions": "the shared instructions",
  "listed-command": "what is in the shared folder", Remembered: "a memory note", [NOTE]: "a memory note's file", [HUB]: "a memory folder" };
const found = (text) => [...new Set(Object.entries(WORDS).filter(([w]) => text.includes(w)).map(([, what]) => what))];

// Each of these answers field by field, so that one more field (a source, a folder, a tool's error text) is a decision made here.
test("the reduced /logins, /accounts and /shared hold these fields and no others", async () => {
  const { createRoutes } = require("../server/http-kit"), { accountRoutes, loginRoutes } = require("../v2/account-store"), { sharedSetupRoutes } = require("../v2/shared-setup");
  const ask = async (add, p, scope) => { let got; const api = createRoutes({ send: (res, status, o) => { got = o; }, writeAllowed: () => true, deviceScope: () => scope }); add(api); await api.handle({ method: "GET", headers: {} }, {}, new URL("http://x" + p)); return got; };
  const glm = { provider: "Z.ai GLM", host: "api.z.ai", models: ["glm-5"], keySet: true }, other = { provider: "Custom endpoint hinted.example", host: "hinted.example", models: [], keySet: false };
  const row = (id, more) => ({ id, kind: "claude", label: id, color: "#111111", default: false, source: "file", folder: "~/.claude-" + id, removable: true, signedIn: true, who: id + "@identity.example", org: "Identity", sameAs: [], installed: true, ...more });
  const shown = (id, more) => ({ id, kind: "claude", label: id, color: "#111111", default: false, installed: true, signedIn: true, sameAs: [], ...more });
  const accountStore = { list: () => [row("a", { sameAs: [{ id: "b", label: "b" }] }), row("c", { route: glm }), row("d", { route: other, ownAccess: true })], found: () => [{ folder: "~/.claude-unlisted" }], tools: () => ({ claude: { found: true }, copilot: { found: false, error: "not at /srv/kept/copilot" } }) };
  // with a Chrome profile matched to the first account (Byx Desktop's Settings > Accounts > Set up Chrome)
  const chromeSetup = { offered: true, profiles: { match: (id) => (id === "a" ? { folder: "Profile 1", name: "Kept Person" } : null) } }, routes = loginRoutes({ accountStore, chromeSetup });
  const whole = await ask(routes, "/api/v2/logins", "full"); assert.deepEqual([whole.accounts[0].chromeProfile, whole.chromeSetup], ["Kept Person", true]);
  const logins = await ask(routes, "/api/v2/logins", "read"); assert.match(logins.os, /^(win|unix)$/); delete logins.os;
  assert.deepEqual(logins, { ok: true, device: true, access: "read", accounts: [shown("a", { sameAs: [{ id: "", label: "another account here" }] }), shown("c", { route: { provider: "Z.ai GLM", models: ["glm-5"], keySet: true } }), shown("d", { ownAccess: true, route: { provider: "Custom endpoint", models: [], keySet: false } })],
    tools: { claude: { found: true }, copilot: { found: false } }, counts: { found: 1 } });
  const table = [{ id: "c", label: "c", route: { provider: glm.provider, models: glm.models } }, { id: "d", label: "d", who: "d@identity.example", route: { provider: other.provider, models: [] } }], accounts = { publicList: () => table };
  assert.deepEqual((await ask(accountRoutes({ accounts }), "/api/v2/accounts", "read")).accounts, [table[0], { id: "d", label: "d", signedIn: true, route: { provider: "Custom endpoint", models: [] } }]);
  assert.deepEqual((await ask(accountRoutes({ accounts }), "/api/v2/accounts", "full")).accounts, table);
  const view = { enabled: true, items: { mcp: true }, dir: "/srv/kept/shared", instructions: "text", memory: { dir: "/srv/kept/memory" }, sources: { skills: 1, commands: 2, agents: 3 }, accounts: [{ id: "a" }], mcp: { file: "/srv/kept/mcp.json", servers: ["one", "two"] } };
  assert.deepEqual(await ask(sharedSetupRoutes({ view: () => view }), "/api/v2/shared", "read"), { ok: true, device: true, access: "read", enabled: true, items: { mcp: true }, counts: { accounts: 1, skills: 1, commands: 2, agents: 3, servers: 2 }, sources: {}, accounts: [], mcp: { file: "", servers: [] } });
});

test("the short view of a Read only device, over HTTP and /ws; Full control gets the console's answers", { timeout: 120000 }, async (t) => {
  const devs = { full: newDevice(), read: newDevice() }, ids = { full: "devFullCtl01", read: "devReadOnly1" }; let first = "";
  const s = await startServer(t, { prefix: "byx-roview-", env: (home) => ({ BYX_ACCOUNTS_FILE: path.join(home, "accounts.json"), BYX_SHARED: path.join(home, "shared-folder"), BYX_TMUX: "0" }), setup: (home) => { first = setup(home, devs); } });
  const as = (k) => (method, p, headers = {}, body) => request(s.port, method, p, { ...MACHINE[k], ...headers }, body);
  const token = async (k) => {
    const c = await as(k)("POST", R.challenge, J, JSON.stringify({ deviceId: ids[k] })), tk = await as(k)("POST", R.token, J, JSON.stringify({ deviceId: ids[k], challenge: c.json.challenge, signature: devs[k].sign("token", ids[k], c.json.challenge) }));
    assert.equal(tk.status, 200, tk.body); return { authorization: "Bearer " + tk.json.token };
  };
  const auth = { full: await token("full"), read: await token("read") }, get = (k, p) => as(k)("GET", p, auth[k]);

  const reduced = ["/api/v2/logins", "/api/v2/accounts", "/api/v2/mcp", "/api/v2/shared", M, M + "/notes?" + hubQ, M + "/note?" + noteQ, M + "/note?" + noteQ + "&commit=" + first, M + "/history?" + noteQ, M + "/search?q=remembered"];
  const others = ["/api/v2/credentials", "/api/v2/credentials/status", "/api/v2/custom-providers", "/api/v2/clis", "/api/v2/skills", "/api/v2/attachments", "/api/v2/bypass", "/api/v2/settings", "/api/v2/prompts", "/api/v2/flows",
    "/api/v2/push/key", "/api/v2/push/status", "/api/v2/term", "/api/v2/server-usage", "/api/v2/earlier-chats", "/api/v2/setup", "/api/v2/setup/adopt", "/api/v2/setup/item?item=x", "/api/v2/setup/mcp", "/api/v2/setup/memory",
    "/api/terminals", "/api/servers", "/api/hello", "/api/stepup"];
  const left = {};
  for (const p of [...reduced, ...others]) {
    const r = await get("read", p), what = found(r.body); assert.notEqual(r.status, 403, p); if (what.length) left[p.split("?")[0] + (p.includes("commit=") ? " (older version)" : "")] = what;
  }
  assert.deepEqual(left, {}, "still sent to a Read only device");
  for (const p of reduced) { const j = (await get("read", p)).json; assert.deepEqual([j.ok, j.device, j.access], [true, true, "read"], p); }

  // Full control and the console: the whole answer, the same bytes
  for (const p of reduced) {
    const mine = await s.req("GET", p), full = await get("full", p); assert.equal(full.status, 200, p); assert.equal(full.body, mine.body, p); assert.ok(!("access" in full.json), p);
    assert.ok(found(full.body).length, "the words this test looks for are in the whole answer of " + p);
  }

  // /ws: everything it sends by itself and on the messages a Read only device may send, and after the accounts changed on the console
  const ticket = (await as("read")("POST", R.wsTicket, { ...auth.read, ...J }, "{}")).json.ticket, got = [];
  const ws = await new Promise((ok, no) => { const w = wsConnect(s.port, "/ws?ticket=" + ticket, { origin: APP, cookie: "", headers: MACHINE.read }); w.on("message", (d) => got.push(String(d))); w.on("open", () => ok(w)); w.on("error", no); });
  await waitFor(() => got.some((m) => m.includes('"csrf"')));
  const csrf = JSON.parse(got.find((m) => JSON.parse(m).type === "csrf")).token;
  for (const m of [{ type: "v2_term_list" }, { type: "v2_sync" }, { type: "v2_models", account: "listed" }, { type: "v2_server_usage_sub", on: true }, { type: "v2_web_sub", id: "t1", on: true }]) ws.send(JSON.stringify({ ...m, rid: 1, csrf }));
  await waitFor(() => got.some((m) => m.includes('"v2_term_list"')));
  assert.equal((await s.req("POST", "/api/v2/logins", J, JSON.stringify({ op: "rename", id: "listed", label: "Renamed" }))).status, 200);
  assert.equal((await s.req("POST", "/api/v2/shared", J, JSON.stringify({ op: "recheck" }))).status, 200);
  await waitFor(() => got.some((m) => m.includes('"v2_accounts_changed"')) && got.filter((m) => m.includes('"v2_term_list"')).length > 1);
  assert.deepEqual(got.map((m) => [JSON.parse(m).type, found(m)]).filter(([, w]) => w.length), [], "still sent on /ws");
  ws.close();
});
