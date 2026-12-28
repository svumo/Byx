// The jobs in the chat (web/src/ui/jobList.js, drawn by ui/termChat.js createTermLog): updated in place, keeping what the person opened.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", f)).href);

const use = (id, name, input, extra = {}) => ({ type: "tool_use", id, name, input, label: "", status: "done", result: { text: "ok", isError: false }, ...extra });
const running = (id, name, input, extra) => use(id, name, input, { status: "running", result: null, ...extra });
const failed = { status: "error", result: { text: "boom", isError: true } };
const entry = (...steps) => ({ kind: "tools", key: "tools:" + steps[0].id, steps, script: null, src: steps });

async function setup(t) {
  const restore = dom.install(); t.after(restore);
  const { createTermLog } = await imp("ui/termChat.js");
  const log = createTermLog({ media: () => {} });
  log.el.isConnected = true; document.body.append(log.el);
  const q = (s) => log.el.querySelector(s), all = (s) => log.el.querySelectorAll(s);
  return { log, q, all };
}

test("a new step leaves the job and its open steps as they are", async (t) => {
  const { log, q, all } = await setup(t);
  const a = use("1", "Read", { file_path: "/w/a.js" });
  log.sync([entry(a)], null);
  const job = q(".job");
  assert.equal(all(".jstep").length, 0, "steps are built when a job is first opened");
  q(".job-top").click(); q(".jstep-top").click();
  const step = q(".jstep");
  log.sync([entry(a, use("2", "Bash", { command: "ls" }))], null);
  assert.equal(q(".job"), job); assert.equal(q(".jstep"), step); assert.equal(all(".jstep").length, 2);
  assert.equal(q(".jstep-top").getAttribute("aria-expanded"), "true");
  assert.equal(q(".job-n").textContent, "2 steps");
});

test("a failed job stays closed with a count; a running one is open and folds when it ends, unless a step was opened", async (t) => {
  const { log, q } = await setup(t);
  log.sync([entry(use("1", "Bash", { command: "npm test" }, failed))], null);
  assert.equal(q(".job-top").getAttribute("aria-expanded"), "false");
  assert.equal(q(".job").getAttribute("data-state"), "failed");
  assert.equal(q(".job-bad").textContent, "1 didn't work");

  log.reset(); log.sync([entry(running("2", "Read", { file_path: "/w/a.js" }))], null, { live: true });
  assert.equal(q(".job-top").getAttribute("aria-expanded"), "true");
  log.sync([entry(use("2", "Read", { file_path: "/w/a.js" }))], null);
  assert.equal(q(".job-top").getAttribute("aria-expanded"), "false");

  log.reset(); log.sync([entry(running("3", "Read", { file_path: "/w/a.js" }))], null, { live: true });
  q(".jstep-top").click();
  log.sync([entry(use("3", "Read", { file_path: "/w/a.js" }))], null);
  assert.equal(q(".job-top").getAttribute("aria-expanded"), "true");
});

test("an opened step shows the input and six lines of output, then Show all; diffs, questions and denied tags are reachable", async (t) => {
  const { log, q, all } = await setup(t);
  const out = Array.from({ length: 20 }, (_, i) => "line " + i).join("\n");
  log.sync([entry(use("1", "Bash", { command: "seq 20" }, { result: { text: out, isError: false, decision: "denied" } }),
    use("2", "Edit", { file_path: "/w/b.js", old_string: "x", new_string: "y" }, { lines: { add: 12, del: 3 } }),
    use("3", "AskUserQuestion", { questions: [{ question: "Which?", options: [{ label: "A" }] }] }))], null);
  q(".job-top").click();
  for (const b of all(".jstep-top")) b.click();
  const [bash, edit, ask] = all(".jstep");
  assert.match(bash.querySelectorAll("pre")[1].textContent, /line 5$/);
  assert.ok(bash.querySelector(".tdec--no"));
  bash.querySelector(".jall").click();
  assert.match(bash.querySelectorAll("pre")[1].textContent, /line 19$/);
  assert.equal(bash.querySelector(".jall"), null);
  assert.equal(edit.querySelector(".jlines").textContent, "+12 −3");
  assert.ok(edit.querySelector(".tdiff"));
  assert.ok(ask.querySelector(".task"));
});

