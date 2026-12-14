// Byx Desktop's first run, the web side (web/src/lib/firstRun.js, ui/firstRun.js, ui/newChat.js): the CLI cards, the folder a first chat needs, the links that leave the app.
// The gate: none of it shows on a Server's console (transport.js in browser mode), only in Byx Desktop's bundled one. The screens were not driven in a real browser here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");

const WEB = path.join(__dirname, "..", "web", "src");
const load = (f) => import(pathToFileURL(path.join(WEB, f)).href);
const src = (f) => fs.readFileSync(path.join(WEB, f), "utf8");
const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

test("the gate: first run is on for Byx Desktop's console only; a Server's console (browser mode) never shows it", async () => {
  const F = await load("lib/firstRun.js"), T = await load("lib/transport.js");
  assert.equal(T.transportMode(), "browser", "no hand-off from a shell: browser mode, as a Server serves it");
  assert.equal(F.firstRunOn(T.transportMode()), false);
  assert.equal(F.firstRunOn("browser"), false);
  assert.equal(F.firstRunOn(undefined), false);
  assert.equal(F.firstRunOn("desktop"), true);
  const nc = src("ui/newChat.js");
  assert.match(nc, /const desktop = firstRunOn\(transportMode\(\)\);/);
  assert.match(nc, /compact: \(\) => !desktop \|\| !firstRunNow\(getState\(\)\)/, "the cards are built only on Desktop (a Server always gets the short list)");
  assert.match(nc, /folderNeeded\(transportMode\(\), store\(\)\)/);
  assert.match(src("main.js"), /if \(transportMode\(\) === "desktop"\) linksOutside\(document, window\);/);
  assert.ok(!/firstRun|clis/.test(src("ui/pages.js")), "nothing in Settings asks for the CLI check (a Server has no such route)");
});

test("folderNeeded: a Server keeps its default folder; Desktop's first chat needs a folder picked on purpose, then the last one is kept", async () => {
  const F = await load("lib/firstRun.js");
  const s = memStore();
  assert.equal(F.folderNeeded("browser", s), false);
  assert.equal(F.folderNeeded("browser", null), false);
  assert.equal(F.folderNeeded("desktop", s), true);
  F.forgetFolderPickedHere();
  assert.equal(F.folderNeeded("desktop", null), true, "no storage and nothing picked yet: asked");
  assert.equal(F.folderNeeded("desktop", { getItem() { throw new Error("denied"); } }), true);
  F.noteFolderPicked(s);
  assert.equal(F.folderNeeded("desktop", s), false);
  F.forgetFolderPickedHere();
  assert.equal(F.folderNeeded("desktop", s), false, "kept in storage across a reload");
  assert.equal(F.folderNeeded("desktop", memStore()), true, "a fresh storage asks again");
  F.forgetFolderPickedHere();
  assert.match(src("ui/newChat.js"), /else if \(st\.route\.fresh && !desktop\)/, "New session on Desktop keeps the last folder (spec 9)");
});

test("folderNeeded with no working localStorage: a pick holds for the page, so chats can still be started on Desktop", async () => {
  const F = await load("lib/firstRun.js");
  F.forgetFolderPickedHere();
  const broken = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  assert.equal(F.folderNeeded("desktop", broken), true);
  F.noteFolderPicked(broken);
  assert.equal(F.folderNeeded("desktop", broken), false, "the pick is kept in memory when storage throws");
  F.forgetFolderPickedHere();
  assert.equal(F.folderNeeded("desktop", null), true);
  F.noteFolderPicked(null);
  assert.equal(F.folderNeeded("desktop", null), false, "and when there is no storage at all");
  assert.equal(F.folderNeeded("browser", null), false);
  F.forgetFolderPickedHere();
});

test("New chat opened on a project (the sidebar's + or ?project=) counts as a folder picked, so its first Start is not refused", () => {
  const nc = src("ui/newChat.js");
  assert.match(nc, /if \(st\.route\.project\) \{ project = st\.route\.project; ls\.set\("byx\.v2\.project", project\); noteFolderPicked\(store\(\)\); \}/);
});

test("folderNeeded: with localStorage missing or refusing, a pick still counts for this page load (else no chat could ever start on Desktop)", async () => {
  const F = await import(pathToFileURL(path.join(WEB, "lib/firstRun.js")).href + "?no-storage");      // its own module state
  const denied = { getItem() { throw new Error("denied"); }, setItem() { throw new Error("denied"); } };
  assert.equal(F.folderNeeded("desktop", denied), true);
  assert.equal(F.folderNeeded("desktop", null), true);
  F.noteFolderPicked(denied);
  assert.equal(F.folderNeeded("desktop", denied), false, "storage refuses: the in-memory pick holds");
  F.noteFolderPicked(null);
  assert.equal(F.folderNeeded("desktop", null), false, "no storage at all: the in-memory pick holds");
  assert.equal(F.folderNeeded("browser", null), false);
});

