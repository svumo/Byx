"use strict";
// Workflows: a short chain of steps the person starts by hand on an API key, watches, and approves or stops. Never on a plan login.
//   GET  /api/v2/flows                the switch, workflows, runs, keys (set or unset only), which accounts may be used
//   GET  /api/v2/flows/run?id=<id>    one run
//   POST /api/v2/flows { op, ... }    every change (a Read only device can watch and nothing else)
// The modules: store.js, template.js, runner.js, keys.js, accounts-rule.js, claude-step.js, key-helper.js, permission-mcp.js, ask-view.js, check-command.js, env.js, mask.js,
// procs.js, plan-token.js, managed.js, worktree.js, cost.js.
const fs = require("fs"), path = require("path");
const { createStore, newId } = require("./store");
const { createKeys } = require("./keys");
const { createRunner } = require("./runner");
const { cleanPrice } = require("./cost");
const RULE = require("./accounts-rule");
const TEMPLATE = require("./template");
const WORKTREE = require("./worktree");

const bad = (m) => Object.assign(new Error(m), { code: "bad_request" });
/** Whether a workflow or a run is in a folder that hidden(folder) says a Read only device is not told of. */
const inside = (x, hidden) => [x.project, x.cwd, x.tree, x.repo].some((dir) => !!dir && hidden(dir));
const summary = (r) => ({ id: r.id, name: r.name, state: r.state, wait: r.wait ? r.wait.kind : null, at: r.at, steps: r.steps.length, spentUsd: r.spentUsd, spentTokens: r.spentTokens, unpriced: !!r.unpriced, createdAt: r.createdAt, project: r.project });

