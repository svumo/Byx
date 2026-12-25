// Multiple accounts of one tool (src/accounts/detect.ts): the login folders already in the home folder (~/.claude-<name>, ~/.codex-<name>, ~/.copilot-<name>), which login
// each holds (the email or user name only, never a token), and two folders signed in to the same login. A fake home with several folders; Windows paths go through path.join.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const D = require("../src/accounts/detect.ts");

const HIDDEN = ["fake", "api", "key", "never", "shown"].join("-"), TOKEN = ["fake", "token", "never", "shown"].join("_");      // built at run time: no key-shaped text in the tree
const oauth = (email, acc, org, orgName) => ({ numStartups: 3, primaryApiKey: HIDDEN, projects: { "/x": { history: ["hello"] } }, oauthAccount: { accountUuid: acc, emailAddress: email, organizationUuid: org, organizationName: orgName, displayName: "Someone" } });
test("ownKey: yes or no only, a key of any kind or a settings file that cannot be read counts as yes", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "byx-own-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const dir = (name, settings, claude) => {
    const d = path.join(home, name); fs.mkdirSync(d, { recursive: true });
    if (settings !== undefined) fs.writeFileSync(path.join(d, "settings.json"), typeof settings === "string" ? settings : JSON.stringify(settings));
    if (claude) fs.writeFileSync(path.join(d, ".claude.json"), JSON.stringify(claude));
    return d;
  };
  assert.equal(D.ownKey(dir("plain"), { home }), false, "no settings.json");
  assert.equal(D.ownKey(dir("other", { env: { FOO: "1" } }, { oauthAccount: {} }), { home }), false);
  for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]) assert.equal(D.ownKey(dir(k, { env: { [k]: "1" } }), { home }), true, k);
  for (const k of ["CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX", "CLAUDE_CODE_USE_FOUNDRY"]) assert.equal(D.ownKey(dir("off-" + k, { env: { [k]: "0" } }), { home }), false, k + " switched off");
  assert.equal(D.ownKey(dir("helper", { apiKeyHelper: "x" }), { home }), true);
  assert.equal(D.ownKey(dir("primary", {}, { primaryApiKey: HIDDEN }), { home }), true);
  assert.equal(D.ownKey(dir("broken", "{ not json"), { home }), true);
  dir(".claude", {}); assert.equal(D.ownKey(null, { home }), false);
  fs.writeFileSync(path.join(home, ".claude.json"), JSON.stringify({ primaryApiKey: HIDDEN }));
  assert.equal(D.ownKey(null, { home }), true, "the default login reads ~/.claude.json");
});

function fakeHome(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "byx-detect-"));
  t.after(() => { try { fs.chmodSync(path.join(home, ".codex-work", "auth.json"), 0o600); } catch {} fs.rmSync(home, { recursive: true, force: true }); D._forget(); });
  const put = (rel, body) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, typeof body === "string" ? body : JSON.stringify(body)); };
  fs.mkdirSync(path.join(home, ".claude", "projects"), { recursive: true }); put(".claude/settings.json", {});
  put(".claude.json", oauth("me@example.com", "acc-1", "org-1", "Personal"));                    // the default login (no CLAUDE_CONFIG_DIR): ~/.claude.json
  put(".claude-work/.claude.json", oauth("work@example.com", "acc-2", "org-2", "Work Org"));
  put(".claude-work/.credentials.json", { claudeAiOauth: { accessToken: HIDDEN } });
  put(".claude-play/.claude.json", oauth("work@example.com", "acc-2", "org-2", "Work Org"));       // the same login as work: a duplicate
  put(".claude-new/.claude.json", { numStartups: 1 });                                              // made by claude, never signed in
  fs.mkdirSync(path.join(home, ".claude-api", "projects"), { recursive: true }); put(".claude-api/settings.json", { env: {} });   // a folder used with an API provider
  put(".claude-plugin/inbox/a.txt", "x");                                                           // only shares the name: not a Claude Code folder
  put(".claude.json.backup", "{}");                                                                 // a file, not a folder
  put(".codex-work/auth.json", { tokens: { access_token: TOKEN } }); put(".codex-work/config.toml", "");
  put(".codex-new/config.toml", "");
  put(".copilot-me/config.json", { last_logged_in_user: { host: "https://github.com", login: "octo-me" }, copilot_tokens: { x: TOKEN } });
  put(".copilot-ghe/config.json", { logged_in_users: [{ host: "https://ghe.example.com", login: "octo" }] });
  fs.mkdirSync(path.join(home, ".copilot-empty"));                                                 // empty: not one copilot made
  put("not-a-tool/.claude.json", {});
  return home;
}