test("New chat opened with a project (?project=, a sidebar project) counts as a folder picked: the first Start is not refused", () => {
  const nc = src("ui/newChat.js");
  assert.match(nc, /if \(st\.route\.project\) \{ project = st\.route\.project; ls\.set\("byx\.v2\.project", project\); noteFolderPicked\(store\(\)\); \}/);
  // the folder picker's own pick notes it too
  assert.match(nc, /onPick: \(p\) => \{ project = p; ls\.set\("byx\.v2\.project", p\); noteFolderPicked\(store\(\)\);/);
});

test("cliCards: found with the version, or not found with the official install command and link; unknown kinds, repeats and odd versions dropped", async () => {
  const F = await load("lib/firstRun.js");
  const ans = { ok: true, clis: [{ kind: "claude", found: true, version: "2.1.3" }, { kind: "codex", found: false, version: null }, { kind: "copilot", found: true, version: "<b>1</b>" }, { kind: "evil", found: true }, { kind: "claude", found: false }, null] };
  const win = F.cliCards(ans, "win");
  assert.deepEqual(win.map((c) => [c.kind, c.found, c.version]), [["claude", true, "2.1.3"], ["codex", false, ""], ["copilot", true, ""]]);
  assert.equal(win[0].line, "Found, version 2.1.3"); assert.equal(win[0].command, "");
  assert.equal(win[2].line, "Found (version not known)");
  assert.equal(win[1].line, "Not found on this computer");
  assert.equal(win[1].command, "npm install -g @openai/codex");
  assert.equal(win[1].link, "https://github.com/openai/codex");
  const cl = F.cliCards({ ok: true, clis: [{ kind: "claude", found: false }] }, "win")[0], cu = F.cliCards({ ok: true, clis: [{ kind: "claude", found: false }] }, "unix")[0];
  assert.match(cl.command, /^irm https:\/\/claude\.ai\/install\.ps1 \| iex$/); assert.match(cu.command, /^curl -fsSL https:\/\/claude\.ai\/install\.sh \| bash$/);
  assert.deepEqual(F.cliCards(null), []); assert.deepEqual(F.cliCards({ ok: false, clis: [{ kind: "claude", found: true }] }), []);
  assert.equal(F.anyFound(win), true); assert.equal(F.anyFound(F.cliCards({ ok: true, clis: [{ kind: "codex", found: false }] })), false);
  for (const c of F.CLIS) assert.equal(F.safeExternal(c.link), c.link, c.kind + "'s link is one the shell opens");
  assert.match(src("ui/firstRun.js"), /That sign-in belongs to the CLI: Byx never sees, stores or sends it\./, "whose sign-in it is, said on the cards");
});

test("the first-run screen installs nothing and never handles a login: no write call, no credential words, text only", () => {
  const ui = src("ui/firstRun.js");
  assert.ok(!/ws\.send|v2_term_create|innerHTML/.test(ui), "no terminal is started from here");
  assert.deepEqual([...ui.matchAll(/postJson\(([^)]*\))/g)].map((m) => m[1]), ['"/api/v2/logins", adoptBody(f)'], "its one write: Add on a login folder found on this computer (an account name for it, nothing inside it is touched)");
  assert.match(ui, /getJson\(URL_ \+ \(fresh \? "\?fresh=1" : ""\)\)/);
  assert.ok(!/password|token|api key|apikey|credential|localStorage/i.test(ui), "no credential handling, nothing kept in the page's storage");
});

test("safeExternal: https to a web site only", async () => {
  const F = await load("lib/firstRun.js");
  assert.equal(F.safeExternal("https://github.com/github/copilot-cli"), "https://github.com/github/copilot-cli");
  for (const bad of ["", null, "http://example.com/", "javascript:alert(1)", "file:///C:/x", "tauri://localhost/", "https://user:pw@example.com/", "https://127.0.0.1/", "https://[::1]/",
    "https://localhost/", "https://tauri.localhost/", "https://intranet/", "https://example.com/a b", "https://x.example/" + "a".repeat(2100), "ms-settings:privacy"]) {
    assert.equal(F.safeExternal(bad), "", String(bad));
  }
});

