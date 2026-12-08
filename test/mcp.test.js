// MCP on terminals: mcp.js (translation + allow rules), the Library > MCP list (GET /api/v2/mcp).
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const M = require("../server/mcp");
const { startServer, request, ID } = require("./helpers/server");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "mcp-t-"));
const FILE = (dir) => { const f = path.join(dir, "mcp.json"); fs.writeFileSync(f, JSON.stringify({ mcpServers: {
  "web-reader": { url: "https://api.z.ai/api/mcp/web_reader/mcp", headers: { Authorization: "Bearer ${ZAI_KEY}" } },
  "chrome-devtools": { command: "cmd", args: ["/c", "npx", "-y", "chrome-devtools-mcp@latest"] },
  "zai.mcp": { command: "node", args: ["x.js"], env: { Z_AI_API_KEY: "${ZAI_KEY}", MODE: "ZAI" } },
  broken: { note: "no command or url" },
} })); return f; };

test("toClaude: an explicit transport and only the fields Claude Code understands", () => {
  assert.deepEqual(M.toClaude({ url: "https://h/mcp", headers: { A: "b" }, lifecycle: "lazy" }), { type: "http", url: "https://h/mcp", headers: { A: "b" } });
  assert.deepEqual(M.toClaude({ command: "cmd", args: ["/c", "npx"], env: { K: "${V}" }, directTools: true }), { type: "stdio", command: "cmd", args: ["/c", "npx"], env: { K: "${V}" } });
  assert.equal(M.toClaude({}), null); assert.equal(M.toClaude(null), null);
});

test("envRefs / describe: names only, and which ones this server does not have", () => {
  const def = { url: "https://h/x", headers: { Authorization: "Bearer ${ZAI_KEY}", B: "${OTHER:-d}" } };
  assert.deepEqual(M.envRefs(def).sort(), ["OTHER", "ZAI_KEY"]);
  const d = M.describe("web-reader", def, { ZAI_KEY: "secret" });
  assert.deepEqual(d.missingEnv, ["OTHER"]); assert.equal(d.transport, "http"); assert.equal(d.hint, "h"); assert.ok(!JSON.stringify(d).includes("secret"), "a value never leaves");
});

test("forTerminal: config, allow rules (whole server or only the listed tools), sanitised names, clear failures", () => {
  const dir = tmp(), f = FILE(dir), env = { ZAI_KEY: "k" };
  const r = M.forTerminal(f, [{ server: "chrome-devtools", allow: [] }, { server: "web-reader", allow: ["webReader", "other.tool"] }, { server: "zai.mcp" }], env);
  assert.deepEqual(Object.keys(r.mcp.mcpServers), ["chrome-devtools", "web-reader", "zai_mcp"]);
  assert.equal(r.mcp.mcpServers["web-reader"].type, "http");
  assert.deepEqual(r.allowed, ["mcp__chrome-devtools", "mcp__web-reader__webReader", "mcp__web-reader__other_tool", "mcp__zai_mcp"]);
  assert.ok(!JSON.stringify(r).includes("\"k\""), "the config keeps ${ZAI_KEY}, not its value");
  assert.match(JSON.stringify(r.mcp), /\$\{ZAI_KEY\}/);
  // wired twice, once with a list and once with everything: everything wins
  assert.deepEqual(M.forTerminal(f, [{ server: "web-reader", allow: ["a"] }, { server: "web-reader" }], env).allowed, ["mcp__web-reader"]);
  assert.throws(() => M.forTerminal(f, [{ server: "nope" }], env), (e) => e.noRetry && /not in/.test(e.message));
  assert.throws(() => M.forTerminal(f, [{ server: "broken" }], env), (e) => e.noRetry && /no command or url/.test(e.message));
  assert.throws(() => M.forTerminal(f, [{ server: "web-reader" }], {}), (e) => e.noRetry && /ZAI_KEY/.test(e.message), "a missing variable fails the step up front");
  assert.throws(() => M.forTerminal(f, [{ server: "../x" }], env), (e) => e.noRetry && /bad MCP server name/.test(e.message));
  assert.deepEqual(M.forTerminal(f, [], env), { mcp: { mcpServers: {} }, allowed: [], servers: [] });
  fs.rmSync(dir, { recursive: true, force: true });
});

