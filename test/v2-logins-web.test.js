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

test("every tool has sign-in steps: its own sign-in command already running, the profile to pick, then New chat", async () => {
  const { TOOLS, signInSteps, signInCommand } = await import("../web/src/lib/loginsData.js");
  for (const t of TOOLS) { const s = signInSteps(t.kind, "Work"); assert.equal(s.length, 3); assert.match(s[s.length - 1], /pick Work in New chat/); assert.match(s[0], /Terminal tab opens with .* sign-in already running/); assert.match(s[1], /the account you want for Work/); assert.ok(s[0].includes(signInCommand(t.kind))); }
  assert.equal(signInCommand("claude"), "claude auth login"); assert.equal(signInCommand("codex"), "codex login"); assert.equal(signInCommand("copilot"), "copilot login");
  assert.match(signInSteps("claude").join(" "), /paste the code back/); assert.match(signInSteps("copilot").join(" "), /github\.com/);
});

test("the banner over a sign-in terminal names the profile to sign in as", async () => {
  const { signInBanner } = await import("../web/src/lib/loginsData.js");
  const b = signInBanner("Work", "claude");
  assert.equal(b.title, "Sign in as Work: pick the account you want for Work.");
  assert.match(b.text, /claude auth login in Work's own folder/); assert.match(b.text, /more than one Claude login, choose the one for Work/); assert.match(b.text, /never passes through this app/);
  assert.match(signInBanner("Me", "codex").text, /codex login/);
});

test("identity in words, and the warning when two profiles hold the same login", async () => {
  const { identityText, sameAsText } = await import("../web/src/lib/loginsData.js");
  assert.equal(identityText({ kind: "claude", signedIn: true, who: "a@example.com", org: "Org A" }), "Signed in as a@example.com (Org A)");
  assert.equal(identityText({ kind: "claude", signedIn: false }), "Not signed in yet");
  assert.equal(identityText({ kind: "claude", signedIn: false, ownAccess: true }), "Uses its own key or cloud sign-in", "a folder with its own key, key helper, Bedrock or Vertex is not shown as not signed in");
  assert.equal(identityText({ kind: "claude", signedIn: true, who: "a@example.com", ownAccess: true }), "Signed in as a@example.com", "a login still shows as one");
  const { notSignedIn, signInResult: ended } = await import("../web/src/lib/loginsData.js");
  assert.equal(notSignedIn({ signedIn: false }), true); assert.equal(notSignedIn({ signedIn: false, ownAccess: true }), false); assert.equal(notSignedIn({ signedIn: true }), false); assert.equal(notSignedIn({ signedIn: null }), false);
  const own = ended({ id: "work", signedIn: false, ownAccess: true, sameAs: [] }, "Work");      // the ended sign-in banner: said as it is, never as an error or a need
  assert.equal(own.kind, "i"); assert.equal(own.title, "Work uses its own key or cloud sign-in."); assert.ok(!/not signed in/i.test(own.title + own.text)); assert.equal(own.action, "signin");
  assert.equal(ended({ id: "work", signedIn: false, sameAs: [] }, "Work").kind, "need", "a folder with no way in still says not signed in");
  assert.match(identityText({ kind: "codex", signedIn: true, who: "" }), /^Signed in \(Codex does not say to whom/);
  assert.equal(identityText({ kind: "copilot", signedIn: null, who: "" }), "", "not known: nothing said");
  assert.equal(sameAsText({ label: "Play", who: "a@example.com", sameAs: [{ id: "work", label: "Work" }] }), "This is the same login as Work (a@example.com). They share one account and its limits: sign in again and pick a different account for Play.");
  assert.equal(sameAsText({ sameAs: [] }), ""); assert.equal(sameAsText(null), "");
});

test("the sign-in result once the terminal ends: checking, signed in, not signed in, the same login as another profile", async () => {
  const { signInResult } = await import("../web/src/lib/loginsData.js");
  assert.deepEqual(signInResult(null, "Work"), { key: "signin", kind: "n", title: "Checking which login Work signed in to…", text: "", action: "" });
  const ok = signInResult({ id: "work", signedIn: true, who: "w@example.com", sameAs: [] }, "Work");
  assert.equal(ok.kind, "i"); assert.equal(ok.title, "You're set up: Work is signed in as w@example.com."); assert.equal(ok.action, "start", "a clean login: Start chat, never Sign in again");
  const dup = signInResult({ id: "play", signedIn: true, who: "w@example.com", sameAs: [{ id: "work", label: "Work" }] }, "Play");
  assert.equal(dup.kind, "e"); assert.equal(dup.title, "This is the same login as Work."); assert.equal(dup.text, "Both are signed in as w@example.com, so they share one account and its limits. Sign in again and pick a different account for Play."); assert.equal(dup.action, "signin");
  const off = signInResult({ id: "work", signedIn: false, sameAs: [] }, "Work"); assert.equal(off.kind, "need"); assert.match(off.title, /Work is not signed in/);
  const unknown = signInResult(null, "Work", { failed: true });
  assert.equal(unknown.action, "recheck", "a list that could not be read (or no row) is not known: Check again, not Sign in again"); assert.equal(unknown.kind, "n");
  assert.equal(signInResult(null, "Work", { failed: true, retrying: true }).title, "Checking which login Work signed in to…", "while it is read again");
});

test("after a clean sign-in: \"You're set up\" with Hide, and Hide is kept per chat across a reload (localStorage)", async () => {
  const { signInReady, readyHidden, hideReady } = await import("../web/src/lib/loginsData.js");
  assert.deepEqual(signInReady("Side", "side@example.com"), { key: "ready", kind: "i", title: "You're set up: Side is signed in as side@example.com.", text: "", action: "hide" });
  assert.equal(signInReady("Side", "").title, "You're set up: Side is signed in.", "no email known (Codex): the profile alone");
  const { signInReadyIdle } = await import("../web/src/lib/loginsData.js");
  assert.deepEqual(signInReadyIdle("Side", "side@example.com"), { key: "ready", kind: "i", title: "You're set up: Side is signed in as side@example.com.", text: "", action: "start-hide" }, "not running: Start chat next to Hide");
  const mem = new Map(), store = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, String(v)) };
  assert.equal(readyHidden("t7", store), false);
  hideReady("t7", store); hideReady("t7", store);
  assert.equal(readyHidden("t7", store), true); assert.equal(readyHidden("t8", store), false);
  assert.deepEqual(JSON.parse([...mem.values()][0]), ["t7"], "kept once");
  for (let i = 0; i < 250; i++) hideReady("x" + i, store);
  assert.equal(JSON.parse([...mem.values()][0]).length, 200, "only the last 200 chats are remembered");
  const broken = { getItem() { throw new Error("off"); }, setItem() { throw new Error("off"); } };
  assert.equal(readyHidden("t7", broken), false); hideReady("t7", broken);      // storage off: no throw
});

