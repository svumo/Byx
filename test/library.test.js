const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createLibrary, redactServer, frontmatter } = require("../server/library");

function fixture() {
  const r = fs.mkdtempSync(path.join(os.tmpdir(), "lib-"));
  fs.mkdirSync(path.join(r, "skills", "tldr"), { recursive: true });
  fs.writeFileSync(path.join(r, "skills", "tldr", "SKILL.md"), "---\nname: tldr\ndescription: Give a short summary\n  across two lines\n---\n# TLDR\nbody");
  fs.writeFileSync(path.join(r, "skills", "tldr", "extra.txt"), "x");
  fs.mkdirSync(path.join(r, "skills", "noheader"), { recursive: true });
  fs.writeFileSync(path.join(r, "skills", "noheader", "SKILL.md"), "# Only a heading\ntext");
  fs.mkdirSync(path.join(r, "commands"), { recursive: true });
  fs.writeFileSync(path.join(r, "commands", "deploy.md"), "---\ndescription: Deploy it\n---\nrun");
  fs.mkdirSync(path.join(r, "mcp"), { recursive: true });
  fs.writeFileSync(path.join(r, "mcp", "claude-user.json"), JSON.stringify({ mcpServers: { rea: { command: "rea", args: ["--api-key", "abc123", "--port", "9"], env: { TOKEN: "supersecret" } }, web: { url: "https://x.example/mcp?api_key=zzz&a=1", headers: { Authorization: "Bearer q" } } } }));
  fs.mkdirSync(path.join(r, "plugins", "claude"), { recursive: true });
  fs.writeFileSync(path.join(r, "plugins", "claude", "installed_plugins.json"), JSON.stringify({ plugins: { "vercel@claude-plugins-official": [{}] } }));
  fs.writeFileSync(path.join(r, "_provenance.json"), JSON.stringify({ skills: { tldr: [{ tag: "claude", path: "C:\\x" }, { tag: "codex", path: "D:\\y" }] } }));
  return r;
}

test("frontmatter joins continuation lines and strips quotes", () => {
  const fm = frontmatter('---\nname: "a"\ndescription: one\n  two\n---\nbody');
  assert.equal(fm.name, "a"); assert.equal(fm.description, "one two");
});

test("redactServer hides env/header values and secret-looking args and url params", () => {
  const s = redactServer({ command: "x", args: ["--api-key", "abc", "--port", "9", "--token=zzz", "sk-live-1"], env: { A: "1" }, headers: { Authorization: "Bearer q" }, url: "https://u:p@h/x?api_key=zzz&a=1" });
  assert.deepEqual(s.env, { A: "•••" }); assert.deepEqual(s.headers, { Authorization: "•••" });
  assert.deepEqual(s.args, ["--api-key", "•••", "--port", "9", "--token=•••", "•••"]);
  assert.ok(!/zzz|u:p/.test(s.url)); assert.ok(s.url.includes("a=1"));
});

test("scan lists every kind, marks nothing installed, and never leaks secrets", () => {
  const lib = createLibrary(fixture()); const r = lib.scan();
  assert.equal(r.installed, false);
  assert.deepEqual(r.counts, { skill: 2, command: 1, mcp: 2, plugin: 1 });
  const tldr = r.items.find((i) => i.id === "tldr");
  assert.equal(tldr.description, "Give a short summary across two lines");
  assert.deepEqual(tldr.sources, ["claude", "codex"]); assert.equal(tldr.files, 2);
  assert.equal(r.items.find((i) => i.id === "noheader").description, "Only a heading");
  const blob = JSON.stringify(r);
  for (const s of ["abc123", "supersecret", "zzz", "Bearer q"]) assert.ok(!blob.includes(s), "leaked " + s);
});

test("read returns skill text and refuses traversal / odd names", () => {
  const lib = createLibrary(fixture());
  const ok = lib.read("skill", "tldr"); assert.ok(ok.ok && ok.text.includes("# TLDR")); assert.deepEqual(ok.files.sort(), ["SKILL.md", "extra.txt"]);
  for (const bad of ["..", "../x", "a/b", "a\\b", "", "x".repeat(200)]) assert.equal(lib.read("skill", bad).ok, false, bad);
  assert.equal(lib.read("command", "../skills/tldr/SKILL.md").ok, false);
  assert.equal(lib.read("mcp", "x").ok, false);
});

// ---- add to project / delete ------------------------------------------------------------------------------------------
function withExtras() {
  const r = fixture();
  fs.writeFileSync(path.join(r, "mcp", "extra.json"), JSON.stringify({ mcpServers: { "good.server": { command: "npx", args: ["-y", "pkg"], env: { Z_AI_API_KEY: "secret-value-123", Z_AI_MODE: "ZAI" }, headers: { Authorization: "Bearer abcdefghijklmnopqrstuvwxyz0123" } } } }));
  fs.mkdirSync(path.join(r, "agents"), { recursive: true }); fs.writeFileSync(path.join(r, "agents", "reviewer.md"), "---\nname: reviewer\n---\nreview");
  fs.writeFileSync(path.join(r, "commands", "git__sync.md"), "---\ndescription: sync\n---\nx");
  return r;
}
const proj = () => fs.mkdtempSync(path.join(os.tmpdir(), "project-"));