test("openExternal and linksOutside: only Desktop's shell command, only a safe link; other sites never load in the window", async () => {
  const F = await load("lib/firstRun.js");
  const calls = [], copied = [], win = { navigator: { clipboard: { writeText: async (s) => { copied.push(s); } } }, __TAURI_INTERNALS__: { invoke: (cmd, args) => { calls.push([cmd, args]); return Promise.resolve(); } }, location: { href: "http://tauri.localhost/v2/index.html#/new", origin: "http://tauri.localhost" } };
  assert.equal(F.openExternal("https://claude.com/claude-code", win), true);
  assert.deepEqual(calls, [["open_external", { url: "https://claude.com/claude-code" }]]);
  assert.equal(F.openExternal("http://claude.com/", win), false);
  assert.equal(F.openExternal("https://claude.com/", {}), false, "no shell (a Server's page): nothing is sent");
  assert.equal(calls.length, 1);
  const handlers = {}, doc = { addEventListener: (k, fn) => { handlers[k] = fn; }, removeEventListener: (k) => { delete handlers[k]; } };
  const off = F.linksOutside(doc, win);
  let a = null;
  const click = (href) => { let prevented = false; a = { getAttribute: () => href }; handlers.click({ target: { closest: () => a }, defaultPrevented: false, preventDefault: () => { prevented = true; } }); return prevented; };
  assert.equal(click("#/settings"), false, "the console's own routes work as before");
  assert.equal(click("https://github.com/openai/codex"), true); assert.deepEqual(calls[1], ["open_external", { url: "https://github.com/openai/codex" }]);
  assert.equal(click("http://example.com/"), true, "not https: stopped, and not opened"); assert.equal(calls.length, 2);
  assert.deepEqual(copied, ["http://example.com/"], "copied instead"); assert.match(a.title, /Only https links/);
  assert.equal(typeof handlers.auxclick, "function", "middle clicks too");
  off(); assert.equal(handlers.click, undefined);
});

// Seen in the real window (B24): Element.append writes a null argument as the text "null", so the panel showed "null" under its heading once the
// cards had loaded. Every part of the panel that may be absent is filtered out before the append.
test("projects on this computer: split by kind, recent ones ticked, the button counts the ticks, unticked repos are hidden only on the first run", async () => {
  const F = await load("lib/firstRun.js"), now = Date.parse("2026-06-30T00:00:00Z"), day = 24 * 3600 * 1000;
  const c = (path, kind, days, more = {}) => ({ path, name: path, kind, lastActive: days == null ? 0 : now - days * day, chats: 0, listed: kind === "git", auto: kind === "git", ...more });
  const answer = { ok: true, candidates: [c("/a", "git", 1), c("/b", "git", 90), c("/c", "plain", 30), c("/d", "plain", 31), c("/e", "plain", null)], notAdded: 4 };
  const g = F.groupCandidates(answer);
  assert.deepEqual([g.git.map((x) => x.path), g.plain.map((x) => x.path), g.notAdded], [["/a", "/b"], ["/c", "/d", "/e"], 4]);
  assert.deepEqual(F.groupCandidates(null), { git: [], plain: [], notAdded: 0 });
  const ticks = F.defaultTicks(answer.candidates, now);
  assert.deepEqual([...ticks], ["/a", "/c"]);
  assert.equal(F.addLabel(ticks.size), "Add 2 projects");
  assert.equal(F.addLabel(1), "Add 1 project");
  assert.deepEqual(F.addBody(answer.candidates, ticks, true), { op: "add-many", paths: ["/a", "/c"], hide: ["/b"] });
  assert.deepEqual(F.addBody(answer.candidates, ticks, false), { op: "add-many", paths: ["/a", "/c"], hide: [] });
});

test("first run shows both groups and the folded Not added; Add N follows the ticks; Skip for now adds nothing", async (t) => {
  const { install } = require("./helpers/mini-dom");
  const restore = install(), posts = [], real = globalThis.fetch, { makeEvent } = require("./helpers/mini-dom");
  t.after(() => { globalThis.fetch = real; restore(); });
  const cand = (name, kind, lastActive) => ({ name, path: "/w/" + name, kind, lastActive, chats: 0, listed: kind === "git", auto: kind === "git", signals: [] });
  const answer = { ok: true, candidates: [cand("app", "git", Date.now()), cand("notes", "plain", 1)], notAdded: 1, notAddedPaths: ["/w/empty"], limitReached: true, refused: [{ path: "/w/no", code: "EPERM" }], lookedIn: ["/w", "Claude Code history"], mac: true };
  globalThis.fetch = async (url, o) => { if (o && o.method === "POST") posts.push(JSON.parse(o.body)); return { ok: true, status: 200, json: async () => (o && o.method === "POST" ? { ok: true, projects: [] } : answer) }; };
  const { createDiscoverList } = await load("ui/discoverList.js");
  const tick = () => new Promise((r) => setTimeout(r, 10));
  const list = createDiscoverList({ first: true });
  list.start(); await tick();
  const text = () => list.el.textContent, buttons = () => [...list.el.querySelectorAll("button")], btn = (s) => buttons().find((b) => b.textContent === s);
  for (const s of ["Looked in", "Claude Code history", "Git repos (1)", "Local folders (1)", "Not added (1)", "Scan limit reached", "EPERM", "How to allow it on macOS", "Settings › Project folders"]) assert.ok(text().includes(s), s);
  assert.ok(!text().includes("\u2014"), "no em dashes");
  assert.ok(btn("Add 1 project"));
  const boxes = list.el.querySelectorAll("input"); boxes[1].checked = true; boxes[1].dispatchEvent(makeEvent("change"));
  assert.ok(btn("Add 2 projects"));
  btn("Skip for now").click(); await tick();
  assert.deepEqual(posts, []);
  assert.ok(text().includes("Skipped."));
});