function createFlows({ dataDir, accounts, credentials = null, lookup, allowBypass, worktreeRoot, env = process.env, projects = () => [], privateCheck = () => () => false, bcast = () => {}, push = null, record = () => {}, log = () => {} }) {
  const dir = path.join(dataDir, "flows");
  const store = createStore({ dir, log });
  const keys = createKeys({ file: path.join(dataDir, "flow-keys.json"), credentials, env, log });
  const notify = ({ kind, run, body }) => { if (!push) return; Promise.resolve(push.notify({ kind, title: run.name, body, tag: "flow:" + run.id + ":" + kind + ":" + (run.wait ? run.wait.ask : run.at), url: "/v2/#/flows/run/" + run.id })).catch(() => { /* best effort */ }); };
  const runner = createRunner({ store, keys, accounts, lookup, allowBypass, enabled: () => store.settings.get().enabled, worktreeRoot, env, log, notify, onChange: (run) => bcast({ type: "v2_flow_changed", id: run.id, state: run.state }) });
  runner.recover();

  const audit = (who, what) => record({ kind: "flows", what, who });
  const enabled = () => store.settings.get().enabled;
  const mustBeOn = () => { if (!enabled()) throw bad("Workflows are off. Turn them on in Settings > Workflows."); };
  const accountRows = () => accounts.publicList().map((a) => { const r = RULE.checkNow(a.id, { keys, accounts }); return { id: a.id, label: a.label, kind: accounts.kindOf(a.id), allowed: r.ok, why: r.ok ? "" : r.why }; });
  const warnings = (def) => def.steps.filter((s) => s.kind === "ai").map((s) => { const r = RULE.checkNow(s.account, { keys, accounts }); return r.ok ? "" : s.name + ": " + r.why; }).filter(Boolean);

  function seed() {
    const s = store.settings.get(); if (s.seeded || !s.enabled) return;
    store.defs.put({ id: newId("d"), createdAt: Date.now(), ...TEMPLATE.example() });
    store.settings.set({ seeded: true });
  }
  function state(hidden = () => false) {      // hidden(folder): a Read only device is not told of it, nor of a workflow or a run in it
    const s = store.settings.get();
    return { ok: true, enabled: s.enabled, prices: s.prices, keys: keys.list(), bypass: !runner.bypassProblem(), accounts: s.enabled ? accountRows() : [], defs: s.enabled ? store.defs.list().filter((d) => !inside(d, hidden)) : [], runs: store.runs.list().filter((r) => !inside(r, hidden)).slice(0, 100).map(summary), projects: s.enabled ? projects().filter((p) => !hidden(p.path)) : [], credentials: s.enabled && credentials ? credentials.list().map((c) => c.name || c.id).filter(Boolean) : [] };
  }

  const OPS = {
    enable(b, who) {
      if (b.on !== true) runner.stopAll({ quitting: false });      // first: a settings file that cannot be saved must not keep a run going
      store.settings.set({ enabled: b.on === true }); if (b.on === true) seed();
      audit(who, "Workflows turned " + (b.on === true ? "on" : "off"));
    },
    save(b, who) {
      mustBeOn();
      const def = TEMPLATE.cleanDef(b.def), old = b.def && b.def.id ? store.defs.get(b.def.id) : null;
      const row = store.defs.put({ id: old ? old.id : newId("d"), createdAt: old ? old.createdAt : Date.now(), ...def });
      audit(who, "Workflow saved: " + row.name);
      return { def: row, warnings: warnings(row) };
    },
    delete(b, who) { store.defs.remove(b.id); audit(who, "Workflow deleted"); },
    async start(b, who) { mustBeOn(); const run = await runner.start(b); audit(who, "Workflow run started: " + run.name); return { run }; },
    approve(b, who) { mustBeOn(); runner.approve(b.id, b.ask); audit(who, "Workflow step approved"); },
    refuse(b, who) { runner.refuse(b.id, b.ask); audit(who, "Workflow step refused"); },
    allow(b, who) { mustBeOn(); runner.permission(b.id, b.ask, true); audit(who, "Workflow action allowed"); },
    deny(b, who) { runner.permission(b.id, b.ask, false); audit(who, "Workflow action refused"); },
    continue(b, who) { mustBeOn(); runner.continue(b.id, b.ask); audit(who, "Workflow run continued"); },
    sendBack(b, who) { mustBeOn(); runner.sendBack(b.id, b.ask); audit(who, "Workflow step sent back"); },
    addMore(b, who) { mustBeOn(); runner.addMore(b.id, b.ask); audit(who, "Workflow limit raised"); },
    stop(b, who) { runner.stop(b.id); audit(who, "Workflow run stopped"); },
    async worktreeChanges(b) { const r = worktreeOf(b.id); return await lookAt(r); },
    async removeWorktree(b, who) {
      const r = worktreeOf(b.id);
      // looked at again on the confirming press: what changed since the person read the list is not thrown away
      if ((await lookAt(r)).sig !== b.sig) throw bad("The folder changed since you looked. Look again.");
      try { await WORKTREE.removeWorktree(r.repo, r.tree || r.cwd, runner.gitEnv()); } catch (e) { throw bad("could not remove the worktree: " + String(e.stderr || e.message).trim().slice(0, 200)); }
      r.removed = true; if (r.state === "interrupted") { r.state = "stopped"; r.wait = null; } store.runs.put(r); audit(who, "Workflow worktree removed");
    },
    deleteRun(b, who) {
      const r = store.runs.get(b.id); if (!r) throw bad("no such run");
      if (runner.busy(r.id) || r.state === "running" || r.state === "waiting") throw bad("stop the run first");
      if (r.branch && !r.removed) throw bad("remove the run's worktree first");
      store.runs.remove(r.id);
      for (const name of ["config", "check-home"]) fs.rmSync(path.join(dir, name, r.id), { recursive: true, force: true });
      audit(who, "Workflow run deleted");
    },
    addKey(b, who) { const key = keys.add(b); audit(who, "Workflow API key added: " + key.label); return { key }; },
    removeKey(b, who) { keys.remove(b.id); audit(who, "Workflow API key removed"); },
    async testKey(b, who) { audit(who, "Workflow API key tested"); return { test: await keys.test(b.id) }; },
    price(b, who) {
      const prices = { ...store.settings.get().prices }, id = String(b.account || ""), p = cleanPrice(b);
      if (!accounts.get(id) || accounts.kindOf(id) !== "api") throw bad("no such provider");
      if (p) prices[id] = p; else delete prices[id];
      store.settings.set({ prices }); audit(who, "Workflow provider price changed");
    },
  };

  function worktreeOf(id) {
    const r = store.runs.get(id); if (!r || !r.branch || r.removed) throw bad("that run has no worktree");
    if (runner.busy(r.id) || r.state === "running" || r.state === "waiting") throw bad("stop the run first");
    return r;
  }
  async function lookAt(r) { if (!fs.existsSync(r.tree || r.cwd)) return { changes: [], more: 0, sig: "gone", gone: true }; try { return await WORKTREE.changes(r.tree || r.cwd, runner.gitEnv()); } catch (e) { throw bad("could not look at the worktree, so nothing was removed: " + String(e.stderr || e.message).trim().slice(0, 200)); } }

  const routes = (table) => {
    const api = table.with({ onError: (c, e) => {
      const known = e && ["bad_request", "bad_json", "too_large"].includes(e.code);
      if (!known) log("flows: " + String((e && e.message) || e).slice(0, 200));
      c.send(known ? 400 : (e && e.status) || 500, { ok: false, error: known ? e.message : "that did not work" });
    } });
    api.get("/api/v2/flows", { readOnly: (c) => { seed(); c.send(200, state(privateCheck())); } }, (c) => { seed(); c.send(200, state()); });
    const sendRun = (c, hidden = () => false) => { const row = store.runs.get(c.url.searchParams.get("id") || ""), run = row && !inside(row, hidden) ? row : null; c.send(run ? 200 : 404, run ? { ok: true, enabled: enabled(), run } : { ok: false, error: "no such run" }); };
    api.get("/api/v2/flows/run", { readOnly: (c) => sendRun(c, privateCheck()) }, (c) => sendRun(c));
    api.post("/api/v2/flows", async (c) => {
      const b = await c.body(200000);
      const op = Object.prototype.hasOwnProperty.call(OPS, b.op) ? OPS[b.op] : null;
      if (!op) return c.send(400, { ok: false, error: "unknown op" });
      const out = await op(b, c.login || "you");
      c.send(200, { ...state(), ...out });
    });
  };

  return { routes, stop: () => runner.stopAll(), _store: store, _keys: keys, _runner: runner };
}

module.exports = { createFlows };