test("a found folder is added with its own folder and the name typed (else its suggested one); the add form's folder hint", async () => {
  const { adoptBody, newFolderHint } = await import("../web/src/lib/loginsData.js");
  const f = { kind: "claude", folder: "C:\\Users\\you\\.claude-work", label: "work" };
  assert.deepEqual(adoptBody(f, " Work job "), { op: "adopt", kind: "claude", folder: "C:\\Users\\you\\.claude-work", label: "Work job" });
  assert.equal(adoptBody(f).label, "work");
  assert.equal(newFolderHint("claude", "Work Max"), "~/.claude-work-max"); assert.equal(newFolderHint("codex", ""), "~/.codex-name"); assert.equal(newFolderHint("copilot", "Me"), "~/.copilot-me");
});

test("the account list keeps the email a login is signed in as (never for a provider), for the chips and menus", async () => {
  const A = await import("../web/src/lib/accounts.js");
  A.setAccounts([{ id: "default", kind: "claude", label: "Claude", color: "#112233", default: true, who: "a@example.com" }, { id: "p", kind: "api", label: "P", who: "x" }, { id: "w", kind: "claude", label: "W" }]);
  assert.equal(A.accountWho("default"), "a@example.com"); assert.equal(A.accountWho("p"), ""); assert.equal(A.accountWho("w"), ""); assert.equal(A.accountWho("nope"), "");
  A.setAccounts([]);
});

