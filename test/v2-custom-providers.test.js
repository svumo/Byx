// Providers added from Settings > Accounts (v2/custom-providers.js): what a saved provider must look like, where the key goes (a file on this machine and the provider's own endpoint,
// nowhere else), how it becomes an account that starts a Claude Code terminal, and the page-side helpers. No network: a fake fetch.
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const ACC = require("../server/accounts");
const { createCustomProviders, clean, checkUrl, PRESETS, pinnedFetch } = require("../v2/custom-providers");
const TERM = require("../v2/term-ops");
let F, M, A;
test.before(async () => { F = await import("../web/src/lib/providerForm.js"); M = await import("../web/src/lib/newChatModels.js"); A = await import("../web/src/lib/accounts.js"); });
test.afterEach(() => ACC.setExtra([]));

const GOOD = { id: "deepseek", label: "DeepSeek", preset: "deepseek", baseUrl: "https://api.deepseek.com/anthropic", modelsUrl: "https://api.deepseek.com/models", models: { sonnet: "deepseek-chat", opus: "deepseek-reasoner" }, key: "sk-secret-1234567890" };
const tmp = () => path.join(fs.mkdtempSync(path.join(os.tmpdir(), "cprov-")), "custom-providers.json");
const reply = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body });
const mk = (o = {}) => { const events = [], changes = []; const file = o.file || tmp(); const p = createCustomProviders({ file, audit: (e) => events.push(e), onChange: () => changes.push(1), fetchFn: o.fetchFn, ...o }); return { p, file, events, changes }; };