test("Show all asks the server only for shortened text and only on the press, keeps it on failure with a retry, and stops asking a server that can't say", async (t) => {
  const restore = dom.install(); t.after(restore);
  const { createTermLog } = await imp("ui/termChat.js");
  const asked = []; let answer = null;
  const log = createTermLog({ media: () => {}, fullCall: async (id) => { asked.push(id); return answer; } });
  log.el.isConnected = true;
  const q = (s) => log.el.querySelector(s), tick = () => new Promise((r) => setTimeout(r, 0));
  log.sync([entry(use("1", "Bash", { command: "cat x" }, { result: { text: "start", isError: false, truncated: true } }))], null);
  q(".job-top").click(); q(".jstep-top").click();
  assert.equal(asked.length, 0);
  q(".jall").click(); await tick();
  assert.match(q(".jbody").textContent, /shortened/); assert.equal(q(".jall").textContent, "Try again");
  answer = { ok: true, input: { command: "cat x" }, output: "start and the end", cut: false };
  q(".jall").click(); await tick();
  assert.deepEqual(asked, ["1", "1"]); assert.match(q(".jbody").textContent, /and the end/); assert.equal(q(".jall"), null);

  answer = { gone: true };
  log.reset(); log.sync([entry(use("2", "Bash", { command: "cat y" }, { result: { text: "start", isError: false, truncated: true } }))], null);
  q(".job-top").click(); q(".jstep-top").click(); q(".jall").click(); await tick();
  assert.equal(q(".jall"), null); assert.match(q(".jbody").textContent, /Shortened: the rest can't be shown/);
});

test("live times run on one timer, and a job with only subagent messages still says their count", async (t) => {
  const { log, q } = await setup(t);
  let made = 0, cleared = 0; const si = globalThis.setInterval, ci = globalThis.clearInterval;
  globalThis.setInterval = () => ++made; globalThis.clearInterval = () => { cleared++; }; t.after(() => { globalThis.setInterval = si; globalThis.clearInterval = ci; });
  const r = running("1", "Bash", { command: "sleep 9" }, { startedAt: Date.now() - 5000 });
  log.sync([entry(r)], null, { live: true }); log.sync([entry(r)], null, { live: true });
  assert.equal(made, 1); assert.match(q(".jstep .jt").textContent, /^\d+s$/);
  log.sync([entry(use("1", "Bash", { command: "sleep 9" }))], null);
  assert.equal(cleared, 1);
  log.reset(); log.sync([{ kind: "tools", key: "tools:q", steps: [], src: [], side: 2 }], null);
  assert.equal(q(".job").textContent.includes("+2 subagent"), true);
});

test("Show all gives the whole of a long edit, held by the page or fetched", async (t) => {
  const restore = dom.install(); t.after(restore);
  const { createTermLog } = await imp("ui/termChat.js");
  const content = Array.from({ length: 500 }, (_, i) => "row " + i).join("\n"), asked = [];
  const log = createTermLog({ media: () => {}, fullCall: async (id) => { asked.push(id); return { ok: true, input: { file_path: "/w/a.txt", content }, output: "ok", cut: false }; } });
  log.el.isConnected = true;
  const q = (s) => log.el.querySelector(s), tick = () => new Promise((r) => setTimeout(r, 0));
  for (const [id, extra, held] of [["1", {}, content], ["2", { truncated: true }, content.slice(0, 900)]]) {
    log.reset(); log.sync([entry(use(id, "Write", { file_path: "/w/a.txt", content: held }, extra))], null);
    q(".job-top").click(); q(".jstep-top").click();
    assert.doesNotMatch(q(".tdiff").textContent, /row 499/);
    q(".jall").click(); await tick();
    assert.match(q(".tdiff").textContent, /row 499/);
    assert.equal(q(".jall"), null);
  }
  assert.deepEqual(asked, ["2"]);
});

test("a running job shows its newest five steps with the earlier ones behind a button; an opened step stays; a finished one shows all", async (t) => {
  const { log, q, all } = await setup(t);
  const many = (n) => Array.from({ length: n }, (_, i) => use("s" + i, "Bash", { command: "run " + i }, failed));
  log.sync([entry(...many(3), running("r", "Bash", { command: "x" }))], null, { live: true });
  q(".jstep-top").click();
  log.sync([entry(...many(30))], null, { live: true });
  assert.equal(all(".jstep").length, 6, "the opened first step and the newest five");
  assert.equal(q(".jearlier").textContent, "Show 24 earlier steps");
  q(".jearlier").click();
  assert.equal(all(".jstep").length, 30); assert.equal(q(".jearlier"), null);
  assert.deepEqual(all(".jstep").map((e) => e.dataset.id), many(30).map((s) => s.id), "in order");
  log.reset(); log.sync([entry(...many(30))], null);
  q(".job-top").click();
  assert.equal(all(".jstep").length, 30); assert.equal(q(".jearlier"), null);
});
