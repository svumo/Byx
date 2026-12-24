// Shared by the Workflows tests: a real server with a stand-in claude (test/fixtures/flow-agent.js), one Claude, Codex and Copilot plan account,
// and short names for the /api/v2/flows calls. The made-up API key is built from parts so the pre-push scan stays clean.
const fs = require("fs"), path = require("path");
const { startServer, waitFor, sleep } = require("./server");

const AGENT = path.join(__dirname, "..", "fixtures", "flow-agent.js");
const KEY = ["sk", "ant", "api03"].join("-") + "-" + "made0up0for0tests".repeat(3);

async function flowServer(t, { env = {}, on = true } = {}) {
  const s = await startServer(t, { prefix: "byx-flows-", env: (home) => ({
    BYX_CLAUDE_BIN: AGENT, FLOW_AGENT_LOG: path.join(home, "starts.jsonl"), BYX_PROVIDER_ALLOW_LOCALHOST: "1",
    BYX_ACCOUNTS: "alpha:Alpha:" + path.join(home, "cfg-alpha") + ",codex=cx:Cx:" + path.join(home, "cfg-cx") + ",copilot=cop:Cop:" + path.join(home, "cfg-cop"), ...env }) });
  s.project = path.join(s.home, "work", "proj"); fs.mkdirSync(s.project, { recursive: true });
  s.starts = () => { try { return fs.readFileSync(path.join(s.home, "starts.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l)); } catch { return []; } };
  s.post = (p, body) => s.req("POST", p, { "content-type": "application/json", "x-byx": "1" }, JSON.stringify(body));
  s.flows = (body) => s.post("/api/v2/flows", body);
  s.state = async () => (await s.req("GET", "/api/v2/flows")).json;
  s.run = async (id) => (await s.req("GET", "/api/v2/flows/run?id=" + id)).json.run;
  s.until = async (id, test) => { let run = null; for (let i = 0; i < 200; i++) { run = await s.run(id); if (test(run)) return run; await waitFor(() => false, 50); } throw new Error("the run never got there: " + JSON.stringify(run)); };
  s.key = async () => (await s.flows({ op: "addKey", label: "Test key", key: KEY })).json.key.id;
  s.def = async (steps, extra = {}) => { const r = await s.flows({ op: "save", def: { name: "T", project: s.project, steps, ...extra } }); if (!r.json.ok) throw new Error(r.body); return r.json.def; };
  if (on) await s.flows({ op: "enable", on: true });
  return s;
}
const ai = (account, prompt = "say hello", extra = {}) => ({ kind: "ai", account, prompt, mode: "default", ...extra });
/** One t.after hook for a test's temp folder: ends what the test started, newest first, and only then removes the folder. node runs t.after hooks in the
 *  order they were added, so a hook added later would stop a process after its folder was to go, which Windows refuses (EPERM). -> also(stop) adds one. */
function cleanUp(t, root) {
  const stops = [];
  t.after(async () => {
    let failed = null;
    for (const stop of stops.reverse()) { try { await stop(); } catch (e) { failed = failed || e; } }
    await sleep(100);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 });
    if (failed) throw failed;
  });
  return (stop) => { stops.push(stop); };
}
/** Every file under a folder, as one text (to look for a value that must not be there). */
function allText(dir) { let out = ""; for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); out += e.isDirectory() ? allText(p) : fs.readFileSync(p, "utf8"); } return out; }

module.exports = { flowServer, ai, allText, cleanUp, KEY, AGENT };