test("scanFolders: every real tool folder in the home folder, by kind then name, with the name after the dash; look-alikes are left out", (t) => {
  const home = fakeHome(t);
  const got = D.scanFolders(home).map((f) => f.kind + ":" + f.name + ":" + f.suffix);
  assert.deepEqual(got, ["claude:.claude:", "claude:.claude-api:api", "claude:.claude-new:new", "claude:.claude-play:play", "claude:.claude-work:work", "codex:.codex-new:new", "codex:.codex-work:work", "copilot:.copilot-ghe:ghe", "copilot:.copilot-me:me"]);
  assert.equal(D.scanFolders(home).find((f) => f.name === ".claude-work").dir, path.join(home, ".claude-work"), "the full path, joined the platform's way");
  assert.deepEqual(D.scanFolders(path.join(home, "nope")), [], "no home folder: nothing, no throw");
});

test("scanFolders and identityOf never change anything in the folders", (t) => {
  const home = fakeHome(t);
  const snap = () => D.scanFolders(home).map((f) => f.dir + "|" + fs.readdirSync(f.dir).sort().join(",") + "|" + fs.readdirSync(f.dir).map((n) => fs.statSync(path.join(f.dir, n)).mtimeMs).join(",")).join("\n");
  const before = snap();
  for (const f of D.scanFolders(home)) D.identityOf(f.kind, f.dir, { home });
  assert.equal(snap(), before);
});

test("identityOf (Claude): the email, organisation and the ids that tell two logins apart; the default login is ~/.claude.json; no token or key ever comes back", (t) => {
  const home = fakeHome(t);
  const w = D.identityOf("claude", path.join(home, ".claude-work"), { home });
  assert.deepEqual(w, { signedIn: true, who: "work@example.com", org: "Work Org", key: "claude:acc-2/org-2" });
  assert.deepEqual(D.identityOf("claude", null, { home }), { signedIn: true, who: "me@example.com", org: "Personal", key: "claude:acc-1/org-1" }, "no folder set: Claude Code's own ~/.claude.json");
  assert.equal(D.identityOf("claude", path.join(home, ".claude-new"), { home }).signedIn, false, "made by claude but never signed in");
  assert.equal(D.identityOf("claude", path.join(home, ".claude-api"), { home }).signedIn, false, "no .claude.json at all");
  const all = JSON.stringify(D.scanFolders(home).map((f) => D.identityOf(f.kind, f.dir, { home })));
  assert.ok(!all.includes(HIDDEN) && !all.includes(TOKEN) && !all.includes("hello"), "only the identity fields leave the module");
});

test("identityOf (Copilot): the GitHub user name (and the host when it is not github.com); Codex: signed in or not from auth.json being there, never opened", (t) => {
  const home = fakeHome(t);
  assert.deepEqual(D.identityOf("copilot", path.join(home, ".copilot-me"), { home }), { signedIn: true, who: "octo-me", org: "", key: "copilot:https://github.com/octo-me" });
  assert.equal(D.identityOf("copilot", path.join(home, ".copilot-ghe"), { home }).who, "octo (ghe.example.com)");
  assert.equal(D.identityOf("copilot", path.join(home, ".copilot-empty"), { home }).signedIn, null, "no config.json: not known (the login may be in the system's credential store)");
  const auth = path.join(home, ".codex-work", "auth.json");
  if (process.platform !== "win32") fs.chmodSync(auth, 0o000);      // unreadable: the answer still comes, because the file is never opened
  assert.deepEqual(D.identityOf("codex", path.join(home, ".codex-work"), { home }), { signedIn: true, who: "", org: "", key: "" });
  assert.equal(D.identityOf("codex", path.join(home, ".codex-new"), { home }).signedIn, false);
});