test("clean: a provider needs a short name, an https endpoint (http only for this machine), at least one model and a key; the haiku and opus models fall back to the main one", () => {
  const c = clean(GOOD);
  assert.deepEqual(c.models, { haiku: "deepseek-chat", sonnet: "deepseek-chat", opus: "deepseek-reasoner" }); assert.equal(c.baseUrl, "https://api.deepseek.com/anthropic");
  assert.equal(clean({ ...GOOD, baseUrl: "https://x.example/anthropic///" }).baseUrl, "https://x.example/anthropic", "a trailing slash is dropped");
  for (const [patch, re] of [[{ id: "D" }, /short name/], [{ id: "copilot" }, /another account/], [{ id: "x" }, /short name/], [{ id: "a b" }, /short name/], [{ baseUrl: "http://example.com/x" }, /https/], [{ baseUrl: "ftp://x.y" }, /https/], [{ baseUrl: "not a url" }, /valid address/],
    [{ baseUrl: "https://user:pw@x.example" }, /name or password/], [{ baseUrl: "http://169.254.169.254/latest" }, /https/], [{ baseUrl: "https://169.254.169.254/latest" }, /not an address/], [{ models: {}, modelList: [] }, /pick at least one model/],
    [{ models: { sonnet: "has space" } }, /character/], [{ key: "short" }, /key/], [{ key: "has space in it 123" }, /key/]]) assert.throws(() => clean({ ...GOOD, ...patch }), re, JSON.stringify(patch));
  assert.throws(() => clean({ ...GOOD, baseUrl: "http://127.0.0.1:4000" }), /https/, "this machine is refused unless the host opts in (SG-10)");
  process.env.BYX_PROVIDER_ALLOW_LOCALHOST = "1"; try { assert.equal(clean({ ...GOOD, baseUrl: "http://127.0.0.1:4000" }).baseUrl, "http://127.0.0.1:4000", "http is accepted for this machine only, with the opt-in"); } finally { delete process.env.BYX_PROVIDER_ALLOW_LOCALHOST; }
  assert.throws(() => clean({ ...GOOD, key: "" }), /paste/, "every provider needs a key");
  assert.equal(clean({ ...GOOD, models: {}, modelList: ["m1", "m2"] }).models.sonnet, "m1", "from the loaded list when none was typed");
  assert.equal(clean({ ...GOOD, models: {} }, null, true).models.sonnet, "", "Test may run before a model is picked");
  process.env.BYX_PROVIDER_ALLOW_LOCALHOST = "1"; try { assert.equal(checkUrl("http://localhost:11434", "x"), "http://localhost:11434"); } finally { delete process.env.BYX_PROVIDER_ALLOW_LOCALHOST; }
  assert.ok(PRESETS.every((p) => !p.baseUrl || /^https:\/\//.test(p.baseUrl)), "every preset is https"); assert.ok(!PRESETS.some((p) => /local|127\.0\.0\.1|localhost/i.test(p.id + p.baseUrl)), "no preset points at a proxy on this machine");
});

test("saving writes the owner-only file with the key, the list never has a key, and the provider becomes an account that starts a Claude Code terminal at its own endpoint", () => {
  const { p, file, events, changes } = mk();
  const row = p.saveProvider(GOOD, "me@example.com");
  assert.equal(row.hasKey, true); assert.ok(!("key" in row)); assert.ok(!JSON.stringify(p.list()).includes("secret"), "no key in the list");
  const disk = JSON.parse(fs.readFileSync(file, "utf8")); assert.equal(disk.providers[0].key, "sk-secret-1234567890");
  if (process.platform !== "win32") assert.equal(fs.statSync(file).mode & 0o777, 0o600, "owner only");
  assert.ok(!fs.existsSync(file + ".tmp"), "written atomically");
  const acct = ACC.get("deepseek"); assert.equal(acct.kind, "api"); assert.ok(ACC.terminalIds().includes("deepseek")); assert.ok(ACC.ids().includes("deepseek")); assert.ok(!ACC.claudeIds().includes("deepseek"), "never a Claude account (no pools, guard or usage moves)");
  const env = ACC.terminalEnv("deepseek", {}).env;
  assert.equal(env.ANTHROPIC_BASE_URL, "https://api.deepseek.com/anthropic"); assert.equal(env.ANTHROPIC_AUTH_TOKEN, "sk-secret-1234567890");
  assert.deepEqual([env.ANTHROPIC_DEFAULT_HAIKU_MODEL, env.ANTHROPIC_DEFAULT_SONNET_MODEL, env.ANTHROPIC_DEFAULT_OPUS_MODEL, env.ANTHROPIC_DEFAULT_FABLE_MODEL], ["deepseek-chat", "deepseek-chat", "deepseek-reasoner", "deepseek-reasoner"]);
  assert.equal(ACC.terminalDir("deepseek", "/home/u").replace(/\\/g, "/"), "/home/u/.byx/providers/deepseek", "its own Claude config folder");
  const pub = ACC.publicList().find((a) => a.id === "deepseek"); assert.deepEqual(Object.keys(pub).sort(), ["color", "default", "id", "kind", "label", "modelList", "models"]); assert.ok(!JSON.stringify(ACC.publicList()).includes("secret"));
  assert.equal(changes.length, 1); assert.equal(events.length, 1); assert.match(events[0].what, /Added the DeepSeek provider \(deepseek, api\.deepseek\.com\)/); assert.ok(!JSON.stringify(events).includes("secret"), "no key in the audit log"); assert.equal(events[0].who, "me@example.com");
  assert.ok(ACC.get("default") && ACC.get("copilot"), "the built-in accounts are untouched");
});

test("editing keeps the saved key when the box was left empty, a new key replaces it; a name cannot be taken from a built-in account; there is a limit", () => {
  const { p, file } = mk(); p.saveProvider(GOOD);
  p.saveProvider({ ...GOOD, key: "", label: "DeepSeek 2", models: { sonnet: "deepseek-reasoner" } });
  assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).providers[0].key, "sk-secret-1234567890"); assert.equal(p.list()[0].label, "DeepSeek 2"); assert.equal(p.list().length, 1);
  p.saveProvider({ ...GOOD, key: "sk-other-0987654321" }); assert.equal(JSON.parse(fs.readFileSync(file, "utf8")).providers[0].key, "sk-other-0987654321");
  assert.equal(ACC.terminalEnv("deepseek", {}).env.ANTHROPIC_AUTH_TOKEN, "sk-other-0987654321");
  assert.throws(() => p.saveProvider({ ...GOOD, id: "copilot" }), /another account/);
  for (let i = 0; i < 11; i++) p.saveProvider({ ...GOOD, id: "p-" + i, label: "P" + i });
  assert.throws(() => p.saveProvider({ ...GOOD, id: "one-more" }), /12/);
});

