// Settings > Accounts, the web side: the words and helpers (web/src/lib/loginsData.js) and the ?tab=term route the sign-in chat opens on. The screen itself was driven in a real browser (see CHANGELOG).
const test = require("node:test");
const assert = require("node:assert/strict");

test("the add form: the three tools in order, and what is wrong with a form in a sentence", async () => {
  const D = await import("../web/src/lib/loginsData.js");
  assert.deepEqual(D.TOOLS.map((t) => t.kind), ["claude", "copilot", "codex"]);
  assert.equal(D.toolName("codex"), "OpenAI Codex"); assert.equal(D.toolName("nope"), "Claude", "an unknown kind reads as Claude, like the table does");
  const rows = [{ kind: "claude", label: "Work" }];
  assert.equal(D.addIssue({ kind: "claude", label: "Personal" }, rows), "");
  assert.match(D.addIssue({ kind: "", label: "x" }, rows), /Pick the tool/);
  assert.match(D.addIssue({ kind: "claude", label: "   " }, rows), /name/);
  assert.match(D.addIssue({ kind: "claude", label: "x".repeat(41) }, rows), /40/);
  assert.match(D.addIssue({ kind: "claude", label: " work " }, rows), /already have a Claude account called work/i, "the same name twice for one tool is refused, in any case");
  assert.equal(D.addIssue({ kind: "copilot", label: "Work" }, rows), "", "the same name for another tool is fine");
});

test("the add call carries a folder only when one was typed", async () => {
  const { addBody } = await import("../web/src/lib/loginsData.js");
  assert.deepEqual(addBody({ kind: "claude", label: " Work ", dir: "" }), { op: "add", kind: "claude", label: "Work" });
  assert.deepEqual(addBody({ kind: "codex", label: "Me", dir: " D:\\codex-me " }), { op: "add", kind: "codex", label: "Me", dir: "D:\\codex-me" });
});

test("every tool has sign-in steps that end with the account being used in New chat", async () => {
  const { TOOLS, signInSteps } = await import("../web/src/lib/loginsData.js");
  for (const t of TOOLS) { const s = signInSteps(t.kind); assert.equal(s.length, 3); assert.match(s[s.length - 1], /New chat/); assert.match(s[0], /Terminal tab/); }
  assert.match(signInSteps("copilot").join(" "), /\/login/); assert.match(signInSteps("codex").join(" "), /Sign in with ChatGPT/);
});

test("the sign-in chat: the home folder, the account, a name, a request id; and it opens on the Terminal tab", async () => {
  const { signInMessage, signInHash } = await import("../web/src/lib/loginsData.js");
  const m = signInMessage({ id: "work", kind: "claude", label: "Work", rid: "r1" });
  assert.equal(m.type, "v2_term_create"); assert.equal(m.account, "work"); assert.equal(m.project, "~"); assert.equal(m.rid, "r1"); assert.equal(m.name, "Sign in: Work"); assert.equal(m.model, "sonnet");
  assert.equal(signInMessage({ id: "cx", kind: "codex", label: "Me", rid: "r" }).model, "auto");
  assert.equal(signInHash("t7"), "#/sessions/t7?tab=term");
});

test("parseRoute: ?tab=term is read on a chat only; every other route keeps its old shape", async () => {
  const { parseRoute } = await import("../web/src/lib/group.js");
  assert.deepEqual(parseRoute("#/sessions/t7?tab=term"), { dest: "sessions", id: "t7", draft: false, project: "", tab: "term" });
  assert.deepEqual(parseRoute("#/sessions/t7"), { dest: "sessions", id: "t7", draft: false, project: "" });
  assert.deepEqual(parseRoute("#/sessions/t7?tab=other"), { dest: "sessions", id: "t7", draft: false, project: "" });
  assert.deepEqual(parseRoute("#/settings?tab=term"), { dest: "settings", id: null, draft: false, project: "" });
});
