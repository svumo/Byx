// v2 task core against the real server.js on a free port (temp HOME and data dir). Read-only on purpose: creating a task would call the
// real router (a real `claude -p`), so these only prove the mounting: identity and step-up gates, the write guard, ws and persistence paths.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path");
const { b32encode } = require("../stepup");
const { startServer, request, wsConnect, ID } = require("./helpers/server");

const W = { ...ID, "x-pi-web": "1", "content-type": "application/json" };
const call = (port, method, p, { headers = ID, body } = {}) => {
  const data = body === undefined ? null : JSON.stringify(body);
  return request(port, method, p, { ...headers, ...(data ? { "content-length": Buffer.byteLength(data), "content-type": "application/json" } : {}) }, data);
};

async function boot(t, { totp } = {}) {
  const { port, data, home } = await startServer(t, {
    prefix: "piweb-v2t-",
    setup(home) {
      const projects = path.join(home, "projects");
      fs.mkdirSync(path.join(projects, "pi-web", ".git"), { recursive: true }); fs.writeFileSync(path.join(projects, "pi-web", ".git", "HEAD"), "ref: refs/heads/main\n");
      if (totp) fs.writeFileSync(path.join(home, "totp"), b32encode(Buffer.from("v2-tasks-secret-0123")));
    },
    env: (home) => ({ PI_PROJECTS: path.join(home, "projects"), PI_CLAUDE_BIN: path.join(home, "no-such-claude") }),
  });
  return { port, data, home };
}

test("tasks routes: behind the identity gate and the step-up lock, POSTs need the write guard", async (t) => {
  const open = await boot(t);
  const gets = ["/api/v2/tasks", "/api/v2/needs-you", "/api/v2/load", "/api/v2/events", "/api/v2/project-config", "/api/v2/project-config/pi-web"];
  for (const p of gets) {
    assert.equal((await call(open.port, "GET", p, { headers: { "tailscale-user-login": "evil@x.com", "x-forwarded-for": "100.1.1.1" } })).status, 403, p + " wrong login");
    assert.equal((await call(open.port, "GET", p, { headers: {} })).status, 403, p + " no identity");
  }
  assert.equal((await call(open.port, "POST", "/api/v2/tasks", { headers: ID, body: { text: "x" } })).status, 403, "no x-pi-web header");
  assert.equal((await call(open.port, "POST", "/api/v2/tasks", { headers: { ...W, "sec-fetch-site": "cross-site" }, body: { text: "x" } })).status, 403);
  assert.equal((await call(open.port, "POST", "/api/v2/project-config/pi-web", { headers: ID, body: { description: "x" } })).status, 403);
  const locked = await boot(t, { totp: true });
  for (const p of gets) assert.equal((await call(locked.port, "GET", p)).status, 401, p + " locked");
  assert.equal((await call(locked.port, "POST", "/api/v2/tasks", { headers: W, body: { text: "x" } })).status, 401);
});

test("tasks routes: empty state, project config round trip into data/projects.json, bad input", async (t) => {
  const { port, data } = await boot(t);
  const l = await call(port, "GET", "/api/v2/tasks");
  assert.equal(l.status, 200); assert.deepEqual(l.json.tasks, []); assert.deepEqual(l.json.counts, { needs: 0, review: 0 }); assert.equal(typeof l.json.load.cpuPct, "number");
  assert.deepEqual((await call(port, "GET", "/api/v2/needs-you")).json, { ok: true, items: [], counts: { needs: 0, review: 0 } });
  assert.equal((await call(port, "GET", "/api/v2/load")).json.load.running, 0);
  const pc = await call(port, "GET", "/api/v2/project-config");
  assert.deepEqual(pc.json.projects.map((p) => p.name), ["pi-web"]); assert.equal(pc.json.projects[0].autostartThreshold, 0.85); assert.ok(pc.json.servers[0].local);
  const set = await call(port, "POST", "/api/v2/project-config/pi-web", { headers: W, body: { description: "The console", keywords: ["ui"], autostartThreshold: 0.9 } });
  assert.equal(set.status, 200);
  assert.equal(JSON.parse(fs.readFileSync(path.join(data, "projects.json"), "utf8")).projects["pi-web"].autostartThreshold, 0.9);
  assert.equal((await call(port, "POST", "/api/v2/project-config/pi-web", { headers: W, body: { nope: 1 } })).status, 400);
  assert.equal((await call(port, "POST", "/api/v2/tasks", { headers: W, body: { text: "" } })).status, 400);
  assert.equal((await call(port, "POST", "/api/v2/tasks", { headers: W, body: { text: "x", project: "ghost" } })).status, 400);
  assert.equal((await call(port, "GET", "/api/v2/tasks/tk_abcdef12")).status, 404);
  assert.equal((await call(port, "GET", "/api/v2/tasks")).json.tasks.length, 0, "refused requests created nothing");
});

test("tasks ws: v2_tasks_sync answers tasks_all", async (t) => {
  const { port } = await boot(t);
  const ws = wsConnect(port);
  const got = []; ws.on("message", (d) => got.push(JSON.parse(String(d))));
  await new Promise((res, rej) => { ws.on("open", res); ws.on("error", rej); });
  ws.send(JSON.stringify({ type: "v2_tasks_sync" }));
  for (let i = 0; i < 50 && !got.some((m) => m.type === "tasks_all"); i++) await new Promise((r) => setTimeout(r, 50));
  ws.close();
  const m = got.find((x) => x.type === "tasks_all");
  assert.ok(m); assert.deepEqual(m.tasks, []); assert.deepEqual(m.counts, { needs: 0, review: 0 }); assert.ok(m.load);
});