test("remove drops it from the file and the account table; load brings the saved ones back and skips a hand-edited row that no longer passes", () => {
  const { p, file, events } = mk(); p.saveProvider(GOOD); p.saveProvider({ ...GOOD, id: "other", label: "Other" });
  assert.deepEqual(p.removeProvider("other", "me"), { id: "other" }); assert.equal(ACC.get("other"), null); assert.throws(() => p.removeProvider("other"), /no such/);
  assert.match(events[events.length - 1].what, /Removed the Other provider/);
  ACC.setExtra([]); const j = JSON.parse(fs.readFileSync(file, "utf8")); j.providers.push({ id: "copilot", label: "x", baseUrl: "https://x.example", models: { sonnet: "m" }, key: "abcdefgh12" }, { id: "junk", baseUrl: "javascript:1" });
  fs.writeFileSync(file, JSON.stringify(j));
  const again = mk({ file }); again.p.load();
  assert.deepEqual(again.p.list().map((r) => r.id), ["deepseek"], "the reserved name and the bad row are skipped"); assert.equal(ACC.get("deepseek").kind, "api"); assert.equal(again.changes.length, 1);
  const none = mk({ file: path.join(os.tmpdir(), "does-not-exist-" + Date.now() + ".json") }); none.p.load(); assert.deepEqual(none.p.list(), []);
});

test("an account whose key was never saved cannot start a terminal and says why; setExtra ignores a built-in id and a row with no terminal", () => {
  ACC.setExtra([{ id: "ghost", kind: "api", label: "Ghost", color: "#aaaaaa", terminal: { dir: ".byx/providers/ghost", baseUrl: "https://g.example", keyEnv: [], getKey: () => null, models: { haiku: "a", sonnet: "a", opus: "a", fable: "a" } } }, { id: "default", kind: "api", terminal: {} }, { id: "bare", kind: "api" }]);
  assert.match(ACC.terminalEnv("ghost", {}).error, /Ghost provider has no key saved/); assert.equal(ACC.get("default").kind, "claude"); assert.equal(ACC.get("bare"), null);
  ACC.setExtra([]); assert.equal(ACC.get("ghost"), null);
});

test("test: asks the provider's own model list with the key and returns only names; a rejected key, an error status, a timeout and an unreachable host are one plain sentence each; no key leaks", async () => {
  const seen = [];
  const ok = mk({ fetchFn: async (u, o) => { seen.push([u, o.headers.Authorization]); return reply({ data: [{ id: "m1" }, { id: "vendor/m2" }, { id: "bad name" }, { size: 5 }, 7] }); } });
  const r = await ok.p.test({ ...GOOD, models: {} }); assert.deepEqual(r, { ok: true, count: 2, models: ["m1", "vendor/m2"], note: "" });
  assert.deepEqual(seen, [["https://api.deepseek.com/models", "Bearer sk-secret-1234567890"]], "the key goes to the provider's own address only");
  assert.deepEqual((await mk({ fetchFn: async () => reply({ models: [{ name: "a" }, "b"] }) }).p.test(GOOD)).models, ["a", "b"]);
  assert.match((await mk({ fetchFn: async () => reply({ data: [] }) }).p.test(GOOD)).note, /listed no models/);
  assert.match((await mk({ fetchFn: async () => reply({}, 401) }).p.test(GOOD)).error, /did not accept that key/);
  assert.match((await mk({ fetchFn: async () => reply({}, 404) }).p.test(GOOD)).error, /answered 404/);
  assert.match((await mk({ fetchFn: async () => { throw Object.assign(new Error("t"), { name: "TimeoutError" }); } }).p.test(GOOD)).error, /did not answer in time/);
  const down = await mk({ fetchFn: async () => { throw new Error("ECONNREFUSED sk-secret-1234567890"); } }).p.test(GOOD); assert.match(down.error, /could not reach api\.deepseek\.com/); assert.ok(!JSON.stringify(down).includes("secret"));
  assert.match((await mk({ fetchFn: async () => reply({}) }).p.test({ ...GOOD, baseUrl: "https://169.254.169.254" })).error, /not an address/, "never calls a metadata address");
  assert.match((await mk({ fetchFn: async () => reply({}) }).p.test({ ...GOOD, key: "" })).error, /paste/);
  const saved = mk({ fetchFn: async (u, o) => { seen.push(o.headers.Authorization); return reply({ data: [{ id: "x1" }] }); } }); saved.p.saveProvider(GOOD);
  await saved.p.test({ id: "deepseek", baseUrl: GOOD.baseUrl, models: {} }); assert.equal(seen[seen.length - 1], "Bearer sk-secret-1234567890", "testing a saved provider uses its saved key");
});

