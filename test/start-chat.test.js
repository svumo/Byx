"use strict";
// web/src/lib/startChat.js: starting a chat without a form. What can be picked for this computer and for a Linked Server, what a start sends, and how its wait ends,
// under the rules of both forms (NEW_CHAT: the New chat page, QUICK_START: the quick start form of the split view's "+"). The forms themselves: test/v2-redesign-newchat.test.js,
// test/v2-redesign-split.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const { fakeSession } = require("./helpers/fake-session");
const imp = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);

const PROJECTS = [{ name: "app", path: "/home/demo/projects/app" }];
const ORIGIN = "https://studio.example.ts.net", PICKS_KEY = "byx.v2.newChatRemote." + ORIGIN;
const STUDIO = { id: "studio", name: "Studio", baseUrl: ORIGIN, status: "connected", projects: ["api"], sshHosts: [], problem: "" };
const FORMS = ["NEW_CHAT", "QUICK_START"];
const LIST = { type: "v2_models", source: "tool", fetchedAt: 1, defaults: [{ id: "default", label: "Default" }], models: [{ id: "claude-opus-5-5", label: "Opus 5.5" }] };

// One start-a-chat module with nothing around it. store: localStorage; state: the page's state; answer: what remoteStart gives (a value, a promise or a function); sendOk: the socket took it
async function make(t, form, { store = {}, state = {}, accounts, account = "", answer = { ok: true, id: "studio~t5" }, sendOk = true, session, remote = true, crashed = true } = {}) {
  const S = await imp("startChat.js"), A = await imp("accounts.js"), L = await imp("modelList.js"), { createBus } = await imp("bus.js"), { pendingFirst } = await imp("termData.js");
  const prev = globalThis.localStorage, mem = { ...store };
  globalThis.localStorage = { getItem: (k) => (k in mem ? mem[k] : null), setItem: (k, v) => { mem[k] = String(v); }, removeItem: (k) => { delete mem[k]; } };
  L.forgetLists(); A.setAccounts(accounts || [{ id: "work", kind: "claude", color: "#5db8ff", default: true }, { id: "home", kind: "claude" }]);
  const sent = [], asks = [], log = [], layout = [], asked = [], bus = createBus(), busOn = bus.on; let subs = 0;
  bus.on = (type, fn) => { subs++; const off = busOn(type, fn); return () => { if (off()) subs--; }; };
  const st = { projects: PROJECTS, termModes: ["plan", "default", "acceptEdits", "auto"], switching: true, machines: [STUDIO], sidebar: { spaces: ["s\ta\tWork"] }, ...state };
  const sess = session === undefined ? fakeSession({ accounts: [{ name: "far" }, { name: "away" }], modes: ["plan", "default", "acceptEdits"], extra: { origin: ORIGIN, level: () => 12, access: () => "full", dropped: () => false } }) : session;
  const box = { sendOk, answer, state: st, changes: 0 };
  const chat = S.createStartChat({
    ws: { send: (m) => { if (m.type === "v2_models") { asked.push(m.account); return true; } sent.push(m); return box.sendOk; } }, bus, getState: () => box.state, rules: S[form], account,
    remoteStart: remote ? (id, ask) => { asks.push([id, ask]); return typeof box.answer === "function" ? box.answer() : Promise.resolve(box.answer); } : null,
    sessionOf: (id) => (id === "studio" && sess ? sess.session : null), setLayout: (p) => { layout.push(p); box.state = { ...box.state, sidebar: { ...box.state.sidebar, ...p } }; }, changed: () => { box.changes++; },
  });
  t.after(() => { chat.stop(); L.forgetLists(); A.setAccounts([]); for (const id of ["t9", "t8"]) pendingFirst.clear(id); if (prev) globalThis.localStorage = prev; else delete globalThis.localStorage; });
  const on = (tag = "") => ({ ...Object.fromEntries(["busy", "refused", "waiting", "started", "failed"].map((k) => [k, (x) => { log.push([tag + k, x]); }])), ...(crashed ? { crashed: (x) => { log.push([tag + "crashed", x]); } } : {}) });
  const go = (ask = {}, where = "local", tag = "") => { chat.start(where, { text: "hello", ...ask }, on(tag)); return sent[sent.length - 1]; };
  const created = (m, id = "t9") => bus.emit("v2_term_created", { type: "v2_term_created", rid: m.rid, terminal: id ? { id } : undefined });
  const error = (m, text) => bus.emit("v2_term_error", { type: "v2_term_error", rid: m.rid, error: text });
  return { listening: () => subs, S, A, L, chat, sent, asks, log, layout, asked, mem, box, sess, go, created, error, pendingFirst };
}
const clock = (t) => t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1795600000000 });
const settled = async () => { for (let i = 0; i < 5; i++) await Promise.resolve(); };
const NO_ANSWER = { NEW_CHAT: "The server did not answer. Check the sidebar before trying again: the chat may have been started.", QUICK_START: "The server did not answer. Check the sidebar: the chat may have been started." };
const NO_ID = { NEW_CHAT: "The server did not say which terminal it started", QUICK_START: "The server did not say which chat it started" };