test("the sign-in terminal: the home folder, the account, a name, a request id; and it opens on the Terminal tab", async () => {
  const { signInMessage, signInHash } = await import("../web/src/lib/loginsData.js");
  const m = signInMessage({ id: "work", kind: "claude", label: "Work", rid: "r1" });
  assert.equal(m.type, "v2_term_create"); assert.equal(m.signIn, true, "a sign-in terminal, not a chat"); assert.equal(m.account, "work"); assert.equal(m.project, "~"); assert.equal(m.rid, "r1"); assert.equal(m.name, "Sign in: Work"); assert.equal(m.model, "sonnet");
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

// A tool that is not installed on the engine's machine (owner, macOS VM, 2026-11-30): one "Not installed" row with its install command and Check again, no Sign in;
// New chat does not offer its accounts, and a remembered choice of one falls back to the default.
test("not installed: the built-in Copilot and Codex rows give way to a Not installed row with the official install command; added accounts stay", async () => {
  const D = await import("../web/src/lib/loginsData.js");
  const accounts = [{ id: "default", kind: "claude", source: "builtin", installed: true }, { id: "copilot", kind: "copilot", source: "builtin", installed: false },
    { id: "codex", kind: "codex", source: "builtin", installed: false }, { id: "cx2", kind: "codex", source: "file", installed: false }];
  const tools = { claude: { found: true }, copilot: { found: false }, codex: { found: false } };
  const s = D.splitAccounts(accounts, tools);
  assert.deepEqual(s.missing, ["copilot", "codex"]); assert.deepEqual(s.rows.map((a) => a.id), ["default", "cx2"], "the person's own Codex account stays, to rename or remove");
  assert.deepEqual(D.splitAccounts(accounts.map((a) => ({ ...a, installed: true })), { claude: { found: true }, copilot: { found: true }, codex: { found: true } }).missing, []);
  const noClaude = D.splitAccounts(accounts, { claude: { found: false } }); assert.deepEqual(noClaude.missing, ["claude"]); assert.ok(noClaude.rows.some((a) => a.id === "default"), "the default Claude account is never hidden");
  assert.equal(D.installCommand("copilot", "unix"), "npm install -g @github/copilot"); assert.equal(D.installCommand("codex", "win"), "npm install -g @openai/codex");
  assert.equal(D.installCommand("claude", "unix"), "curl -fsSL https://claude.ai/install.sh | bash"); assert.equal(D.installCommand("nope", "unix"), "");
  assert.match(D.notInstalledText("copilot", "unix"), /^GitHub Copilot CLI is not installed on this computer\. Install it in a terminal \(needs Node\.js\), then press Check again:$/);
  const ui = require("fs").readFileSync(require("path").join(__dirname, "..", "web", "src", "ui", "logins.js"), "utf8");
  assert.match(ui, /a\.installed === false \? null : button\(a\.signedIn === false \? "Sign in" : "Sign in again"/, "no Sign in for a tool that is not installed");
  assert.match(ui, /button\("Check again", \{ onClick: checkAgain/); assert.match(ui, /navigator\.clipboard\.writeText\(text\)/);
});

test("New chat offers only accounts whose tool is installed; a remembered one that is not falls back to the default", async () => {
  const A = await import("../web/src/lib/accounts.js");
  A.setAccounts([{ id: "default", kind: "claude", default: true, installed: false }, { id: "copilot", kind: "copilot", installed: false }, { id: "codex", kind: "codex" }, { id: "cx2", kind: "codex", installed: false }]);
  assert.deepEqual(A.accountList().map((a) => a.id), ["default", "copilot", "codex", "cx2"], "the whole table stays, for the names and colours of chats already running");
  assert.deepEqual(A.startableAccounts().map((a) => a.id), ["default", "codex"], "a Claude account is never left out");
  assert.equal(A.accountOrDefault("copilot"), "default"); assert.equal(A.accountOrDefault("codex"), "codex"); assert.equal(A.accountOrDefault("gone"), "default");
  A.setAccounts([]);
  // that both start forms offer these only: test/start-chat.test.js
});

// A Claude folder routed to Z.ai's GLM models (settings.json env.ANTHROPIC_BASE_URL, owner, Windows, 2026-11-30): named as that provider, its models listed, "API key set in this
// folder" in place of a login, never the same-login warning, and New chat's model chip offers its glm models (keyed like a provider, "api:<id>").
test("a routed folder: its provider in place of Claude Code, its models, a key in place of a login, and never the same-login warning", async () => {
  const D = await import("../web/src/lib/loginsData.js");
  const zai = { kind: "claude", label: "zai", signedIn: true, who: "", route: { provider: "Z.ai GLM", host: "api.z.ai", models: ["glm-5.1", "glm-4.7-air"], keySet: true }, sameAs: [{ id: "default", label: "Claude" }] };
  assert.deepEqual(D.routeText(zai), { tool: "Z.ai GLM (through Claude Code)", models: "Models: glm-5.1, glm-4.7-air" });
  assert.equal(D.identityText(zai), "API key set in this folder");
  assert.equal(D.identityText({ ...zai, route: { ...zai.route, keySet: false } }), "No API key in this folder's settings");
  assert.equal(D.sameAsText(zai), "", "even if a stale sameAs came along");
  assert.deepEqual(D.routeText({ route: { provider: "Custom endpoint llm.example.test", models: [] } }), { tool: "Custom endpoint llm.example.test (through Claude Code)", models: "" });
  assert.equal(D.routeText({ kind: "claude", who: "me@example.com" }), null);
  assert.match(D.sameAsText({ label: "Copy", who: "me@example.com", sameAs: [{ id: "default", label: "Claude" }] }), /same login as Claude/, "a real duplicate still warns");
  const A = await import("../web/src/lib/accounts.js"), M = await import("../web/src/lib/newChatModels.js");
  A.setAccounts([{ id: "default", kind: "claude", label: "Claude", default: true }, { id: "zai", kind: "claude", label: "GLM", route: { provider: "Z.ai GLM", models: ["glm-5.1", "glm-4.7-air", 5] } }, { id: "bare", kind: "claude", label: "Bare", route: { provider: "Z.ai GLM", models: [] } }]);
  assert.equal(A.modelKind("zai"), "api:zai"); assert.equal(A.modelKind("default"), "claude"); assert.equal(A.accountRoute("zai"), "Z.ai GLM"); assert.equal(A.accountRoute("default"), "");
  assert.deepEqual(M.modelsFor(A.modelKind("zai")).map((m) => m[0]), ["glm-5.1", "glm-4.7-air"], "the folder's glm models");
  assert.equal(M.termModel(A.modelKind("zai"), "sonnet"), "glm-5.1", "a Claude alias saved elsewhere never leaks in");
  assert.deepEqual(M.modelsFor(A.modelKind("bare")).map((m) => m[0]), ["default"], "no models in its settings: Claude Code's own default for that folder");
  assert.deepEqual(M.modelsFor(A.modelKind("default")).map((m) => m[0]), ["sonnet", "fable", "opus", "haiku"]);
  A.setAccounts([]);
});

test("Sign in again on an ended sign-in chat runs that chat's sign-in again; anywhere else it opens the account's sign-in terminal", async () => {
  const D = await import("../web/src/lib/loginsData.js");
  assert.deepEqual(D.signInAgain({ id: "t7", source: "login", live: false }), { type: "v2_term_resume", id: "t7" });
  assert.equal(D.signInAgain({ id: "t7", source: "login", live: true }), null, "still running: nothing to start again");
  assert.equal(D.signInAgain({ id: "t8", source: "ui", live: false }), null, "an ordinary chat is never turned into a sign-in");
  assert.equal(D.signInAgain(null), null);
  const ui = require("fs").readFileSync(require("path").join(__dirname, "..", "web", "src", "ui", "termBanners.js"), "utf8");
  assert.match(ui, /b\.action === "signin" && acct[^\n]*onClick: \(\) => signIn\(acct, s\) \}, "Sign in again"\)/, "the banner's button passes its chat");
  assert.equal((ui.match(/\bstart\(s\.id\)/g) || []).length, 1, "Start chat is a button only: an ended sign-in chat on a signed-in account starts nothing by itself");
  assert.doesNotMatch(ui, /setTimeout\([^\n]*start\(/);
  const ok = D.signInResult({ id: "work", signedIn: true, who: "w@example.com", sameAs: [] }, "Work");
  assert.match(ok.title, /Work is signed in as w@example\.com/, "it says the account is signed in"); assert.equal(ok.action, "start");
});

test("the wait for a sign-in terminal ends with its answer, or after 20 seconds without one", async () => {
  const D = await import("../web/src/lib/loginsData.js");
  const timers = [], out = [];
  const w = D.signInWait({ onTimeout: (id) => out.push(id), setTimer: (fn, ms) => { timers.push({ fn, ms, on: true }); return timers.length - 1; }, clearTimer: (i) => { if (timers[i]) timers[i].on = false; }, now: () => 5 });
  assert.equal(w.busy(), false);
  const rid = w.begin("work"); assert.equal(rid, "signin-1-5"); assert.equal(w.busy(), true); assert.equal(timers[0].ms, 20000); assert.equal(D.SIGNIN_WAIT_MS, 20000);
  assert.equal(w.take("other"), "", "somebody else's answer"); assert.equal(w.busy(), true);
  assert.equal(w.take(rid), "work"); assert.equal(w.busy(), false); assert.equal(timers[0].on, false); assert.equal(w.take(rid), "", "once");
  const lost = w.begin("play"); timers[1].fn();
  assert.deepEqual(out, ["play"]); assert.equal(w.busy(), false, "the reply was lost: Sign in can be pressed again"); assert.equal(w.take(lost), "", "a late answer is not waited for any more");
  w.begin("a"); w.cancel(); assert.equal(w.busy(), false); timers[0].fn(); assert.deepEqual(out, ["play"], "an old timer says nothing");
  const ui = require("fs").readFileSync(require("path").join(__dirname, "..", "web", "src", "ui", "logins.js"), "utf8");
  assert.equal((ui.match(/disabled: wait\.busy\(\)/g) || []).length, 2, "both Sign in buttons follow the wait");
});

test("New chat's account menu says Not signed in for a Claude account with no login, and who for the others", async () => {
  const A = await import("../web/src/lib/accounts.js");
  try {
    A.setAccounts([{ id: "default", kind: "claude", who: "a@example.com" }, { id: "work", kind: "claude", signedIn: false }, { id: "old", kind: "claude" }, { id: "codex", kind: "codex", signedIn: false }, { id: "both", kind: "claude", who: "b@example.com", signedIn: false }]);
    assert.deepEqual(A.accountList().map((a) => [a.id, A.accountHint(a)]), [["default", "a@example.com"], ["work", "Not signed in"], ["old", ""], ["codex", ""], ["both", "b@example.com"]]);
    assert.equal(A.accountList().length, 5, "none is hidden");
  } finally { A.setAccounts([]); }
  // that both start forms show it: test/v2-redesign-newchat.test.js and test/v2-redesign-split.test.js
});

test("a changed account table is read again by every page, and a Linked Server's lists are asked for again", async () => {
  const L = await import("../web/src/lib/modelList.js"), sent = [], link = (origin) => ({ origin, send: (m) => { sent.push(origin + ":" + m.account); } });
  try {
    L.askList(link(""), "work"); L.askList(link("https://s.example"), "work"); L.askList(link(""), "work"); assert.equal(sent.length, 2);
    L.relist("https://s.example"); L.askList(link(""), "work"); L.askList(link("https://s.example"), "work");
    assert.deepEqual(sent.slice(2), ["https://s.example:work"], "only that Server's");
    L.relist(); L.askList(link(""), "work"); assert.equal(sent.length, 4);
  } finally { L.forgetLists(); }
  const read = (f) => require("fs").readFileSync(require("path").join(__dirname, "..", "web", "src", f), "utf8");
  assert.match(read("app.js"), /m\.type === "v2_accounts_changed"\) loadAccounts\(\)[^\n]*accountsAt/);
  assert.match(read("lib/linkedServers.js"), /m\.type === "v2_accounts_changed"\) \{ relist\(origin\)/);
});

test("a just-added account's card says what it starts with: shared setup on (what was linked, or the problem), off (empty, and where to turn it on)", async () => {
  const { startsWithText } = await import("../web/src/lib/loginsData.js");
  assert.equal(startsWithText(undefined), "", "an older server says nothing, so the card shows no line");
  assert.match(startsWithText({ enabled: false, linked: 0, problems: [] }), /^This account starts empty.*turn on Share my setup between accounts in Settings, under Shared setup\.$/);
  assert.match(startsWithText({ enabled: true, linked: 3, problems: [] }), /^Shared setup is on: 3 items were linked into this account\./);
  assert.match(startsWithText({ enabled: true, linked: 1, problems: [] }), /1 item was linked/);
  assert.match(startsWithText({ enabled: true, linked: 0, problems: [] }), /nothing needed linking into this account yet/);
  assert.match(startsWithText({ enabled: true, linked: 2, problems: ["Windows did not allow a link here"] }), /could not be linked into this account: Windows did not allow a link here\.$/);
});

test("one sign-in chat per account on the page: Sign in again opens the one that still runs; a banner about the login follows the accounts", async () => {
  const D = await import("../web/src/lib/loginsData.js");
  const terms = [{ id: "a", source: "login", live: false, account: "work" }, { id: "b", source: "login", live: true, account: "work" }, { id: "c", source: "ui", live: true, account: "work" }, { id: "d", source: "login", live: true, account: "" }];
  assert.equal(D.liveSignIn(terms, "work"), "b"); assert.equal(D.liveSignIn(terms, ""), "d"); assert.equal(D.liveSignIn(terms, "side"), ""); assert.equal(D.liveSignIn(null, "work"), "");
  assert.equal(D.liveSignIn([terms[0], terms[2]], "work"), "", "an ended sign-in chat or a normal chat is not one");
  assert.equal(D.followsAccounts({ source: "login", live: false }), true, "an ended sign-in chat: signed in elsewhere since, it must not go on saying Sign in again");
  assert.equal(D.followsAccounts({ source: "ui", signedInAt: 5, live: true }), true);
  assert.equal(D.followsAccounts({ source: "login", live: true }), false); assert.equal(D.followsAccounts({ source: "ui", live: true }), false); assert.equal(D.followsAccounts(null), false);
});

test("Settings > Accounts: a reload asked for while a rename or the add form is open waits until it closes, then runs once", async () => {
  const D = await import("../web/src/lib/loginsData.js");
  let open = false, runs = 0;
  const g = D.deferWhile(() => open, () => { runs++; });
  assert.equal(g.ask(), true); assert.equal(runs, 1, "nothing open: at once");
  open = true;
  assert.equal(g.ask(), false); assert.equal(g.ask(), false); assert.equal(runs, 1, "typing: the row is not rebuilt"); assert.equal(g.waiting(), true);
  assert.equal(g.closed(), false, "a redraw while it is still open"); assert.equal(runs, 1);
  open = false;
  assert.equal(g.closed(), true); assert.equal(runs, 2, "one reload for both asks");
  assert.equal(g.closed(), false); assert.equal(runs, 2, "and no more");
});

test("Find Chrome browsers: the words for every answer", async () => {
  const D = await import("../web/src/lib/loginsData.js");
  assert.equal(D.CHROME_BUTTON, "Find Chrome browsers");
  assert.equal(D.CHROME_HINT, "Starts Claude Code for a few seconds in each signed-in account and asks which browsers are connected. No prompt is sent.");
  const at = "2026-01-02T03:04:05.000Z", b = { name: "device-a", os: "Windows", local: true, connectedAt: at };
  assert.deepEqual(D.chromeLines({ state: "ok", browsers: [b] }), ["device-a · Windows · On the computer Byx runs on · Connected since " + new Date(at).toLocaleString()]);
  assert.equal(D.chromeBrowserText({ ...b, local: false, connectedAt: "" }), "device-a · Windows · On another computer");
  assert.equal(D.chromeBrowserText({ name: "", os: "", local: null, connectedAt: "" }), "Unnamed browser");
  const said = { none: "No connected browser found. Check that Chrome is open and the Claude extension is signed in to this same account.", unreachable: "Claude Code could not reach Chrome. Check that Chrome is open and the Claude extension is signed in to this same account, then try again.", signed_out: "Not checked: no Claude sign-in found in this account's folder.", skipped: "Not checked: this account uses an API key or another service, or its settings could not be read.", timeout: "Claude Code did not answer in time. Try again.", unsupported: "This Claude Code could not list browsers. Updating it may help.", not_installed: "Claude Code was not found on the computer Byx runs on." };
  for (const [state, text] of Object.entries(said)) assert.deepEqual(D.chromeLines({ state, browsers: [] }), [text]);
  assert.deepEqual(D.chromeLines(undefined), []);
  assert.equal(D.canFindChrome([{ kind: "claude" }], { claude: { found: true } }), true);
  assert.equal(D.canFindChrome([{ kind: "claude" }], { claude: { found: false } }), false);
  assert.equal(D.canFindChrome([{ kind: "codex" }], {}), false);
});

test("Settings > Accounts asks for browsers only on a press, and shows a browser name as text", async (t) => {
  const restore = require("./helpers/mini-dom").install(), realFetch = globalThis.fetch, calls = [];
  t.after(() => { restore(); globalThis.fetch = realFetch; });
  const reply = (j) => ({ ok: true, status: 200, json: async () => j });
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    if (String(url).endsWith("/chrome-browsers")) return reply({ ok: true, accounts: [{ id: "default", state: "ok", browsers: [{ name: "<img src=x>", os: "", local: null, connectedAt: "" }] }] });
    if (String(url).endsWith("/api/v2/logins")) return reply({ ok: true, accounts: [{ id: "default", kind: "claude", label: "Claude", color: "#8b7bff", signedIn: true, sameAs: [] }], found: [], tools: { claude: { found: true } } });
    return reply({ ok: true, csrf: "x", accounts: [] });
  };
  const { createLogins } = await import("../web/src/ui/logins.js");
  const view = createLogins();
  const wait = () => new Promise((r) => setTimeout(r, 50));
  view.update(); await wait();
  const find = () => view.el.querySelectorAll("button").find((b) => b.textContent === "Find Chrome browsers");
  assert.ok(find(), "the button is there");
  assert.ok(!calls.some((u) => u.includes("chrome-browsers")), "loading the page asks nothing");
  find().click(); await wait();
  assert.equal(calls.filter((u) => u.includes("chrome-browsers")).length, 1);
  assert.ok(view.el.textContent.includes("<img src=x>")); assert.equal(view.el.querySelectorAll("img").length, 0);
});

test("a browser check that ends while a name is being typed leaves the box alone, and shows its answer and the button at once", async (t) => {
  const mini = require("./helpers/mini-dom"), restore = mini.install(), realFetch = globalThis.fetch;
  t.after(() => { restore(); globalThis.fetch = realFetch; });
  const reply = (j) => ({ ok: true, status: 200, json: async () => j });
  let answer;
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/chrome-browsers")) return new Promise((r) => { answer = () => r(reply({ ok: true, accounts: [{ id: "work", state: "none", browsers: [] }] })); });
    if (String(url).endsWith("/api/v2/logins")) return reply({ ok: true, accounts: [{ id: "work", kind: "claude", label: "Work", color: "#8b7bff", signedIn: true, sameAs: [], removable: true }], found: [], tools: { claude: { found: true } } });
    return reply({ ok: true, csrf: "x", accounts: [] });
  };
  const { createLogins } = await import("../web/src/ui/logins.js");
  const view = createLogins();
  const wait = () => new Promise((r) => setTimeout(r, 50));
  view.update(); await wait();
  const btn = (text) => view.el.querySelectorAll("button").find((b) => b.textContent === text);
  btn("Find Chrome browsers").click(); await wait();
  assert.equal(btn("Checking...").getAttribute("aria-busy"), "true", "the button shows it is working");
  assert.ok(btn("Checking...").disabled);
  btn("Rename").click(); await wait();
  const input = view.el.querySelector("input");
  input.value = "half typ";
  answer(); await wait();
  assert.equal(view.el.querySelector("input"), input, "the box is not rebuilt");
  assert.equal(input.value, "half typ");
  assert.ok(view.el.textContent.includes("No connected browser found."), "the answer is there");
  const find = btn("Find Chrome browsers");
  assert.ok(find && !find.disabled && !find.hasAttribute("aria-busy"), "and the spinner has stopped");
  mini.key(input, "Escape"); await wait();
  assert.equal(view.el.textContent.split("No connected browser found.").length, 2, "still there once the box closes");
});

// Settings > Accounts with one account to rename, a browser check that answers when told to, and an account-change message to send.
async function chromePage(t, { found = [] } = {}) {
  const mini = require("./helpers/mini-dom"), restore = mini.install(), realFetch = globalThis.fetch;
  t.after(() => { restore(); globalThis.fetch = realFetch; });
  const reply = (j) => ({ ok: true, status: 200, json: async () => j });
  const page = { mini };
  globalThis.fetch = async (url) => {
    if (String(url).endsWith("/chrome-browsers")) return new Promise((r) => { page.answer = () => r(reply({ ok: true, accounts: [{ id: "work", state: "none", browsers: [] }] })); });
    if (String(url).endsWith("/api/v2/logins")) return reply({ ok: true, accounts: [{ id: "work", kind: "claude", label: "Work", color: "#8b7bff", signedIn: true, sameAs: [], removable: true }], found, tools: { claude: { found: true } } });
    return reply({ ok: true, csrf: "x", accounts: [] });
  };
  const { createLogins } = await import("../web/src/ui/logins.js");
  const handlers = {};
  const view = createLogins({ bus: { on: (name, f) => { handlers[name] = f; } } });
  page.view = view; page.emit = (name) => handlers[name]({});
  page.wait = () => new Promise((r) => setTimeout(r, 50));
  page.btn = (text) => view.el.querySelectorAll("button").find((b) => b.textContent === text);
  view.update(); await page.wait();
  return page;
}
const type = (input, text) => { input.value = text; input.dispatchEvent({ type: "input", target: input }); };

test("a name box being typed in stays the same box, with the focus, at the press and at the answer: Rename and Found on this computer", async (t) => {
  const folder = { name: ".claude-other", folder: "~/.claude-other", kind: "claude", label: "Other", signedIn: true, sameAs: [] };
  for (const which of ["New name", "Name for .claude-other"]) {
    const p = await chromePage(t, { found: [folder] }), box = () => p.view.el.querySelectorAll("input").find((i) => i.getAttribute("aria-label") === which);
    if (which === "New name") { p.btn("Rename").click(); await p.wait(); }
    const input = box(); input.focus(); type(input, "half typ");
    p.btn("Find Chrome browsers").click(); await p.wait();
    assert.equal(box(), input, which + ": not rebuilt at the press, so the cursor stays");
    p.answer(); await p.wait();
    assert.equal(box(), input, which + ": nor at the answer");
    assert.equal(document.activeElement, input, which);
    assert.equal(input.value, "half typ");
  }
});

test("after a keyboard press the focus is back on the button when the check ends, unless it went elsewhere", async (t) => {
  const p = await chromePage(t), find = () => p.btn("Find Chrome browsers");
  const press = async () => { const b = find(); b.focus(); b.click(); b.blur(); await p.wait(); };      // a browser takes the focus from a button that is disabled
  await press(); p.answer(); await p.wait();
  assert.equal(document.activeElement, find());
  await press(); p.view.update(); p.emit("v2_accounts_changed"); await p.wait(); p.answer(); await p.wait();
  assert.equal(document.activeElement, find(), "also when the list was redrawn meanwhile");
  await press(); p.btn("Rename").focus(); p.answer(); await p.wait();
  assert.equal(document.activeElement, p.btn("Rename"));
  document.activeElement.blur(); find().click(); await p.wait(); p.answer(); await p.wait();
  assert.equal(document.activeElement, document.body, "a press that did not have the focus does not take it");
});

test("pressing Find Chrome browsers keeps the text typed in an open rename box, until Rename is left", async (t) => {
  const p = await chromePage(t), box = () => p.view.el.querySelector("input");
  p.btn("Rename").click(); await p.wait();
  type(box(), "half typ");
  p.btn("Find Chrome browsers").click(); await p.wait();
  assert.equal(box().value, "half typ", "at the press");
  p.answer(); await p.wait();
  assert.equal(box().value, "half typ", "at the answer");
  p.mini.key(box(), "Escape"); await p.wait();
  p.btn("Rename").click(); await p.wait();
  assert.equal(box().value, "Work", "a new rename starts from the name");
});

test("the add form keeps its typed text whether it is opened before or after the press", async (t) => {
  for (const order of ["form first", "press first"]) {
    const p = await chromePage(t), box = (name) => p.view.el.querySelector('input[name="' + name + '"]');
    if (order === "press first") p.btn("Find Chrome browsers").click();
    p.btn("Add an account").click(); await p.wait();
    type(box("lg-name"), "Perso"); type(box("lg-dir"), "D:\\claude-p");
    if (order === "form first") p.btn("Find Chrome browsers").click();
    await p.wait(); p.answer(); await p.wait();
    assert.deepEqual([box("lg-name").value, box("lg-dir").value], ["Perso", "D:\\claude-p"], order);
  }
});

test("accounts that change during a check say so instead of dropping the answer in silence", async (t) => {
  const p = await chromePage(t);
  p.btn("Find Chrome browsers").click(); await p.wait();
  p.emit("v2_accounts_changed");
  p.answer(); await p.wait();
  assert.ok(p.view.el.textContent.includes("The accounts changed during the check. Try again."));
  assert.ok(!p.view.el.textContent.includes("No connected browser found."));
  p.btn("Find Chrome browsers").click(); await p.wait();
  assert.ok(!p.view.el.textContent.includes("The accounts changed during the check."), "gone at the next press");
});

test("found browser lines go when the accounts change, also while a Rename box is open", async (t) => {
  const p = await chromePage(t);
  p.btn("Find Chrome browsers").click(); await p.wait(); p.answer(); await p.wait();
  assert.match(p.view.el.textContent, /No connected browser found/);
  p.btn("Rename").click(); await p.wait();
  p.emit("v2_accounts_changed"); await p.wait();
  assert.doesNotMatch(p.view.el.textContent, /No connected browser found/);
  assert.ok(p.view.el.querySelector("input"), "the box stays");
});

test("Set up Chrome: one email match is preselected, none or several are not; the sign-in help asks and states nothing", async () => {
  const D = await import("../web/src/lib/loginsData.js");
  const p = [{ folder: "A", email: "you@example.com" }, { folder: "B", email: "work@example.com" }];
  assert.equal(D.suggestProfile(p, "You@example.com"), "A");
  assert.equal(D.suggestProfile(p, "other@example.com"), "");
  assert.equal(D.suggestProfile(p, ""), "");
  assert.equal(D.suggestProfile([p[0], { ...p[0], folder: "C" }], "you@example.com"), "");
  const text = D.chromeSignInText({ who: "you@example.com", org: "Example Co" });
  assert.match(text, /you@example\.com, organization Example Co\. Use the same account in both\./);
  assert.doesNotMatch(text, /not signed in/i);
});

test("Set up Chrome: nothing is read on load, nothing is saved before Use this profile; a Server has one line and no buttons", async (t) => {
  const restore = require("./helpers/mini-dom").install(), realFetch = globalThis.fetch;
  t.after(() => { restore(); globalThis.fetch = realFetch; });
  const reply = (j) => ({ ok: true, status: 200, json: async () => j });
  let desktop = true; const sent = [];
  globalThis.fetch = async (url, o) => {
    if (String(url).endsWith("/chrome-profile")) { const b = JSON.parse(o.body); sent.push(b.op); return reply(b.op === "list" ? { ok: true, code: "ok", profiles: [{ folder: "Default", name: "Home", email: "you@example.com", extension: true }] } : { ok: true, name: "Home" }); }
    if (String(url).endsWith("/api/v2/logins")) return reply({ ok: true, chromeSetup: desktop, accounts: [{ id: "default", kind: "claude", label: "Claude", color: "#8b7bff", signedIn: true, who: "you@example.com", sameAs: [] }], found: [], tools: { claude: { found: true } } });
    return reply({ ok: true, csrf: "x", accounts: [] });
  };
  const { createLogins } = await import("../web/src/ui/logins.js");
  const wait = () => new Promise((r) => setTimeout(r, 50));
  const view = createLogins(); view.update(); await wait();
  const btn = (text) => view.el.querySelectorAll("button").find((b) => b.textContent === text);
  assert.deepEqual(sent, []);
  btn("Set up Chrome").click(); await wait();
  assert.deepEqual(sent, ["list"]);
  btn("Use this profile").click(); await wait();
  assert.deepEqual(sent, ["list", "save"]);
  assert.ok(view.el.textContent.includes("Chrome profile: Home") && btn("Open Chrome"));
  desktop = false;
  const server = createLogins(); server.update(); await wait();
  assert.ok(server.el.textContent.includes("works in Byx Desktop only"));
  assert.equal(server.el.querySelectorAll("button").filter((b) => /Chrome/.test(b.textContent) && b.textContent !== "Find Chrome browsers").length, 0);
});

// Settings > Accounts in Byx Desktop with one account. `answer`: the reply to a chrome-profile call (a function may hold it back, or throw for a lost request).
async function setupPage(t, { profile = "Home", answer } = {}) {
  const mini = require("./helpers/mini-dom"), restore = mini.install(), realFetch = globalThis.fetch;
  t.after(() => { restore(); globalThis.fetch = realFetch; });
  const reply = (j) => ({ ok: true, status: 200, json: async () => j });
  const page = { sent: [], account: { id: "default", kind: "claude", label: "Claude", color: "#8b7bff", signedIn: true, who: "you@example.com", sameAs: [], ...(profile ? { chromeProfile: profile } : {}) } };
  const usual = (b) => (b.op === "list" ? { ok: true, code: "ok", profiles: [{ folder: "Default", name: "Home", email: "you@example.com", extension: true }] } : b.op === "open" ? { ok: true, code: b.target ? "opened" : "not_yet" } : { ok: true, name: "Home" });
  globalThis.fetch = async (url, o) => {
    if (String(url).endsWith("/chrome-profile")) { const b = JSON.parse(o.body); page.sent.push(b); return reply(answer ? await answer(b, usual) : usual(b)); }
    if (String(url).endsWith("/api/v2/logins")) return reply({ ok: true, chromeSetup: true, accounts: [{ ...page.account }], found: [], tools: { claude: { found: true } } });
    return reply({ ok: true, csrf: "x", accounts: [] });
  };
  const { createLogins } = await import("../web/src/ui/logins.js");
  const handlers = {};
  page.view = createLogins({ bus: { on: (name, f) => { handlers[name] = f; } } });
  page.emit = (name) => handlers[name]({});
  page.wait = () => new Promise((r) => setTimeout(r, 50));
  page.btn = (text) => page.view.el.querySelectorAll("button").find((b) => b.textContent === text);
  page.text = () => page.view.el.textContent;
  page.press = async (text) => { const b = page.btn(text); b.focus(); b.click(); await page.wait(); };
  page.view.update(); await page.wait();
  return page;
}

test("Chrome answers go when the accounts change, and one from before is dropped", async (t) => {
  let release;
  const p = await setupPage(t, { answer: (b, usual) => (b.op === "open" && release === null ? new Promise((r) => { release = () => r({ ok: true, code: "connected" }); }) : usual(b)) });
  await p.press("Open Chrome");
  assert.match(p.text(), /No connection yet/);
  p.emit("v2_accounts_changed"); await p.wait();
  assert.doesNotMatch(p.text(), /No connection yet/);
  release = null;
  await p.press("Open Chrome");
  p.emit("v2_accounts_changed"); release(); await p.wait();
  assert.doesNotMatch(p.text(), /extension connected|Opening Chrome/);
  assert.ok(p.btn("Open Chrome") && !p.btn("Open Chrome").disabled);
});

test("Chrome answers go when a reload shows the account signed in as someone else", async (t) => {
  const p = await setupPage(t);
  await p.press("Change");
  assert.ok(p.btn("Use this profile"));
  p.account.who = "other@example.com";
  p.emit("v2_accounts_changed"); await p.wait();
  assert.equal(p.btn("Use this profile"), undefined);
  // signed in outside Byx: no message comes, the next reload finds it
  await p.press("Open Chrome");
  p.account.who = "third@example.com";
  const now = Date.now; Date.now = () => now() + 60000;
  try { p.view.update(); await p.wait(); } finally { Date.now = now; }
  assert.doesNotMatch(p.text(), /No connection yet/);
});

test("the focus comes back after every Chrome button, unless the person moved on", async (t) => {
  const p = await setupPage(t, { profile: "" });
  const focused = () => document.activeElement.textContent || document.activeElement.getAttribute("type");
  await p.press("Set up Chrome"); assert.equal(focused(), "radio");
  await p.press("Cancel"); assert.equal(focused(), "Set up Chrome");
  await p.press("Set up Chrome"); await p.press("Use this profile"); assert.equal(focused(), "Open Chrome");
  for (const label of ["Open Chrome", "Get the extension", "Open sign-in page"]) { await p.press(label); assert.equal(focused(), label); }
  await p.press("Change"); await p.press("Cancel"); assert.equal(focused(), "Change");
  await p.press("Forget"); assert.equal(focused(), "Set up Chrome");
  const elsewhere = p.btn("Add an account");
  p.btn("Set up Chrome").focus(); p.btn("Set up Chrome").click(); elsewhere.focus(); await p.wait();
  assert.equal(document.activeElement, elsewhere);
});

test("the second click of a double click does nothing", async (t) => {
  const p = await setupPage(t);
  p.btn("Open Chrome").dispatchEvent({ type: "click", detail: 2 }); await p.wait();
  assert.deepEqual(p.sent, []);
  p.btn("Open Chrome").dispatchEvent({ type: "click", detail: 1 }); await p.wait();
  assert.equal(p.sent.length, 1);
});

test("a double click's second press does nothing anywhere on the list; Enter, Space and a single click still work", async (t) => {
  const p = await setupPage(t), click = (el, detail) => el.dispatchEvent({ type: "click", detail });
  // Sign in again is what a second click lands on once a saved row got shorter
  assert.equal(click(p.btn("Sign in again"), 2), false, "prevented");
  assert.doesNotMatch(p.text(), /Not connected to the server/, "no sign-in was started");
  await p.press("Change");
  const radio = p.view.el.querySelectorAll("input").find((i) => i.getAttribute("type") === "radio");
  assert.equal(click(radio, 2), false, "a profile nobody chose is not ticked");
  assert.equal(click(radio, 1), true);
  for (const detail of [0, 1]) { click(p.btn("Sign in again"), detail); assert.match(p.text(), /Not connected to the server/, "detail " + detail); }
});

test("sign-in steps only when the page opened or a sign-in is asked for, and that is said first", async (t) => {
  let code = "no_chrome";
  const p = await setupPage(t, { answer: () => ({ ok: true, code }) });
  for (code of ["no_app", "no_chrome", "profile_gone"]) { await p.press("Open sign-in page"); assert.doesNotMatch(p.text(), /sign in to claude\.ai/, code); }
  code = "opened"; await p.press("Open sign-in page"); assert.match(p.text(), /sign in to claude\.ai/);
  code = "signin"; await p.press("Open Chrome"); assert.match(p.text(), /asks for a new sign-in\..*sign in to claude\.ai/);
});

test("a failed save and a lost request say so in Byx's own words", async (t) => {
  let lost = false;
  const p = await setupPage(t, { profile: "", answer: (b, usual) => { if (lost) throw new TypeError("Failed to fetch"); return b.op === "save" ? { ok: false, code: "not_saved" } : usual(b); } });
  await p.press("Set up Chrome"); await p.press("Use this profile");
  assert.match(p.text(), /The profile could not be saved\. Try again\./);
  lost = true; await p.press("Use this profile");
  assert.match(p.text(), /Byx did not answer\. Try again\./);
  assert.doesNotMatch(p.text(), /Failed to fetch|could not be opened/);
});