test("install skill: byx and claude targets, dup suffix stripped, never overwrites", () => {
  const lib = createLibrary(withExtras()), P = proj();
  const a = lib.install("skill", "tldr", P, "byx"); assert.equal(a.ok, true); assert.equal(a.path, ".byx/skills/tldr");
  assert.ok(fs.existsSync(path.join(P, ".byx/skills/tldr/SKILL.md")) && fs.existsSync(path.join(P, ".byx/skills/tldr/extra.txt")));
  const b = lib.install("skill", "tldr", P, "claude"); assert.equal(b.path, ".claude/skills/tldr");
  const again = lib.install("skill", "tldr", P, "byx"); assert.equal(again.ok, false); assert.match(again.error, /already in this project/);
});

test("install command/agent: byx flattens nested names, claude restores the folder", () => {
  const lib = createLibrary(withExtras()), P = proj();
  assert.equal(lib.install("command", "git__sync.md", P, "byx").path, ".byx/prompts/git-sync.md");
  assert.equal(lib.install("command", "git__sync.md", P, "claude").path, ".claude/commands/git/sync.md");
  assert.equal(lib.install("agent", "reviewer.md", P, "byx").path, ".byx/agents/reviewer.md");
  assert.equal(lib.install("agent", "reviewer.md", P, "claude").path, ".claude/agents/reviewer.md");
});

test("install mcp: secrets become ${VAR} references, plain values stay, existing servers are kept, repeat is refused", () => {
  const lib = createLibrary(withExtras()), P = proj();
  fs.mkdirSync(path.join(P, ".byx")); fs.writeFileSync(path.join(P, ".byx/mcp.json"), JSON.stringify({ mcpServers: { mine: { command: "x" } }, other: 1 }));
  const r = lib.install("mcp", "extra::good.server", P, "byx"); assert.equal(r.ok, true); assert.deepEqual(r.needsEnv.sort(), ["AUTHORIZATION", "Z_AI_API_KEY"]);
  const cfg = JSON.parse(fs.readFileSync(path.join(P, ".byx/mcp.json"), "utf8")); const s = cfg.mcpServers.good_server;
  assert.equal(s.env.Z_AI_API_KEY, "${Z_AI_API_KEY}"); assert.equal(s.env.Z_AI_MODE, "ZAI"); assert.equal(s.headers.Authorization, "Bearer ${AUTHORIZATION}");
  assert.ok(cfg.mcpServers.mine && cfg.other === 1, "existing content preserved");
  assert.ok(!fs.readFileSync(path.join(P, ".byx/mcp.json"), "utf8").includes("secret-value-123"), "raw secret never written");
  assert.equal(lib.install("mcp", "extra::good.server", P, "byx").ok, false);
  assert.equal(lib.install("mcp", "extra::good.server", P, "claude").path, ".mcp.json");
});

test("install mcp refuses servers whose secrets sit in args or the url (cannot be referenced)", () => {
  const lib = createLibrary(withExtras()), P = proj();
  assert.match(lib.install("mcp", "claude-user::rea", P, "byx").error, /command-line arguments/);
  assert.match(lib.install("mcp", "claude-user::web", P, "byx").error, /url contains a secret/);
  assert.equal(fs.existsSync(path.join(P, ".byx")), false, "nothing written when refused");
});

test("install rejects bad names, unknown targets, missing projects, plugins", () => {
  const lib = createLibrary(withExtras()), P = proj();
  for (const bad of ["..", "../tldr", "a/b"]) assert.equal(lib.install("skill", bad, P, "byx").ok, false, bad);
  for (const t of ["../../etc", "constructor", "__proto__", "toString", undefined]) assert.equal(lib.install("skill", "tldr", P, t).ok, false, String(t));
  assert.equal(lib.install("skill", "tldr", path.join(P, "nope"), "byx").ok, false);
  assert.equal(lib.install("plugin", "claude::x", P, "byx").ok, false);
  assert.deepEqual(fs.readdirSync(P), [], "nothing written for any refusal");
});

test("remove deletes from the library only and keeps provenance in step", () => {
  const root = withExtras(), lib = createLibrary(root), P = proj();
  lib.install("skill", "tldr", P, "byx");
  assert.equal(lib.remove("skill", "tldr").ok, true);
  assert.equal(fs.existsSync(path.join(root, "skills", "tldr")), false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, "_provenance.json"), "utf8")).skills.tldr, undefined);
  assert.ok(fs.existsSync(path.join(P, ".byx/skills/tldr/SKILL.md")), "the copy already added to a project is untouched");
  assert.equal(lib.remove("command", "deploy.md").ok, true); assert.equal(lib.remove("agent", "reviewer.md").ok, true);
  assert.equal(lib.remove("mcp", "extra::good.server").ok, true); assert.equal(fs.existsSync(path.join(root, "mcp", "extra.json")), false, "emptied mcp file is removed");
  assert.equal(lib.remove("mcp", "claude-user::web").ok, true); assert.ok(fs.existsSync(path.join(root, "mcp", "claude-user.json")), "file with servers left stays");
  assert.equal(lib.remove("plugin", "claude::vercel@claude-plugins-official").ok, true);
  const left = lib.scan().counts; assert.equal(left.plugin, undefined); assert.equal(left.skill, 1);
});

test("remove refuses traversal and unknown items", () => {
  const root = withExtras(), lib = createLibrary(root);
  for (const bad of ["..", "../skills", "a/b", "nope"]) assert.equal(lib.remove("skill", bad).ok, false, bad);
  assert.equal(lib.remove("mcp", "no-separator").ok, false); assert.equal(lib.remove("bogus", "x").ok, false);
  assert.ok(fs.existsSync(path.join(root, "skills", "tldr")));
});

test("missing library root is reported, not thrown", () => {
  const r = createLibrary(path.join(os.tmpdir(), "does-not-exist-" + Date.now())).scan();
  assert.equal(r.exists, false); assert.deepEqual(r.items, []);
});