for (const form of FORMS) {
  test(form + ": a start on this computer sends the picks, waits, and ends on its own answer only; the first message is parked and the Space saved by then", async (t) => {
    clock(t); const r = await make(t, form);
    const m = r.go({ text: "Fix the  tests\nplease", project: PROJECTS[0].path, space: "a", images: [{ data: "x" }], files: ["new/1"] });
    assert.deepEqual({ ...m, rid: 0 }, { type: "v2_term_create", rid: 0, account: "work", model: "sonnet", permissionMode: "default", name: "Fix the tests please", cwd: PROJECTS[0].path, text: "Fix the  tests\nplease", images: [{ data: "x" }], files: ["new/1"] });
    assert.deepEqual(r.log, [["waiting", "Starting…"]]);
    r.created({ rid: "someone-else" }, "t8"); r.error({ rid: "someone-else" }, "no"); assert.equal(r.log.length, 1, "another screen's answer");
    assert.deepEqual(r.layout, [], "nothing in the Space before the chat exists");
    const parked = []; r.log.push = (x) => { if (x[0] === "started") parked.push(r.pendingFirst.get(x[1]), r.layout.length); return Array.prototype.push.call(r.log, x); };
    r.created(m);
    assert.deepEqual(r.log[1], ["started", "t9"]); assert.equal(parked[0].text, "Fix the  tests\nplease"); assert.deepEqual([parked[0].images, parked[0].files, parked[1]], [1, 1, 1]);
    assert.deepEqual(r.layout, [{ spaces: ["s\ta\tWork", "c\tt9\ta"] }]);
    r.created(m); t.mock.timers.tick(30000); assert.equal(r.log.length, 2, "one ending");
  });

  test(form + ": no answer in 20.5 s gives up in the form's words, a late success opens nothing, and the next start works", async (t) => {
    clock(t); const r = await make(t, form), m = r.go({ space: "a" });
    t.mock.timers.tick(20499); assert.equal(r.log.length, 1);
    t.mock.timers.tick(1); assert.deepEqual(r.log[1], ["failed", NO_ANSWER[form]]); assert.equal(r.chat.busy(), false);
    r.created(m); assert.equal(r.log.length, 2, "the late answer"); assert.equal(r.pendingFirst.get("t9"), null); assert.deepEqual(r.layout, []);
    const again = r.go(); assert.notEqual(again.rid, m.rid); r.created(m); assert.equal(r.log.length, 3, "nor is it taken for the next start's");
    r.created(again, "t8"); assert.deepEqual(r.log[3], ["started", "t8"]);
  });

  test(form + ": every other ending gives the form back with its reason: an error, no reason, an answer with no chat, no socket, a folder that is not a project", async (t) => {
    clock(t); const r = await make(t, form);
    r.error(r.go(), "No room"); r.error(r.go(), ""); r.created(r.go(), null);
    r.box.sendOk = false; r.go(); r.box.sendOk = true;
    assert.deepEqual(r.log.filter((x) => x[0] === "failed").map((x) => x[1]), ["No room", "Could not start the chat", NO_ID[form], "Not connected to the server. Try again in a moment."]);
    r.log.length = 0; r.sent.length = 0;
    r.go({ project: "/elsewhere" }); assert.deepEqual([r.log.length, r.log[0][0], r.sent.length], [1, "refused", 0]); assert.match(r.log[0][1], /"\/elsewhere" is not one of this server's projects/);
    t.mock.timers.tick(60000); assert.equal(r.log.length, 1, "no timer of an ended start is left");
  });

  test(form + ": a second press while one waits sends nothing and says so; the first one still ends", async (t) => {
    clock(t); const r = await make(t, form), m = r.go();
    r.go({ text: "again" }, "local", "2:"); assert.equal(r.sent.length, 1); assert.deepEqual(r.log[1], ["2:busy", "Still starting your chat, one moment…"]);
    r.created(m); assert.deepEqual(r.log[2], ["started", "t9"]);
  });

  test(form + ": stop() (the form closed mid-start): a chat that starts is not opened, but its first message is parked and it goes into its Space; a failure of any kind is still told; then nothing listens", async (t) => {
    clock(t); let done; const wait = { answer: () => new Promise((res) => { done = res; }) }, FAILED = "failed";
    let r = await make(t, form, wait), m = r.go({ space: "a" }); r.chat.stop(); r.L.putList("", { ...LIST, account: "work" }); assert.equal(r.box.changes, 0, "a closed form is not redrawn"); assert.equal(r.listening(), 2);
    r.created(m); assert.deepEqual(r.log, [["waiting", "Starting…"]]); assert.deepEqual(r.layout, [{ spaces: ["s\ta\tWork", "c\tt9\ta"] }]); assert.equal(r.pendingFirst.get("t9").text, "hello"); assert.equal(r.listening(), 0);
    r = await make(t, form, wait); m = r.go(); r.chat.stop(); r.error(m, "No room"); r.error(m, "again"); assert.deepEqual(r.log.slice(1), [[FAILED, "No room"]]); assert.equal(r.listening(), 0);
    r = await make(t, form, wait); r.go(); r.chat.stop(); t.mock.timers.tick(30000); assert.deepEqual(r.log.slice(1), [[FAILED, NO_ANSWER[form]]]); assert.equal(r.listening(), 0);
    const far = await make(t, form, wait); far.go({ space: "a" }, "studio"); far.chat.stop(); done({ ok: true, id: "studio~t5" }); await settled();
    assert.deepEqual(far.log, [["waiting", "Starting on Studio…"]]); assert.deepEqual(far.layout, [{ spaces: ["s\ta\tWork", "c\tstudio/t5\ta"] }]); assert.equal(far.listening(), 0);
    for (const [answer, told] of [[() => Promise.resolve({ ok: false, error: "no" }), [FAILED, "no"]], [() => Promise.reject(new Error("x")), ["crashed", "Could not start the chat on Studio."]]]) {
      const bad = await make(t, form, { answer }); bad.go({}, "studio"); bad.chat.stop(); await settled(); assert.deepEqual(bad.log.slice(1), [told]); assert.equal(bad.listening(), 0);
    }
    const idle = await make(t, form); assert.equal(idle.listening(), 2); idle.chat.stop(); assert.equal(idle.listening(), 0);
  });

  test(form + ": a mode the server does not list is not offered, here or on a Linked Server; before its list has come every mode it could have is", async (t) => {
    const r = await make(t, form, { state: { termModes: ["plan", "default"] } }); let p = r.chat.picks("local");
    assert.deepEqual(p.modes.map((m) => m.value), ["default"]); assert.equal(r.go().permissionMode, p.permission, "what is shown is what starts");
    r.sess.set({ modes: ["plan", "default"] }); assert.deepEqual(r.chat.picks("studio").modes.map((m) => m.value), ["default"]);
    const early = await make(t, form, { state: { termModes: [] } }); p = early.chat.picks("local"); assert.deepEqual(p.modes.map((m) => m.value), ["default", "acceptEdits"]);
    p.pick({ permission: "acceptEdits" }); assert.equal(early.chat.picks("local").permission, "acceptEdits"); assert.equal(early.go().permissionMode, "acceptEdits");
  });

  test(form + ": before the model list arrives a saved Claude name is shown and sent as it is, here and on a Linked Server; another account's name is not", async (t) => {
    const name = "claude-opus-5-5[1m]", key = "byx.v2.model.account.work";
    const r = await make(t, form, { store: { [key]: name, [PICKS_KEY]: JSON.stringify({ models: { far: name } }) } });
    assert.equal(r.chat.picks("local").model, name); assert.equal(r.go().model, name); r.error(r.sent[0], "x");
    assert.equal(r.chat.picks("studio").model, name); r.go({}, "studio"); await settled(); assert.equal(r.asks[0][1].model, name);
    for (const bad of ["glm-5.3", "claude-x; calc", "vendor/claude-x", ""]) assert.equal((await make(t, form, { store: { [key]: bad } })).go().model, "sonnet", bad);
    const routed = await make(t, form, { store: { [key]: name }, accounts: [{ id: "work", kind: "claude", default: true, route: { provider: "Z.ai", models: ["glm-5.3"] } }] }); assert.equal(routed.go().model, "glm-5.3", "not a plain Claude login");
  });

  test(form + ": a start on a Linked Server sends its own picks; every other start waits for it, and a failure gives its reason", async (t) => {
    let done; const r = await make(t, form, { answer: () => new Promise((res) => { done = res; }), store: { [PICKS_KEY]: JSON.stringify({ account: "away", permission: "acceptEdits", models: { away: "opus" } }) } });
    r.go({ project: "api", plan: true }, "studio");
    assert.deepEqual(r.asks, [["studio", { text: "hello", name: "hello", project: "api", plan: true, account: "away", model: "opus", permission: "acceptEdits" }]]);
    assert.deepEqual(r.log, [["waiting", "Starting on Studio…"]]); assert.equal(r.chat.busy(), true);
    r.go({}, "studio", "2:"); r.go({}, "local", "3:"); assert.equal(r.asks.length, 1); assert.equal(r.sent.length, 0); assert.deepEqual(r.log.slice(1).map((x) => x[0]), ["2:busy", "3:busy"]);
    done({ ok: false, error: "Studio did not answer." }); await settled();
    assert.deepEqual(r.log[3], ["failed", "Studio did not answer."]); assert.equal(r.chat.busy(), false);
    r.box.answer = { ok: false }; r.go({}, "studio"); await settled(); assert.deepEqual(r.log[5], ["failed", ""], "no reason given: the form has its own words");
  });

  test(form + ": picks on this computer: accounts whose tool is not installed are left out, who or Not signed in, the model list of the account's tool, no plan and no Auto for another tool", async (t) => {
    const r = await make(t, form, { accounts: [{ id: "work", kind: "claude", default: true, who: "a@example.com" }, { id: "alt", kind: "claude", signedIn: false }, { id: "cop", kind: "copilot" }, { id: "cx", kind: "codex", installed: false }], store: { "byx.v2.accountPref": "cx", "byx.v2.newChatPerm": "auto" } });
    let p = r.chat.picks("local");
    assert.deepEqual(p.accounts.map((a) => [a.value, a.hint]), [["work", "a@example.com"], ["alt", "Not signed in"], ["cop", ""]]);
    assert.equal(p.account, "work", "a remembered account that cannot start falls back to the default");
    assert.deepEqual(p.modes.map((m) => m.value), ["default", "acceptEdits", "auto"]);
    p.pick({ permission: "auto" }); p.pick({ account: "cop" }); p = r.chat.picks("local");
    assert.deepEqual([p.account, p.kind, p.model, p.label, p.permission], ["cop", "copilot", "auto", "Auto", "default"], "Copilot's own first model, and no Auto mode");
    assert.deepEqual(p.modes.map((m) => m.value), ["default"]); assert.equal(p.modelMenu().fallback[0][0], "auto");
    p.pick({ model: "claude-opus-5.5" }); const m = r.go();
    assert.deepEqual([m.account, m.model, m.permissionMode], ["cop", "claude-opus-5.5", "default"]); assert.equal(r.mem["byx.v2.model.account.cop"], "claude-opus-5.5");
  });

  test(form + ": a model list that arrives is told, its names show, and a saved model it lacks falls back to its first", async (t) => {
    const r = await make(t, form, { store: { "byx.v2.model.account.work": "claude-opus-5-5", "byx.v2.model.account.home": "claude-gone-1" } });
    r.chat.picks("local").ask(); r.chat.picks("local").ask(); assert.deepEqual(r.asked, ["work"], "asked once");
    r.L.putList("", { ...LIST, account: "work" }); assert.equal(r.box.changes, 1);
    const p = r.chat.picks("local"); assert.deepEqual([p.model, p.label], ["claude-opus-5-5", "Opus 5.5"]); assert.equal(r.go().model, "claude-opus-5-5");
    p.pick({ model: "claude-opus-5-5" }); p.pick({ account: "home" }); r.L.putList("", { ...LIST, account: "home" }); assert.equal(r.chat.picks("local").model, "default", "nor is the other account's pick carried over");
  });

  test(form + ": picks of a Linked Server: its own accounts, modes and models, remembered under its address; not ready and not listed", async (t) => {
    const r = await make(t, form); let p = r.chat.picks("studio");
    assert.deepEqual([p.state, p.account, p.accounts, p.modes.map((m) => m.value)], ["ready", "far", [{ value: "far", label: "far" }, { value: "away", label: "away" }], ["default", "acceptEdits"]]);
    const sig = r.S.picksSig(p); p.pick({ account: "away" }); r.chat.picks("studio").pick({ model: "opus" }); r.chat.picks("studio").pick({ permission: "acceptEdits" });
    assert.deepEqual(JSON.parse(r.mem[PICKS_KEY]), { account: "away", models: { away: "opus" }, permission: "acceptEdits" });
    p = r.chat.picks("studio"); assert.deepEqual([p.account, p.model, p.permission], ["away", "opus", "acceptEdits"]); assert.notEqual(r.S.picksSig(p), sig);
    assert.equal(r.chat.picks("local").account, "work", "this computer's are its own");
    assert.equal(p.modelMenu().link.readOnly, false); r.sess.session.access = () => "read"; assert.equal(p.modelMenu().link.readOnly, true, "asked at each opening");
    p.ask(); assert.deepEqual(r.sess.sent, [{ type: "v2_models", account: "away" }]); assert.deepEqual(r.asked, []);
    r.sess.set({ listed: false }); p = r.chat.picks("studio"); assert.deepEqual([p.state, p.note.text], ["waiting", "Waiting for Studio…"]);
    p.pick({ account: "far" }); assert.equal(JSON.parse(r.mem[PICKS_KEY]).account, "far", "a pick made just as it went is kept");
    r.box.state = { ...r.box.state, machines: [] }; assert.equal(r.chat.picks("studio"), null); assert.equal(r.S.picksSig(null), "");
  });
}

for (const form of FORMS) {
  test(form + ": a folder is refused only against a list of projects; a message that cannot be built is refused and leaves nothing waiting", async (t) => {
    const r = await make(t, form, { state: { projects: [] } });
    r.go({ project: "/elsewhere" }); assert.equal(r.sent[0].cwd, "/elsewhere", "no projects listed yet: the server decides"); r.error(r.sent[0], "x"); r.log.length = 0;
    r.go({ project: "~/x" }); assert.deepEqual(r.log, [["refused", "a folder starting with ~ cannot be sent"]]); assert.equal(r.sent.length, 1); assert.equal(r.chat.busy(), false);
    r.go(); assert.deepEqual([r.log[1], r.sent.length], [["waiting", "Starting…"], 2], "the next start goes out");
  });

  test(form + ": the model saved per tool by an older version is the first choice of an account that has none of its own", async (t) => {
    const store = { "byx.v2.model.byx-claude-code-provider": "opus", "byx.v2.model.account.home": "haiku" }, r = await make(t, form, { store });
    let p = r.chat.picks("local"); assert.equal(p.model, "opus"); p.pick({ account: "home" }); p = r.chat.picks("local"); assert.equal(p.model, "haiku", "its own comes first"); assert.equal(r.go().model, "haiku");
  });

  test(form + ": a Linked Server's model: its name in that Server's list, and a menu for that account with that model ticked", async (t) => {
    const r = await make(t, form, { store: { [PICKS_KEY]: JSON.stringify({ account: "away", models: { away: "claude-opus-5-5" } }) } });
    r.L.putList(ORIGIN, { ...LIST, account: "away" }); r.L.putList("", { ...LIST, account: "away", models: [{ id: "claude-opus-5-5", label: "This computer's name" }] });
    const p = r.chat.picks("studio"), m = p.modelMenu(); assert.equal(p.label, "Opus 5.5");
    assert.deepEqual([m.account, m.current, m.link.origin], ["away", "claude-opus-5-5", ORIGIN]); assert.deepEqual(r.L.modelRows(r.L.listFor(m.link.origin, m.account), { current: m.current }).filter((x) => x.selected).map((x) => x.id), ["claude-opus-5-5"]);
  });
}

// ---- where the two forms differ (the NEW_CHAT and QUICK_START rules)

test("remembers: the page keeps the account and the mode for the next chat; the quick start form starts from the window's account and Asks first, and saves neither", async (t) => {
  const store = { "byx.v2.accountPref": "home", "byx.v2.newChatPerm": "acceptEdits" };
  const page = await make(t, "NEW_CHAT", { store }), p = page.chat.picks("local");
  assert.deepEqual([p.account, p.permission], ["home", "acceptEdits"]); p.pick({ account: "work" }); p.pick({ permission: "auto" });
  assert.deepEqual([page.mem["byx.v2.accountPref"], page.mem["byx.v2.newChatPerm"], page.go().permissionMode], ["work", "auto", "auto"]);
  const quick = await make(t, "QUICK_START", { store, account: "work" }), q = quick.chat.picks("local");
  assert.deepEqual([q.account, q.permission], ["work", "default"]); q.pick({ account: "home" }); q.pick({ permission: "auto" });
  assert.deepEqual([quick.go().account, quick.sent[0].permissionMode], ["home", "auto"]); assert.deepEqual([quick.mem["byx.v2.accountPref"], quick.mem["byx.v2.newChatPerm"]], ["home", "acceptEdits"], "as they were");
  assert.equal((await make(t, "QUICK_START", { store })).chat.picks("local").account, "home", "no window account: the one new chats start on");
});

test("remembers: a mode the account's tool cannot have (Edits allowed for a Copilot login) is shown and sent as Asks first, and stays remembered for the accounts that can", async (t) => {
  const accounts = [{ id: "work", kind: "claude", default: true }, { id: "pilot", kind: "copilot" }], r = await make(t, "NEW_CHAT", { accounts, store: { "byx.v2.newChatPerm": "acceptEdits", "byx.v2.accountPref": "pilot" } });
  const p = r.chat.picks("local"); assert.deepEqual([p.kind, p.permission, p.modes.map((m) => m.value)], ["copilot", "default", ["default"]]);
  assert.equal(r.go().permissionMode, "default"); r.error(r.sent[0], "x"); p.pick({ account: "work" }); assert.equal(r.chat.picks("local").permission, "acceptEdits"); assert.equal(r.go().permissionMode, "acceptEdits");
});

test("holds: the page reads modes, projects and accounts as they are now; the quick start form keeps the ones it opened with", async (t) => {
  for (const [form, modes, accounts, sent] of [["NEW_CHAT", ["default", "acceptEdits"], ["work"], 0], ["QUICK_START", ["default", "acceptEdits", "auto"], ["work", "home"], 1]]) {
    const r = await make(t, form); r.box.state = { ...r.box.state, termModes: ["plan", "default", "acceptEdits"], projects: [{ name: "b", path: "/b" }] }; r.A.setAccounts([{ id: "work", kind: "claude", default: true }]);
    const p = r.chat.picks("local"); assert.deepEqual([p.modes.map((m) => m.value), p.accounts.map((a) => a.value)], [modes, accounts], form);
    r.go({ project: PROJECTS[0].path }); assert.equal(r.sent.length, sent, form + ": the folder is checked against its projects");
  }
});

test("the account table changed: the page's picks are the account a start uses; the quick start form stays on the one it shows", async (t) => {
  const r = await make(t, "NEW_CHAT", { store: { "byx.v2.accountPref": "home" } });
  r.A.setAccounts([{ id: "work", kind: "claude", default: true }]); assert.equal(r.chat.picks("local").account, "work"); assert.equal(r.go().account, "work"); r.error(r.sent[0], "x");
  r.A.setAccounts([{ id: "new", kind: "claude", default: true }]); assert.equal(r.go().account, "new", "also with nothing drawn in between");
  const q = await make(t, "QUICK_START", { account: "home" }); q.A.setAccounts([{ id: "work", kind: "claude", default: true }]); assert.equal(q.chat.picks("local").account, "home"); assert.equal(q.go().account, "home");
});

test("the quick start form's picked model stays when the account's list is refreshed without it being saved again", async (t) => {
  const r = await make(t, "QUICK_START"); r.L.putList("", { ...LIST, account: "work" }); r.chat.picks("local").pick({ model: "claude-opus-5-5" });
  r.mem["byx.v2.model.account.work"] = "default"; r.L.putList("", { ...LIST, account: "work" }); assert.equal(r.go().model, "claude-opus-5-5");
});

test("locks: with a start on this computer waiting, the page can still start one on a Linked Server; the quick start form cannot", async (t) => {
  for (const [form, busy, n] of [["NEW_CHAT", false, 1], ["QUICK_START", true, 0]]) {
    const r = await make(t, form); r.go(); assert.equal(r.chat.busy(), busy, form); r.go({}, "studio", "far:"); await settled(); assert.equal(r.asks.length, n, form);
    assert.deepEqual(r.log[1], n ? ["far:waiting", "Starting on Studio…"] : ["far:busy", "Still starting your chat, one moment…"]);
  }
});

test("checksServer: a Server that went offline is refused by the page before anything is sent; the quick start form asks and gets the refusal back", async (t) => {
  const off = { machines: [{ ...STUDIO, status: "offline" }] }, words = "Studio is not connected, so a chat can't start there.";
  const page = await make(t, "NEW_CHAT", { state: off }); page.go({}, "studio"); assert.deepEqual([page.log, page.asks], [[["refused", words]], []]);
  const quick = await make(t, "QUICK_START", { state: off, answer: { ok: false, error: words } }); quick.go({}, "studio"); await settled();
  assert.deepEqual(quick.log, [["waiting", "Starting on Studio…"], ["failed", words]]);
  for (const form of FORMS) {      // whichever form: a Server that is not listed, or nothing that can start there
    const gone = await make(t, form, { state: { machines: [] } }); gone.go({}, "studio"); assert.deepEqual(gone.log, [["refused", "That Server is no longer linked. Pick where the chat runs."]]);
    const none = await make(t, form, { remote: false }); none.go({}, "studio"); assert.deepEqual(none.log, [["refused", "Starting a chat on Studio is not available with the made-up Servers."]]);
  }
});

test("blankName and images: what a Linked Server is asked with no first message, and pictures only when the form has them", async (t) => {
  const page = await make(t, "NEW_CHAT"); page.go({ text: "", images: [{ data: "x" }] }, "studio"); assert.deepEqual([page.asks[0][1].name, page.asks[0][1].images], ["", [{ data: "x" }]]);
  const quick = await make(t, "QUICK_START"); quick.go({ text: "" }, "studio"); assert.equal(quick.asks[0][1].name, "New chat"); assert.equal("images" in quick.asks[0][1], false);
  assert.equal(quick.S.chatName("one two three four five six seven eight nine ten"), "one two three four five six seven eight…");
});

test("lost: the page ends a start on this computer when the socket goes; with none waiting it says nothing", async (t) => {
  clock(t); const r = await make(t, "NEW_CHAT"); r.chat.lost(); assert.deepEqual(r.log, []); const m = r.go(); r.chat.lost(); r.chat.lost(); r.created(m); t.mock.timers.tick(30000);
  assert.deepEqual(r.log.slice(1), [["failed", "Lost the connection before the server answered. Check the sidebar before trying again: the chat may have been started."]]);
});

test("a Linked Server's start that throws: the page is told in words of its own and can start again", async (t) => {
  const r = await make(t, "NEW_CHAT", { answer: () => Promise.reject(new Error("x")) }); r.go({}, "studio"); await settled();
  assert.deepEqual(r.log[1], ["crashed", "Could not start the chat on Studio."]); assert.equal(r.chat.busy(), false);
});
