// v2 API end to end: the real server.js on a free port with a temp HOME and data dir. Proves the routes sit behind the identity and
// step-up gates, POSTs need the same-origin guard, data lands in PI_WEB_DATA, and v2_sync works over the websocket.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { b32encode } = require("../stepup");
const { startServer, request, wsConnect, ID } = require("./helpers/server");

const call = (port, method, p, { headers = ID, body } = {}) => {
  const data = body === undefined ? null : JSON.stringify(body);
  return request(port, method, p, { ...headers, ...(data ? { "content-type": "application/json", "content-length": Buffer.byteLength(data) } : {}) }, data);
};
const W = { ...ID, "x-pi-web": "1" };            // what the browser sends on a write

async function boot(t, { totp } = {}) {
  const { port, data, home } = await startServer(t, {
    prefix: "piweb-v2api-",
    setup(home) {
      const projects = path.join(home, "projects");
      fs.mkdirSync(path.join(home, ".claude", "skills", "ui-check"), { recursive: true });
      fs.writeFileSync(path.join(home, ".claude", "skills", "ui-check", "SKILL.md"), "---\nname: ui-check\ndescription: Verify UI\n---\n");
      fs.mkdirSync(path.join(projects, "pi-web", ".git"), { recursive: true }); fs.writeFileSync(path.join(projects, "pi-web", ".git", "HEAD"), "ref: refs/heads/main\n");
      fs.mkdirSync(path.join(projects, "pi-web", ".claude", "skills", "deploy-pi"), { recursive: true });
      fs.writeFileSync(path.join(projects, "pi-web", ".claude", "skills", "deploy-pi", "SKILL.md"), "---\ndescription: Deploy this repo\n---\n");
      if (totp) fs.writeFileSync(path.join(home, "totp"), b32encode(Buffer.from("v2-api-secret-0123456")));
    },
    env: (home) => ({ PI_PROJECTS: path.join(home, "projects") }),
  });
  return { port, data, home };
}

test("skills: user and project skills are listed (names and descriptions only)", async (t) => {
  const { port } = await boot(t);
  const r = await call(port, "GET", "/api/v2/skills");
  assert.equal(r.status, 200); assert.equal(r.json.ok, true);
  assert.deepEqual(r.json.skills.map((s) => s.id), ["deploy-pi", "ui-check"]);
  assert.deepEqual(r.json.skills[1].sources, [{ kind: "user", root: ".claude" }]); assert.deepEqual(r.json.skills[0].sources, [{ kind: "project", root: "pi-web" }]);
  assert.ok(!r.body.includes("piweb-v2api"), "no absolute paths leave the server");
});

test("accounts: the table is served as id, kind, colour and default only (no folders, no profile names), read-only", async (t) => {
  const { port, home } = await boot(t);
  const r = await call(port, "GET", "/api/v2/accounts");
  assert.equal(r.status, 200); assert.equal(r.json.ok, true);
  assert.deepEqual(r.json.accounts, [
    { id: "spare", kind: "claude", color: "#8b7bff", default: true }, { id: "work", kind: "claude", color: "#5db8ff", default: false },
    { id: "personal", kind: "claude", color: "#ff8fb1", default: false }, { id: "glm", kind: "glm", color: "#ff9d5c", default: false }, { id: "copilot", kind: "copilot", color: "#3fb950", default: false }]);
  assert.ok(!/\.claude|chrome|profile|configDir/i.test(r.body) && !r.body.includes(home.slice(0, 12)), "no paths or profile names leave the server");
  assert.equal((await call(port, "POST", "/api/v2/accounts", { headers: W, body: {} })).status, 405);
});

test("attachments: round trip through the real server, stored in PI_WEB_DATA, resolved per project", async (t) => {
  const { port, data } = await boot(t);
  assert.deepEqual((await call(port, "GET", "/api/v2/attachments")).json, { ok: true, data: {} });
  const a = await call(port, "POST", "/api/v2/attachments", { headers: W, body: { scope: "everywhere", type: "skill", id: "ui-check", mode: "on" } });
  assert.deepEqual(a.json, { ok: true, scope: "everywhere", items: [{ type: "skill", id: "ui-check", mode: "on" }], notified: 0 });
  await call(port, "POST", "/api/v2/attachments", { headers: W, body: { scope: "project:pi-web", items: [{ type: "workflow", id: "intake", mode: "on" }, { type: "skill", id: "ui-check", mode: "off" }] } });
  const got = await call(port, "GET", "/api/v2/attachments?project=pi-web");
  assert.deepEqual(got.json.resolved.map((x) => [x.type, x.id, x.state, x.source]), [["skill", "ui-check", "excluded", "project:pi-web"], ["workflow", "intake", "ticked", "project:pi-web"]]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(data, "attachments.json"), "utf8")).everywhere, [{ type: "skill", id: "ui-check", mode: "on" }]);
  assert.equal((await call(port, "POST", "/api/v2/attachments", { headers: W, body: { scope: "bogus", type: "skill", id: "a", mode: "on" } })).status, 400);
});