test("a project row has one tag: chats and when, else the branch, else the project file; a group shows 8 until Show N more", async (t) => {
  const F = await load("lib/firstRun.js"), now = Date.parse("2026-06-30T00:00:00Z");
  assert.equal(F.projectTag({ chats: 12, lastActive: now - 3 * 24 * 3600 * 1000, branch: "main" }, now), "12 chats · 3d ago");
  assert.equal(F.projectTag({ chats: 0, branch: "main", signals: [".git"] }, now), "main");
  assert.equal(F.projectTag({ chats: 0, signals: ["package.json", "history"] }, now), "package.json");
  assert.equal(F.projectTag({ file: "CLAUDE.md" }, now), "CLAUDE.md");
  assert.equal(F.projectTag(null), "");
  const { install } = require("./helpers/mini-dom"), restore = install(), real = globalThis.fetch;
  t.after(() => { globalThis.fetch = real; restore(); });
  const many = Array.from({ length: 11 }, (_, i) => ({ name: "app" + i, path: "/w/app" + i, kind: "git", branch: "main", chats: 0, lastActive: Date.now(), listed: true, auto: true, signals: [".git"] }));
  globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => ({ ok: true, candidates: many, notAdded: 0, refused: [], lookedIn: [] }) });
  const { createDiscoverList } = await load("ui/discoverList.js");
  const list = createDiscoverList({ first: true });
  list.start(); await new Promise((r) => setTimeout(r, 10));
  const rows = () => list.el.querySelectorAll("label").length, btn = (s) => [...list.el.querySelectorAll("button")].find((b) => b.textContent === s);
  assert.equal(rows(), 8);
  assert.ok(btn("Add 11 projects"), "rows past the first 8 still count");
  btn("Show 3 more").click();
  assert.equal(rows(), 11);
  btn("Show fewer").click();
  assert.equal(rows(), 8);
  assert.ok(list.el.textContent.includes("main"));
});

test("Browse…: the system dialog on Desktop, where cancelled adds nothing; the folder sheet in a browser asks for a folder, with no default row", async (t) => {
  const { folderRows } = await load("ui/folderPicker.js");
  assert.deepEqual(folderRows({ projects: [{ name: "app", path: "/w/app" }], recent: ["/w/other"], noDefault: true }).map((r) => r.path), ["/w/app", "/w/other"]);
  assert.equal(folderRows({ projects: [] })[0].name, "Default folder", "New chat's sheet keeps it");
  const sh = src("lib/shell.js");
  assert.match(sh, /call\("pick_folder"\)/);
  const btn = src("ui/browseFolder.js");
  assert.match(btn, /if \(!hasShell\(\)\) \{ openFolderPicker\(\{ \.\.\.known\(\), title: "Choose a folder", noDefault: true, onPick \}\); return; \}/);
  assert.match(btn, /if \(p\) onPick\(p\)/, "cancelled does nothing");
  for (const f of ["ui/settingsProjects.js", "ui/discoverList.js"]) assert.match(src(f), /browseButton\(\{/, f);
});

test("Turn on Git is only in Settings, on local folders, behind a second press; a Server never builds the first-run list", () => {
  assert.ok(!/turn-on-git|Turn on Git/.test(src("ui/discoverList.js") + src("ui/firstRun.js")));
  assert.match(src("ui/settingsProjects.js"), /p\.kind === "plain" \? armedButton\(\{ label: "Turn on Git"/);
  assert.match(src("ui/firstRun.js"), /if \(!short\) projects\.start\(\);/);
});

test("the first-run panel never appends a bare null (it would show as the text \"null\")", () => {
  const draw = /function draw\(\) \{([\s\S]*?)\r?\n  \}\r?\n/.exec(src("ui/firstRun.js"));
  assert.ok(draw, "draw() in ui/firstRun.js");
  assert.match(draw[1], /el\.append\(\.\.\.\[[\s\S]*\]\.filter\(Boolean\)\);/, "the parts are filtered before el.append");
});