test("Library MCP row: ready, needs setup (missing variable), and a broken definition read differently", async () => {
  const { mcpView } = await import(require("url").pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "mcpView.js")).href);
  const ready = mcpView({ name: "a", transport: "http", hint: "h.example", needsEnv: ["K"], missingEnv: [], valid: true });
  const miss = mcpView({ name: "b", transport: "stdio", hint: "node x.js", needsEnv: ["K", "L"], missingEnv: ["K", "L"], valid: true });
  const bad = mcpView({ name: "c", transport: "stdio", hint: "", needsEnv: [], missingEnv: [], valid: false });
  assert.deepEqual([ready.ready, miss.ready, bad.ready], [true, false, false]);
  assert.equal(ready.status, "Ready"); assert.equal(miss.status, "Missing K, L"); assert.match(bad.status, /no command or url/);
  assert.equal(ready.desc, "HTTP · h.example"); assert.equal(miss.desc, "Command · node x.js");
});

// ---- headersHelper: Claude Code runs the command when it connects and uses the JSON it prints as the request headers, so no token is stored anywhere
const HELPER = 'powershell -NoProfile -ExecutionPolicy Bypass -File "C:\\Users\\you\\claude-shared\\mcp-github-headers.ps1"';

test("headersHelper: passed through for an http server, only when it is a non-empty string, never for a stdio server", () => {
  assert.deepEqual(M.toClaude({ url: "https://api.githubcopilot.com/mcp/", headersHelper: HELPER }), { type: "http", url: "https://api.githubcopilot.com/mcp/", headersHelper: HELPER });
  assert.deepEqual(M.toClaude({ url: "https://h/mcp", headersHelper: "" }), { type: "http", url: "https://h/mcp" });
  assert.deepEqual(M.toClaude({ url: "https://h/mcp", headersHelper: ["x"] }), { type: "http", url: "https://h/mcp" });
  assert.deepEqual(M.toClaude({ command: "node", args: ["x.js"], headersHelper: HELPER }), { type: "stdio", command: "node", args: ["x.js"] }, "headers are an http thing");
});

test("headersHelper: a server that uses one needs no environment variable, so it reads as Ready and a terminal can be wired to it", () => {
  const def = { url: "https://api.githubcopilot.com/mcp/", headersHelper: HELPER };
  const d = M.describe("github", def, {}); assert.deepEqual(d.needsEnv, []); assert.deepEqual(d.missingEnv, []); assert.equal(d.valid, true);
  const dir = tmp(), f = path.join(dir, "mcp.json"); fs.writeFileSync(f, JSON.stringify({ mcpServers: { github: def } }));
  const r = M.forTerminal(f, [{ server: "github" }], {});
  assert.equal(r.mcp.mcpServers.github.headersHelper, HELPER); assert.deepEqual(r.allowed, ["mcp__github"]);
  const old = { url: "https://api.githubcopilot.com/mcp/", headers: { Authorization: "Bearer ${GITHUB_MCP_TOKEN}" } };
  assert.deepEqual(M.describe("github", old, {}).missingEnv, ["GITHUB_MCP_TOKEN"], "the old shape still asks for the variable");
  fs.rmSync(dir, { recursive: true, force: true });
});

test("GET /api/v2/mcp: every server in the file with its transport and the env it needs, no values and no helper command", async (t) => {
  const { port } = await startServer(t, {
    prefix: "byx-mcp-",
    setup(home) {
      fs.writeFileSync(path.join(home, "mcp.json"), JSON.stringify({ mcpServers: { zeta: { command: "node", args: ["z.js"] }, Alpha: { command: "node", args: ["a.js"], env: { K: "${ZAI_KEY_UNSET_FOR_TEST}" } }, github: { url: "https://api.githubcopilot.com/mcp/", headersHelper: HELPER }, "web-reader": { url: "https://h.example/mcp", headers: { Authorization: "Bearer ${ZAI_KEY_UNSET_FOR_TEST}" } }, broken: { note: "no command or url" } } }));
    },
  });
  const anon = await request(port, "GET", "/api/v2/mcp", {}); assert.ok(anon.status === 401 || anon.status === 403, "anonymous gets " + anon.status);
  const r = await request(port, "GET", "/api/v2/mcp", ID);
  assert.equal(r.status, 200); const ov = r.json;
  const by = Object.fromEntries(ov.servers.map((x) => [x.name, x]));
  assert.deepEqual(Object.keys(by).sort(), ["Alpha", "broken", "github", "web-reader", "zeta"]);
  assert.equal(by["web-reader"].transport, "http"); assert.deepEqual(by["web-reader"].needsEnv, ["ZAI_KEY_UNSET_FOR_TEST"]); assert.deepEqual(by["web-reader"].missingEnv, ["ZAI_KEY_UNSET_FOR_TEST"]);
  assert.equal(by.broken.valid, false); assert.equal(by.github.missingEnv.length, 0);
  assert.ok(!JSON.stringify(ov).includes("Bearer") && !JSON.stringify(ov).includes("powershell") && !JSON.stringify(ov).includes("headersHelper"), "headers and helper commands stay on the server");
});