test("settings: per login, strict, and the write guard applies", async (t) => {
  const { port } = await boot(t);
  assert.deepEqual((await call(port, "GET", "/api/v2/settings")).json, { ok: true, settings: { accent: "#6f5cf5", theme: "dark", density: "comfortable" } });
  assert.equal((await call(port, "POST", "/api/v2/settings", { headers: ID, body: { accent: "#0f7a70" } })).status, 403, "no x-pi-web header: cross-site pages cannot write");
  assert.equal((await call(port, "POST", "/api/v2/settings", { headers: { ...W, "sec-fetch-site": "cross-site" }, body: { accent: "#0f7a70" } })).status, 403);
  assert.equal((await call(port, "POST", "/api/v2/settings", { headers: { ...W, origin: "http://evil.example" }, body: { accent: "#0f7a70" } })).status, 403);
  const ok = await call(port, "POST", "/api/v2/settings", { headers: W, body: { accent: "#0F7A70", theme: "light" } });
  assert.equal(ok.status, 200); assert.equal(ok.json.settings.accent, "#0f7a70");
  assert.equal((await call(port, "GET", "/api/v2/settings")).json.settings.theme, "light");
  assert.equal((await call(port, "POST", "/api/v2/settings", { headers: W, body: { accent: "url(x)" } })).status, 400);
  assert.equal((await call(port, "POST", "/api/v2/settings", { headers: W, body: { hacker: 1 } })).status, 400);
  const other = await call(port, "GET", "/api/v2/settings", { headers: { "tailscale-user-login": "me@x.com", "x-forwarded-for": "100.1.1.2" } });
  assert.equal(other.json.settings.theme, "light", "same login on another device: same settings");
});

// The server always has a usage service. In a temp home it finds no logins, so once its first poll is done every account is a signed-out row with no numbers
// (before that, the list is empty). The tests wait for that first poll instead of guessing, and never depend on this machine's accounts.
async function firstPoll(port) {
  let u; for (let i = 0; i < 100; i++) { u = await call(port, "GET", "/api/v2/usage?current=spare"); if (u.json && u.json.accounts && u.json.accounts.length) return u; await new Promise((r) => setTimeout(r, 50)); }
  return u;
}
const numberless = (accounts) => accounts.length > 0 && accounts.every((a) => a.percent5h === null && a.percent7d === null && a.stale === true && a.source === null && a.signedOut === true);

test("usage: the endpoint answers (stale, signed-out and numberless in a home with no logins) and existing routes are unaffected", async (t) => {
  const { port } = await boot(t);
  const u = await firstPoll(port);
  assert.equal(u.status, 200); assert.equal(u.json.ok, true); assert.equal(u.json.stale, true); assert.equal(u.json.suggestion, null); assert.ok(u.json.at > 0);
  assert.ok(numberless(u.json.accounts), JSON.stringify(u.json.accounts));
  assert.equal((await call(port, "GET", "/api/projects")).json.projects[0].name, "pi-web");
  assert.equal((await call(port, "GET", "/api/servers")).status, 200);
});

test("the v2 API is behind the identity gate and the step-up lock", async (t) => {
  const open = await boot(t);
  for (const p of ["/api/v2/skills", "/api/v2/accounts", "/api/v2/attachments", "/api/v2/usage", "/api/v2/settings"]) assert.equal((await call(open.port, "GET", p, { headers: { "tailscale-user-login": "evil@x.com", "x-forwarded-for": "100.1.1.1" } })).status, 403, p + " wrong login");
  assert.equal((await call(open.port, "GET", "/api/v2/skills", { headers: {} })).status, 403, "no identity at all");
  const locked = await boot(t, { totp: true });
  for (const p of ["/api/v2/skills", "/api/v2/accounts", "/api/v2/attachments", "/api/v2/usage", "/api/v2/settings"]) { const r = await call(locked.port, "GET", p); assert.equal(r.status, 401, p + " locked"); assert.equal(r.json.locked, true); }
  assert.equal((await call(locked.port, "POST", "/api/v2/settings", { headers: W, body: { theme: "light" } })).status, 401, "writes are locked too");
});

test("websocket: v2_sync replies with usage_all, v2_settings and attach_pending; other messages still work", async (t) => {
  const { port } = await boot(t);
  await call(port, "POST", "/api/v2/settings", { headers: W, body: { accent: "#2a6fd0" } });
  await firstPoll(port);
  const ws = wsConnect(port);
  const got = []; ws.on("message", (d) => got.push(JSON.parse(String(d))));
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  ws.send(JSON.stringify({ type: "v2_sync" })); ws.send(JSON.stringify({ type: "v2_nonsense" }));
  for (let i = 0; i < 50 && !got.some((m) => m.type === "attach_pending"); i++) await new Promise((r) => setTimeout(r, 50));
  ws.close();
  const by = (ty) => got.find((m) => m.type === ty);
  assert.ok(!by("sessions"), "there is no pi chat list any more"); assert.ok(by("ver"));
  const ua = by("usage_all"); assert.equal(ua.stale, true); assert.ok(ua.at > 0); assert.ok(numberless(ua.accounts), JSON.stringify(ua.accounts));
  assert.equal(by("v2_settings").settings.accent, "#2a6fd0"); assert.deepEqual(by("attach_pending"), { type: "attach_pending", pending: [] });
});

