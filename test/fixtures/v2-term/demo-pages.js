"use strict";
// The pages beside the chats for the README pictures (BYX_FAKE_DEMO=1 on fake-server.js): Workflows with a run that waits for an approval, the Library with its setup map, MCP servers
// and skills, the Memory notes, the added providers, the SSH machines and the model lists. Same four made-up projects and accounts as demo-data.js, placeholder names only.
// Read only, but for the setup map, which keeps the small state of its fixture. Nothing here is used by the real server.
//   create(now, D) -> { answer(method, path, query, body) -> { status, body } | null, models(account) -> the v2_models answer }
const { createSetupFixture, LONG_NAME } = require("./setup-map-fixture.js");

const HOME = "/home/you/", P = HOME + "projects/";

function create(now, D) {
  const t0 = (m) => now - m * 60000, ok = (body) => ({ status: 200, body: { ok: true, ...body } });

  // ---- Workflows (v2/flows/): an API key and a provider may run them, plan logins may not
  const ai = (id, name, mode, prompt, model = "") => ({ id, kind: "ai", name, account: "key:k1", model, mode, prompt });
  const SHIP = [
    { id: "base", kind: "check", name: "Tests pass before we start", command: "npm ci && npm test" },
    ai("plan", "Plan", "plan", "Look at this project and write a short plan for the task. Do not change any file."),
    { id: "ok", kind: "approval", name: "You approve the plan" },
    ai("build", "Build", "acceptEdits", "Carry out the approved plan. Add or update a test for every change in behaviour."),
    { id: "test", kind: "check", name: "Tests pass after the change", command: "npm ci && npm test" },
  ];
  const defs = [
    { id: "d1", name: "Plan, approve, build, test", project: P + "tidepool", worktree: true, limitUsd: 5, limitTokens: 2000000, steps: SHIP },
    { id: "d2", name: "Review the docs for stale pages", project: P + "fieldnotes", worktree: true, limitUsd: 2, limitTokens: 2000000, steps: [ai("find", "Find stale pages", "plan", "Compare every guide with the current command line help. List what no longer matches."), { id: "ok2", kind: "approval", name: "Pick what to fix" }, ai("fix", "Fix them", "acceptEdits", "Fix the pages on the approved list.")] },
  ];
  const PLAN_OUT = "Task: show the wind speed next to the temperature.\n\n1. Add wind to HourlyPoint in src/hooks/useForecast.ts (the forecast already sends it)\n2. Add formatWind to src/lib/format.ts, in km/h or mph like the temperature unit\n3. Show it under each hour in src/components/HourlyChart.tsx\n4. Tests: formatWind in both units, and the chart with and without wind\n\nFour files change. No new dependency.";
  const step = (s, status, output = "") => ({ ...s, status, output, log: "" });
  const run1 = { id: "r1", name: defs[0].name, state: "waiting", at: 2, createdAt: t0(9), spentUsd: 0.18, limitUsd: 5, spentTokens: 61200, limitTokens: 2000000, unpriced: false, addUsd: 5, error: "", note: "", rulesNote: "", cwd: HOME + ".byx/worktrees/tidepool-wind-speed", branch: "flow/wind-speed", removed: false, task: "Show the wind speed next to the temperature",
    wait: { kind: "approval", ask: "a1" }, steps: [step(SHIP[0], "done", "Test Files  4 passed (4)\n     Tests  27 passed (27)"), step(SHIP[1], "done", PLAN_OUT), step(SHIP[2], "waiting"), step(SHIP[3], "pending"), step(SHIP[4], "pending")] };
  const row = (id, name, state, ago, spentUsd, limitUsd, wait = null) => ({ id, name, state, wait, createdAt: t0(ago), spentUsd, limitUsd, spentTokens: 0, unpriced: false });
  const flows = { enabled: true, bypass: false, keys: [{ id: "k1", label: "Workflows", set: true, source: "saved" }], projects: D.projects, defs, prices: {},
    accounts: D.accounts.map((a) => ({ id: a.id, label: a.label, kind: a.kind, allowed: a.kind === "api" })),
    runs: [row("r1", defs[0].name, "waiting", 9, 0.18, 5, "approval"), row("r2", defs[1].name, "done", 190, 0.42, 2), row("r3", defs[0].name, "done", 1500, 1.07, 5)] };

  // ---- the Library
  const skill = (id, description, roots) => ({ id, name: id, description, sources: roots.map((root) => ({ kind: "user", root })) });
  const skills = [
    skill("release-notes", "Writes release notes from the merged pull requests.", [".claude", ".claude-work"]), skill("ui-check", "Checks a UI change at the project's widths.", [".claude", ".claude-work"]),
    skill("tdd", "Test first: red, green, refactor.", [".claude"]), skill("code-review", "Reviews the diff against the house rules.", [".claude"]), skill("handoff", "Writes a hand-off note for the next chat.", [".claude", ".claude-work"]),
    skill("api-docs", "Keeps the API reference in step with the routes.", [".claude-work"]),
  ];
  const server = (name, transport, hint, env = []) => ({ name, transport, hint, valid: true, needsEnv: env, missingEnv: [], claude: true, codex: true, why: "" });
  const mcp = [server("files", "command", "npx -y files-mcp " + P), server("tracker", "http", "https://tracker.example.com/mcp", ["TRACKER_TOKEN"]), server("docs-search", "http", "https://docs.example.com/mcp"),
    server("postgres", "command", "npx -y postgres-mcp --read-only", ["DATABASE_URL"]), server("browser", "command", "npx -y browser-mcp")];
  const attach = { everywhere: [{ type: "skill", id: "handoff", mode: "on" }, { type: "mcp", id: "files", mode: "on" }, { type: "mcp", id: "docs-search", mode: "on" }],
    "project:tidepool": [{ type: "skill", id: "ui-check", mode: "on" }, { type: "mcp", id: "browser", mode: "on" }, { type: "mcp", id: "tracker", mode: "on" }], "project:pantry-api": [{ type: "skill", id: "api-docs", mode: "on" }, { type: "mcp", id: "postgres", mode: "on" }], "project:fieldnotes": [{ type: "skill", id: "release-notes", mode: "on" }] };
  const library = { root: HOME + "lib", exists: true, installed: false, counts: { agent: 2, command: 2 }, items: [
    { type: "agent", id: "explore.md", name: "explore", description: "Read-only search across many files.", sources: ["personal"] }, { type: "agent", id: "plan.md", name: "plan", description: "Designs an implementation plan.", sources: ["work"] },
    { type: "command", id: "review.md", name: "review", description: "Reviews the current diff.", sources: ["work"] }, { type: "command", id: "sync.md", name: "sync", description: "Rebases on main and pushes.", sources: ["personal", "work"] }] };
  const prompts = [{ id: "p1", title: "Summarise this chat", body: "Summarise this chat in three short lines." }, { id: "p2", title: "Before you commit", body: "Run the tests and show me the diff first." }];

  // The setup map's own fixture, in this demo's names: its accounts are "work" and "home", its projects web-shop and docs-site
  const map = createSetupFixture({ now, scanned: true });
  if (map.state.inv) map.state.inv.items = map.state.inv.items.filter((x) => x.name !== LONG_NAME);
  if (map.state.inv) { map.state.inv.counts.skill = map.state.inv.items.filter((x) => x.kind === "skill").length; map.state.inv.sharedFolders = []; map.state.inv.accounts = map.state.inv.accounts.filter((a) => a.inTable); }
  const TO = [["web-shop", "tidepool"], ["docs-site", "fieldnotes"], ["\"home\"", "\"personal\""], ["from home", "from personal"], ["\"Home\"", "\"personal\""], ["\"Work\"", "\"work\""], ["#ff8fb1", "#8b7bff"], ["the shop's pages", "the site's pages"], ["release-notes-home", "release-notes-personal"], ["search.example.ts.net", "search.example.com"], ["docs.example.ts.net", "docs.example.com"]];
  const swap = (v, back) => { let s = JSON.stringify(v); for (const [a, b] of TO) s = s.split(back ? b : a).join(back ? a : b); return JSON.parse(s); };

  // ---- Memory: one store every account's chats read and write (docs/memory.md)
  const NOTES = {
    "-home-you-projects-tidepool": [["MEMORY.md", "Index", "", "", 25, true], ["forecast-cache.md", "Forecast cache", "Forecasts are cached for 10 minutes per city; tests must clear the cache first.", "project", 25], ["units.md", "Units", "Store metric values, convert only when drawing.", "project", 60 * 7], ["ui-copy.md", "Tone of the copy", "Short sentences, plain words, no jargon.", "feedback", 60 * 30], ["map-tiles.md", "Map tiles", "Where the radar tiles come from and how often they change.", "reference", 60 * 52]],
    "-home-you-projects-pantry-api": [["MEMORY.md", "Index", "", "", 90, true], ["migrations.md", "Migrations", "Every model change needs a migration in the same commit.", "feedback", 90], ["test-database.md", "Test database", "Tests run on SQLite, production on Postgres.", "reference", 60 * 20]],
    "-home-you-projects-ledgerline": [["MEMORY.md", "Index", "", "", 300, true], ["money.md", "Money is in cents", "Amounts are whole cents, never floats.", "project", 300], ["sample-files.md", "Sample files", "Where the test bank exports live.", "reference", 60 * 70]],
    "-home-you": [["MEMORY.md", "Index", "", "", 900, true], ["working-rules.md", "Working rules", "Finish one step at a time; run the tests before saying done.", "feedback", 900]],
  };
  const TITLE = (id) => (id === "-home-you" ? "Home folder (sessions started in your home folder)" : id.replace("-home-you-projects-", ""));
  const TEXT = "---\nname: Forecast cache\ndescription: Forecasts are cached for 10 minutes per city; tests must clear the cache first.\nmetadata:\n  type: project\n---\n\nForecasts are cached for 10 minutes per city, in memory.\n\n**Why:** the free weather API allows 1,000 calls a day.\n\n**How to apply:** call clearForecastCache() in beforeEach, or a test can read the forecast of the test before it. See [[units]].\n";
  function memory(method, p, q) {
    if (p === "/api/v2/claude-memory") return ok({ available: true, head: "a1b2c3d", hubs: Object.keys(NOTES).map((id) => ({ id, title: TITLE(id), notes: NOTES[id].length, updatedAt: t0(Math.min(...NOTES[id].map((n) => n[4]))) })) });
    if (method !== "GET") return null;
    const hub = q.get("hub"), rows = NOTES[hub] || [];
    if (p.endsWith("/notes")) return ok({ hub: { id: hub, title: TITLE(hub || "") }, notes: rows.map(([file, name, description, type, ago, index]) => ({ file, name, description, type, size: 400, updatedAt: t0(ago), index: !!index })) });
    if (p.endsWith("/note")) { const n = rows.find((x) => x[0] === q.get("file")) || rows[0] || ["x.md", "x", "", "", 1]; return ok({ file: n[0], text: n[0] === "forecast-cache.md" ? TEXT : "---\nname: " + n[1] + "\ndescription: " + n[2] + "\n---\n\n" + n[2] + "\n", hash: "H1", updatedAt: t0(n[4]) }); }
    if (p.endsWith("/history")) return ok({ history: [{ commit: "a1b2c3d", at: t0(25), who: "work", subject: "memory: edit tidepool/forecast-cache.md" }, { commit: "b2c3d4e", at: t0(60 * 11), who: "personal", subject: "memory: edit tidepool/forecast-cache.md" }, { commit: "c3d4e5f", at: t0(60 * 72), who: "personal", subject: "memory: add tidepool/forecast-cache.md" }] });
    return null;
  }

  // ---- providers, machines, model lists
  const providers = [{ id: "deepseek", label: "DeepSeek", preset: "deepseek", baseUrl: "https://api.deepseek.com/anthropic", modelsUrl: "https://api.deepseek.com/models", models: { sonnet: "deepseek-chat", opus: "deepseek-reasoner" }, modelList: ["deepseek-chat", "deepseek-reasoner"], color: "#4fd1c5", hasKey: true }];
  const up = (os, ago) => ({ state: "online", os, claude: { installed: true, version: "2.4.1" }, at: t0(ago) });
  const servers = [{ alias: "build-box", status: up("linux", 3) }, { alias: "studio-mac", status: up("macos", 3) }];
  const kindOf = (id) => (D.accounts.find((a) => a.id === id) || {}).kind;
  const row_ = (id, label, group) => ({ id, label, section: "current", ...(group ? { group } : {}) });
  function models(account) {
    const kind = kindOf(account), base = { type: "v2_models", account, source: "tool", fetchedAt: now };
    if (kind === "claude") return { ...base, defaults: [row_("sonnet", "Sonnet 5.5"), row_("fable", "Fable 5.2"), row_("opus", "Opus 5.6"), row_("haiku", "Haiku 5.5")], models: [["claude-sonnet-5-5", "Sonnet 5.5"], ["claude-opus-5-6", "Opus 5.6"], ["claude-opus-5-5", "Opus 5.5"]].map(([id, label]) => ({ id, label, section: "older" })) };
    if (kind === "copilot") return { ...base, defaults: [row_("auto", "Auto")], models: [row_("claude-sonnet-5.5", "Claude Sonnet 5.5", "Claude"), row_("gpt-6.2", "GPT-6.2", "GPT"), row_("gemini-4-pro", "Gemini 4 Pro", "Gemini")] };
    return null;
  }

  function answer(method, p, q, body) {
    if (p === "/api/v2/flows" && method === "GET") return ok(flows);
    if (p === "/api/v2/flows/run") return q.get("id") === "r1" ? ok({ enabled: true, run: run1 }) : { status: 404, body: { ok: false, error: "no such run" } };
    if (p.startsWith("/api/v2/setup")) { const a = map.answer(method, p, swap(body || {}, true)); return a && { status: a.status, body: swap(a.body) }; }
    if (p.startsWith("/api/v2/claude-memory")) return memory(method, p, q);
    if (p === "/api/v2/custom-providers" && method === "GET") return ok({ presets: [{ id: "deepseek", label: "DeepSeek", baseUrl: "https://api.deepseek.com/anthropic", modelsUrl: "https://api.deepseek.com/models" }], providers });
    if (method !== "GET") return null;
    if (p === "/api/v2/skills") return ok({ skills });
    if (p === "/api/v2/mcp") return ok({ file: HOME + ".byx/mcp.json", servers: mcp });
    if (p === "/api/v2/attachments") return ok({ data: attach });
    if (p === "/api/library") return ok(library);
    if (p === "/api/v2/prompts") return ok({ prompts });
    if (p === "/api/servers") return { status: 200, body: { servers } };
    return null;
  }
  return { answer, models };
}
module.exports = { create };