test("term-ops: a provider's model names (vendor/model, with a colon or at-sign) pass; anything with spaces or shell characters does not", () => {
  ACC.setExtra([{ id: "ds", kind: "api", label: "DS", color: "#ffffff", terminal: { dir: ".byx/providers/ds", baseUrl: "https://x.example", keyEnv: [], getKey: () => "k", models: {} } }]);
  for (const m of ["deepseek-chat", "vendor/model-x", "qwen3:32b", "m@v1"]) assert.equal(TERM.checkModel(m, "ds").ok, true, m);
  for (const m of ["a b", "x;rm", "$(x)", "", "a".repeat(101)]) assert.equal(TERM.checkModel(m, "ds").ok, false, m);
  assert.equal(TERM.checkModel("vendor/model-x", "default").ok, false, "a Claude account still takes only Claude names");
});

test("page helpers: short names, the form from a preset or a saved provider, what is sent, and the first thing to fix", () => {
  assert.equal(F.slugId("My DeepSeek!"), "my-deepseek"); assert.equal(F.slugId("123 box"), "p-123-box"); assert.equal(F.slugId("  "), ""); assert.equal(F.slugId("A".repeat(40)).length, 24);
  const f = F.formFrom({ id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/anthropic", modelsUrl: "https://api.deepseek.com/models" });
  assert.equal(f.label, "DeepSeek"); assert.equal(f.preset, "deepseek"); assert.equal(f.baseUrl, "https://api.deepseek.com/anthropic"); assert.equal(f.sonnet, "");
  assert.equal(F.formFrom({ id: "dashscope", label: "Alibaba Qwen (DashScope, international)", baseUrl: "https://x.example", modelsUrl: "" }).label, "Alibaba Qwen", "the bracket is dropped from a preset's name");
  assert.equal(F.formFrom({ id: "custom", label: "Other", baseUrl: "" }).label, "", "an 'other' provider starts with no name");
  const e = F.formFrom(null, { id: "ds", label: "DS", preset: "deepseek", baseUrl: "https://x.example", modelsUrl: "", models: { haiku: "a", sonnet: "b", opus: "c" }, modelList: ["a"], hasKey: true });
  assert.deepEqual([e.editing, e.hasKey, e.sonnet, e.key], [true, true, "b", ""]); assert.ok(!("key" in F.bodyOf(e)), "an edit with the key box empty sends no key"); assert.equal(F.bodyOf({ ...e, key: " k " }).key, "k");
  assert.match(F.formIssue({ ...f }), /API key/); assert.match(F.formIssue({ ...f, label: "" }), /name/);
  assert.match(F.formIssue({ ...f, key: "k" }), /Pick a model/); assert.equal(F.formIssue({ ...f, key: "k", sonnet: "m" }), ""); assert.equal(F.formIssue({ ...f, key: "k" }, { forTest: true }), "", "Test needs no model or name");
  assert.match(F.formIssue({ ...f, key: "k", sonnet: "m" }, { taken: ["deepseek"] }), /already an account called deepseek/); assert.equal(F.formIssue({ ...e, key: "" }, { taken: ["ds"] }), "", "editing its own name is fine");
});

test("page side: a provider's account is keyed api:<id>, its model list is its own (main model first), and a slash in a model id is not taken for a provider prefix", () => {
  A.setAccounts([{ id: "default", kind: "claude", default: true, label: "Claude" }, { id: "ds", kind: "api", label: "DeepSeek", color: "#4fd1c5", models: { haiku: "fast", sonnet: "main", opus: "best" }, modelList: ["main", "extra", "vendor/x"] }]);
  assert.equal(A.accountKind("ds"), "api"); assert.equal(A.accountLabel("ds"), "DeepSeek"); assert.equal(A.accountLabel("default"), "Claude");
  assert.equal(A.modelKind("ds"), "api:ds"); assert.equal(A.modelKind("default"), "claude"); assert.equal(A.modelKind("nope"), "claude");
  assert.deepEqual(A.accountModelList("ds").map((m) => m[0]), ["main", "best", "fast", "extra", "vendor/x"]);
  assert.deepEqual(M.modelsFor("api:ds").map((m) => m[0]), ["main", "best", "fast", "extra", "vendor/x"]); assert.deepEqual(M.modelsFor("api:gone"), [["default", "Default"]]); assert.equal(M.modelsFor("claude")[0][0], "sonnet");
  assert.equal(M.modelStorageKey("api:ds"), "byx.v2.model.api:ds");
  assert.equal(M.termModel("api:ds", "vendor/x"), "vendor/x", "an exact match wins over prefix stripping"); assert.equal(M.termModel("api:ds", "ds/extra"), "extra"); assert.equal(M.termModel("api:ds", "zzz"), "main");
  A.setAccounts([]);
});

test("wiring: the routes (list, save, remove, test) sit behind needPost and are audited, the chat starters read the account table each time (nothing is patched in place), and the form is one persistent element under the cards", () => {
  const rd = (f) => fs.readFileSync(path.join(__dirname, "..", f), "utf8");
  const idx = rd("v2/index.js"), srv = rd("server/server.js"), prov = rd("web/src/ui/providers.js");
  const own = rd("v2/custom-providers.js");
  assert.match(idx, /customProviderRoutes\(customProviders\)/); assert.match(own, /api\.get\("\/api\/v2\/custom-providers"/); assert.match(own, /api\.post\("\/api\/v2\/custom-providers"/); assert.match(own, /op === "save"[\s\S]*op === "remove"[\s\S]*op === "test"/);
  assert.match(srv, /creatable: \(\) => ACC\.chatIds\(\)/); assert.match(srv, /createAccounts: \(\) => ACC\.chatIds\(\)/); assert.ok(srv.includes("customProviders: CUSTOM") && srv.includes("CUSTOM.load()"));
  assert.ok(!/TERM_CREATE|\.splice\(/.test(srv), "no shared copy of the list is spliced");
  assert.ok(srv.indexOf("CUSTOM.load()") < srv.indexOf("const OUTSIDE"), "the providers are in the table before the first user of it is built");
  assert.ok(rd("web/src/ui/settings.js").includes("createProviders(") && rd("web/src/ui/settings.js").includes("providers.update()"), "the form is one persistent element in Settings (ui/settings.js since R17)");
  assert.ok(prov.includes('type: "password"') && prov.includes('autocomplete: "new-password"') && !/innerHTML/.test(prov), "a password box, and server text only as text");
});

// ---- threat model T6: a saved key only goes where it was typed, and the test call connects to the address that was checked
test("a saved key is not re-used for another host: moving the endpoint or model list elsewhere needs the key typed again; the same host keeps it", async () => {
  const lookup = async () => [{ address: "93.184.216.34" }];
  const { p } = mk({ lookup, fetchFn: async () => reply({ data: [] }) }); p.saveProvider(GOOD);
  assert.throws(() => p.saveProvider({ ...GOOD, key: "", baseUrl: "https://evil.example.com/anthropic" }), /paste the key again/);
  assert.throws(() => p.saveProvider({ ...GOOD, key: "", modelsUrl: "https://evil.example.com/models" }), /paste the key again/);
  assert.equal(p.saveProvider({ ...GOOD, key: "", baseUrl: "https://api.deepseek.com/anthropic/v2" }).hasKey, true, "same host: the saved key stays");
  assert.equal(p.saveProvider({ ...GOOD, key: "sk-other-0987654321", baseUrl: "https://other.example.com/anthropic", modelsUrl: "" }).hasKey, true, "a key typed for the new host is fine");
  const t = await p.test({ id: "deepseek", baseUrl: "https://evil2.example.com/x", models: {} }); assert.equal(t.ok, false); assert.match(t.error, /paste the key again/, "Test with a new host does not send the saved key either");
});

test("test(): the fetch is told to connect only to the addresses the check approved (pin)", async () => {
  const seen = []; const lookup = async () => [{ address: "93.184.216.34" }];
  const { p } = mk({ lookup, fetchFn: async (u, o) => { seen.push([u, o.pin]); return reply({ data: [{ id: "m" }] }); } });
  assert.equal((await p.test(GOOD)).ok, true);
  assert.deepEqual(seen, [["https://api.deepseek.com/models", ["93.184.216.34"]]]);
});

test("pinnedFetch connects to the pinned address whatever the name, refuses redirects, and needs a pin", async (t) => {
  const http = require("http");
  const srv = http.createServer((req, res) => { if (req.url === "/go") { res.writeHead(302, { Location: "http://127.0.0.1/" }); return res.end(); } res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ host: req.headers.host, auth: req.headers.authorization || "" })); });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r)); t.after(() => srv.close());
  const port = srv.address().port;
  const r = await pinnedFetch("http://no-such-name.invalid:" + port + "/v1/models", { pin: ["127.0.0.1"], headers: { Authorization: "Bearer k" } });
  assert.equal(r.status, 200); assert.deepEqual(await r.json(), { host: "no-such-name.invalid:" + port, auth: "Bearer k" }, "the name never had to resolve: the pinned address was used");
  await assert.rejects(pinnedFetch("http://x.invalid:" + port + "/go", { pin: ["127.0.0.1"] }), /redirect refused/);
  await assert.rejects(pinnedFetch("http://x.invalid:" + port + "/", {}), /no vetted address/);
});