test("identityOf reads a settings file again only when it changes, and survives a broken one", (t) => {
  const home = fakeHome(t), f = path.join(home, ".claude-new", ".claude.json");
  assert.equal(D.identityOf("claude", path.dirname(f), { home }).signedIn, false);
  fs.writeFileSync(f, JSON.stringify(oauth("new@example.com", "acc-9", "org-9", "")) + "   ");      // a sign-in finished: the file changed (size)
  assert.equal(D.identityOf("claude", path.dirname(f), { home }).who, "new@example.com");
  fs.writeFileSync(f, "{ not json");
  assert.deepEqual(D.identityOf("claude", path.dirname(f), { home }), D.UNKNOWN, "broken: not known, no throw");
});

test("sameLogin: each id with the other ids on the very same login; an unknown login never matches", () => {
  const m = D.sameLogin([{ id: "work", key: "claude:acc-2/org-2" }, { id: "play", key: "claude:acc-2/org-2" }, { id: "default", key: "claude:acc-1/org-1" }, { id: "codex", key: "" }, { id: "cx2", key: "" }]);
  assert.deepEqual(m.get("work"), ["play"]); assert.deepEqual(m.get("play"), ["work"]); assert.deepEqual(m.get("default"), []); assert.deepEqual(m.get("codex"), []); assert.deepEqual(m.get("cx2"), []);
  assert.notEqual(D.identityOf("claude", null, { home: "/nowhere" }).key, "x");
});

// A folder that routes Claude Code to Z.ai's GLM models (owner, Windows, ~/.claude-zai, 2026-11-30): its settings.json sets env.ANTHROPIC_BASE_URL to Z.ai and a token, and its
// .claude.json still carries the oauthAccount copied from the main folder. It must read as that provider with its models, never as the copied login, and the token never comes out.
test("routeOf: a folder whose settings.json points Claude Code at another host is that provider, with its models and only whether a key is set; identityOf gives no login for it", (t) => {
  const home = fakeHome(t);
  const put = (rel, body) => { const f = path.join(home, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(body)); };
  put(".claude-zai/.claude.json", oauth("me@example.com", "acc-1", "org-1", "Personal"));      // copied from the main folder
  put(".claude-zai/settings.json", { model: "glm-5.1", modelPicker: ["glm-5.1", { model: "glm-4.7-air" }, "bad model; x"], env: { ANTHROPIC_BASE_URL: "https://api.z.ai/api/anthropic", ANTHROPIC_AUTH_TOKEN: TOKEN, API_TIMEOUT_MS: "3000000" } });
  put(".claude-cn/.claude.json", oauth("me@example.com", "acc-1", "org-1", "Personal"));
  put(".claude-cn/settings.json", { env: { ANTHROPIC_BASE_URL: "https://open.bigmodel.cn/api/anthropic", ANTHROPIC_DEFAULT_SONNET_MODEL: "glm-5.1" } });
  put(".claude-proxy/settings.json", { env: { ANTHROPIC_BASE_URL: "http://llm.example.test:8080/v1", ANTHROPIC_API_KEY: HIDDEN } }); fs.mkdirSync(path.join(home, ".claude-proxy", "projects"));
  put(".claude-anth/.claude.json", oauth("work@example.com", "acc-2", "org-2", "Work Org"));
  put(".claude-anth/settings.json", { env: { ANTHROPIC_BASE_URL: "https://api.anthropic.com" } });      // Anthropic's own host: a normal login
  const zai = path.join(home, ".claude-zai");
  assert.deepEqual(D.routeOf(zai, { home }), { provider: "Z.ai GLM", host: "api.z.ai", models: ["glm-5.1", "glm-4.7-air"], keySet: true });
  assert.deepEqual(D.identityOf("claude", zai, { home }), { signedIn: true, who: "", org: "", key: "" }, "not the copied login: no email, no key to match another folder with");
  assert.deepEqual(D.routeOf(path.join(home, ".claude-cn"), { home }), { provider: "Z.ai GLM", host: "open.bigmodel.cn", models: ["glm-5.1"], keySet: false }, "bigmodel.cn is Z.ai's address in mainland China");
  assert.equal(D.identityOf("claude", path.join(home, ".claude-cn"), { home }).signedIn, null, "no key in its settings: not known (it may come from elsewhere)");
  assert.deepEqual(D.routeOf(path.join(home, ".claude-proxy"), { home }), { provider: "Custom endpoint llm.example.test", host: "llm.example.test", models: [], keySet: true });
  assert.equal(D.routeOf(path.join(home, ".claude-anth"), { home }), null); assert.equal(D.identityOf("claude", path.join(home, ".claude-anth"), { home }).key, "claude:acc-2/org-2");
  assert.equal(D.routeOf(path.join(home, ".claude-api"), { home }), null, "env with no endpoint: not routed"); assert.equal(D.routeOf(path.join(home, ".claude-new"), { home }), null, "no settings.json");
  assert.equal(D.routeOf(null, { home }), null, "the default login reads ~/.claude/settings.json");
  const rows = D.scanFolders(home).filter((f) => f.kind === "claude").map((f) => ({ id: f.name, key: D.identityOf("claude", f.dir, { home }).key }));
  assert.deepEqual(D.sameLogin(rows).get(".claude-zai"), [], "never the same login as the folder it was copied from"); assert.deepEqual(D.sameLogin(rows).get(".claude-cn"), []);
  assert.deepEqual(D.sameLogin(rows).get(".claude-play"), [".claude-anth", ".claude-work"], "a real duplicate still is");
  const all = JSON.stringify(D.scanFolders(home).map((f) => [D.identityOf(f.kind, f.dir, { home }), f.kind === "claude" ? D.routeOf(f.dir, { home }) : null]));
  assert.ok(!all.includes(TOKEN) && !all.includes(HIDDEN), "the key never leaves the module");
  assert.equal(D.providerName("z.ai"), "Z.ai GLM"); assert.equal(D.providerName("notz.ai"), "Custom endpoint notz.ai"); assert.equal(D.providerName(""), "Custom endpoint");
});