test("the handlers only the deleted classic console used are gone: those ws messages get no answer and spawn nothing, those routes are 404", async (t) => {
  const { port, home } = await boot(t);
  const ws = wsConnect(port);
  const got = []; ws.on("message", (d) => got.push(JSON.parse(String(d))));
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  for (const m of [{ type: "saved" }, { type: "resume_latest" }, { type: "resume", file: path.join(home, "x.jsonl") }, { type: "archive", key: "live:1" }, { type: "unarchive", file: path.join(home, "x.jsonl") }, { type: "setfolder", key: "live:1", folder: "x" }, { type: "new", id: "1" }, { type: "compact", id: "1" }, { type: "ui_response", id: "1", uiId: "u" }, { type: "set_thinking", id: "1", level: "low" }]) ws.send(JSON.stringify(m));
  ws.send(JSON.stringify({ type: "v2_sync" }));              // answered last, so by the time it arrives the earlier messages have been handled
  for (let i = 0; i < 50 && !got.some((m) => m.type === "attach_pending"); i++) await new Promise((r) => setTimeout(r, 50));
  ws.close();
  assert.deepEqual(got.filter((m) => ["saved", "created", "error"].includes(m.type)), [], "no reply for any of them");
  assert.deepEqual(got.filter((m) => m.type === "sessions"), [], "and no chat list or chat process exists");
  for (const [method, p] of [["POST", "/api/servers/run"], ["POST", "/api/servers/install"], ["GET", "/api/servers/job?id=1"], ["POST", "/api/library/install"], ["POST", "/api/library/delete"], ["POST", "/api/terminals/paste-image?id=t1"], ["GET", "/classic"]]) assert.equal((await call(port, method, p, { headers: W, body: method === "POST" ? {} : undefined })).status, 404, method + " " + p);
  assert.equal((await call(port, "POST", "/api/servers/check", { headers: W, body: { alias: "nope" } })).status, 400, "the check route the v2 console uses still answers");
});

test("settings: sidebar layout (folded projects and their order) is strict, per login, and one list can change without the other", async (t) => {
  const { port } = await boot(t);
  const post = (body, headers = W) => call(port, "POST", "/api/v2/settings", { headers, body });
  assert.equal((await post({ sidebar: { collapsed: ["c:/a"] } }, ID)).status, 403, "needs the x-pi-web header");
  assert.equal((await post({ sidebar: { collapsed: ["c:/a", "c:/a", "c:/b"] } })).json.settings.sidebar.collapsed.length, 2, "duplicates are dropped");
  const both = await post({ sidebar: { order: ["c:/b", "c:/a"] } });
  assert.deepEqual(both.json.settings.sidebar, { collapsed: ["c:/a", "c:/b"], order: ["c:/b", "c:/a"] });
  for (const bad of [{ sidebar: [] }, { sidebar: {} }, { sidebar: { hacker: [] } }, { sidebar: { order: "x" } }, { sidebar: { order: [1] } }, { sidebar: { order: [""] } }, { sidebar: { order: ["x".repeat(301)] } }, { sidebar: { order: Array.from({ length: 501 }, (_, i) => "k" + i) } }]) {
    assert.equal((await post(bad)).status, 400, JSON.stringify(bad).slice(0, 60));
  }
  assert.deepEqual((await call(port, "GET", "/api/v2/settings")).json.settings.sidebar.order, ["c:/b", "c:/a"], "bad writes changed nothing");
  const other = await call(port, "GET", "/api/v2/settings", { headers: { "tailscale-user-login": "me@x.com", "x-forwarded-for": "100.1.1.9" } });
  assert.deepEqual(other.json.settings.sidebar.order, ["c:/b", "c:/a"], "same login on another device: same layout");
});

test("POST /api/projects/new makes a git-initialised folder under the projects root and refuses bad or duplicate names", async (t) => {
  const { port, home } = await boot(t);
  const make = (name, headers = W) => call(port, "POST", "/api/projects/new", { headers, body: { name } });
  assert.equal((await make("fresh-one", ID)).status, 403, "needs the x-pi-web header");
  const ok = await make("fresh-one");
  assert.equal(ok.status, 200, JSON.stringify(ok.json)); assert.equal(ok.json.project.name, "fresh-one");
  assert.ok(fs.existsSync(path.join(home, "projects", "fresh-one", ".git", "HEAD")), "a real repo, so it shows as a project");
  const list = await call(port, "GET", "/api/projects");
  assert.ok(list.json.projects.some((p) => p.name === "fresh-one"), "the project list is fresh straight away, not after the cache expires");
  assert.equal((await make("fresh-one")).status, 400, "already exists");
  for (const bad of ["", "  ", "../escape", "a/b", "a\\b", ".hidden", "con", "ends.", "x".repeat(65), "bad:name"]) assert.equal((await make(bad)).status, 400, JSON.stringify(bad));
  assert.ok(!fs.existsSync(path.join(home, "escape")), "nothing was created outside the projects root");
});