test("ownAccessOf: a Claude folder whose settings.json brings its own way in (a key helper, a key or token, Bedrock or Vertex) says yes, and only yes or no", (t) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "byx-detect-")); t.after(() => { fs.rmSync(home, { recursive: true, force: true }); D._forget(); });
  const dir = (name, settings) => { const d = path.join(home, name); fs.mkdirSync(d, { recursive: true }); if (settings !== undefined) fs.writeFileSync(path.join(d, "settings.json"), typeof settings === "string" ? settings : JSON.stringify(settings)); return d; };
  const yes = { helper: { apiKeyHelper: "/usr/local/bin/get-key" }, key: { env: { ANTHROPIC_API_KEY: HIDDEN } }, token: { env: { ANTHROPIC_AUTH_TOKEN: TOKEN } }, tokenAnth: { env: { ANTHROPIC_AUTH_TOKEN: TOKEN, ANTHROPIC_BASE_URL: "https://api.anthropic.com" } },
    bedrock: { env: { CLAUDE_CODE_USE_BEDROCK: "1" } }, vertex: { env: { CLAUDE_CODE_USE_VERTEX: "true" } }, bedrockNum: { env: { CLAUDE_CODE_USE_BEDROCK: 1 } } };
  for (const [name, s] of Object.entries(yes)) {
    const got = D.ownAccessOf(dir(".claude-" + name, s), { home });
    assert.equal(got, true, name); assert.equal(D.identityOf("claude", path.join(home, ".claude-" + name), { home }).signedIn, false, name + ": still no Claude login in it");
  }
  const no = { empty: {}, model: { model: "opus", env: { ANTHROPIC_MODEL: "x" } }, off: { env: { CLAUDE_CODE_USE_BEDROCK: "0", CLAUDE_CODE_USE_VERTEX: "", ANTHROPIC_API_KEY: "  " } }, broken: "{half", list: "[1]" };
  for (const [name, s] of Object.entries(no)) assert.equal(D.ownAccessOf(dir(".claude-" + name, s), { home }), false, name);
  assert.equal(D.ownAccessOf(dir(".claude-none"), { home }), false, "no settings.json");
  assert.equal(D.ownAccessOf(null, { home }), false); dir(".claude", { apiKeyHelper: "x" }); assert.equal(D.ownAccessOf(null, { home }), true, "the default login: ~/.claude/settings.json");
  const d = dir(".claude-later", {}); assert.equal(D.ownAccessOf(d, { home }), false);
  fs.writeFileSync(path.join(d, "settings.json"), JSON.stringify({ env: { ANTHROPIC_API_KEY: HIDDEN } })); assert.equal(D.ownAccessOf(d, { home }), true, "a changed file is read again");
});
