// The Library's editor, the web side (web/src/lib/editorView.js, web/src/ui/libraryEditor.js): what counts as a change, the stale save's two ways out, the file
// picker's options, the read-only cases, and the rule that text is only ever drawn as text. The fixture (test/fixtures/v2-term/setup-editor-fixture.js) is driven
// over HTTP through the fake server. The screens are driven in a real browser by test/v2-library-editor-browser.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), net = require("net");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, ".."), SRC = path.join(ROOT, "web", "src");
const lib = () => import(pathToFileURL(path.join(SRC, "lib", "editorView.js")).href);
const src = (f) => fs.readFileSync(path.join(SRC, f), "utf8");

test("dirty: a change is a change, line ends alone are not (a text box turns CRLF into LF by itself)", async () => {
  const { dirty, eol } = await lib();
  assert.equal(dirty("a\nb\n", "a\nb\n"), false);
  assert.equal(dirty("a\r\nb\r\n", "a\nb\n"), false, "a file with Windows line ends is not changed by being opened");
  assert.equal(dirty("a\rb", "a\nb"), false);
  assert.equal(dirty("a\nb\n", "a\nb"), true, "a removed last line end is a change");
  assert.equal(dirty("", " "), true); assert.equal(dirty("", ""), false); assert.equal(dirty(null, ""), false); assert.equal(dirty(undefined, "x"), true);
  assert.equal(eol("a\r\n\rb"), "a\n\nb");
});

test("the stale flow: the banner blocks Save; Load the newer version replaces the text, Keep my text keeps it on the newer base", async () => {
  const { loadedState, staleState, afterStale, canSave, unsaved } = await lib();
  const s0 = loadedState({ text: "one\n", hash: "H1" });
  assert.deepEqual(s0, { text: "one\n", loaded: "one\n", base: "H1", stale: null, overwrite: false });
  assert.equal(canSave(s0), false, "nothing changed yet"); assert.equal(unsaved(s0), false);
  const typed = { ...s0, text: "mine\n" };
  assert.equal(canSave(typed), true); assert.equal(canSave(typed, { busy: true }), false); assert.equal(canSave(typed, { editable: false }), false); assert.equal(unsaved(typed), true);
  const stale = staleState(typed, "H2");
  assert.deepEqual(stale.stale, { current: "H2" }); assert.equal(stale.text, "mine\n", "the text is never dropped by a refusal"); assert.equal(stale.base, "H1");
  assert.equal(canSave(stale), false, "no second Save until the person chose"); assert.equal(unsaved(stale), true);

  const loaded = afterStale(stale, "load", { text: "theirs\n", hash: "H2" });
  assert.deepEqual(loaded, { text: "theirs\n", loaded: "theirs\n", base: "H2", stale: null, overwrite: false });
  assert.equal(canSave(loaded), false); assert.equal(unsaved(loaded), false);
  assert.equal(afterStale(stale, "load", null), stale, "the newer version could not be read: nothing changes, the banner stays");

  const kept = afterStale(stale, "keep");
  assert.equal(kept.text, "mine\n"); assert.equal(kept.base, "H2", "the next save stands on the newer version"); assert.equal(kept.stale, null); assert.equal(kept.overwrite, true);
  assert.equal(canSave(kept), true, "the next Save is the deliberate overwrite"); assert.equal(unsaved(kept), true);
  const same = afterStale(staleState({ ...s0 }, "H2"), "keep");
  assert.equal(canSave(same), true, "kept text that equals the old copy still overwrites the newer one");
  assert.equal(afterStale(stale, "keep", { text: "theirs\n", hash: "H3" }).base, "H3", "a hash read just now wins over the one the refusal named");
  assert.ok(afterStale(staleState(typed, ""), "keep").stale, "without a newer hash the banner stays (a save would only be refused again)");
  assert.equal(afterStale(stale, "bogus"), stale); assert.equal(afterStale(typed, "keep"), typed, "not stale: no change"); assert.equal(afterStale(null, "keep"), null);
});

test("fileOptions: text files only, SKILL.md first, the open file always there, and a count of what is left out", async () => {
  const { fileOptions } = await lib();
  const files = [{ file: "refs/style.md", bytes: 2048, text: true }, { file: "logo.png", bytes: 9000, text: false }, { file: "SKILL.md", bytes: 512, text: true }, { file: "a.txt", bytes: 20480, text: true }];
  assert.deepEqual(fileOptions(files, "SKILL.md"), { options: [{ value: "SKILL.md", label: "SKILL.md", hint: "512 B" }, { value: "a.txt", label: "a.txt", hint: "20 KB" }, { value: "refs/style.md", label: "refs/style.md", hint: "2.0 KB" }], other: 1 });
  assert.deepEqual(fileOptions([{ file: "review.md", bytes: 10, text: true }], "review.md").options.map((o) => o.value), ["review.md"], "one file: no picker worth showing");
  assert.deepEqual(fileOptions([], "SKILL.md"), { options: [{ value: "SKILL.md", label: "SKILL.md", hint: "" }], other: 0 });
  assert.deepEqual(fileOptions(files, "logo.png").options.map((o) => o.value), ["SKILL.md", "a.txt", "logo.png", "refs/style.md"], "the open file is listed even when it is not text");
  assert.deepEqual(fileOptions(null), { options: [], other: 0 }); assert.deepEqual(fileOptions([null, {}, { file: 3 }]), { options: [], other: 0 });
});

test("itemOf: an id or an object from the map; only the four kinds the store holds; nothing else opens the editor", async () => {
  const { itemOf, storePath, storeRowId } = await lib();
  assert.deepEqual(itemOf("skill:release-notes"), { id: "skill:release-notes", kind: "skill", name: "release-notes", label: "Skill", title: "release-notes", where: "store", source: "", description: "", text: "" });
  assert.equal(itemOf({ id: "command:git/review.md" }).name, "git/review.md"); assert.equal(itemOf({ id: "agent:explore.md" }).label, "Agent"); assert.equal(itemOf("instructions:instructions-home").label, "Instructions");
  const p = itemOf({ id: "skill:pdf-tools", where: "plugin", plugin: "writer-tools", description: "Reads PDF files", text: "# pdf" });
  assert.equal(p.where, "plugin"); assert.equal(p.source, "writer-tools"); assert.equal(p.description, "Reads PDF files"); assert.equal(p.text, "# pdf");
  assert.equal(itemOf({ id: "skill:x", where: "project", project: "web-shop" }).source, "web-shop"); assert.equal(itemOf({ id: "skill:x", where: "account" }).where, "store", "an unknown place is the store, where the server decides");
  for (const bad of [null, undefined, "", "mcp:files", "memory:hub", "folder:abc", "skill:", "nokind", 7, {}, { id: 5 }, "__proto__:x", "constructor:x"]) assert.equal(itemOf(bad), null, String(bad));
  assert.equal(storePath(itemOf("skill:release-notes"), "refs/a.md"), "skills/release-notes/refs/a.md"); assert.equal(storePath(itemOf("skill:release-notes"), ""), "skills/release-notes/SKILL.md");
  assert.equal(storePath(itemOf("instructions:instructions")), "instructions.md"); assert.equal(storePath(itemOf("command:git/review.md")), "commands/git/review.md"); assert.equal(storePath(itemOf("agent:explore.md")), "agents/explore.md"); assert.equal(storePath(null), "");
  assert.equal(storeRowId({ kind: "skill", id: "grilling" }), "skill:grilling");
  for (const row of [{ kind: "lib", type: "skill", id: "x" }, { kind: "mine", id: "p1" }, { kind: "mcp", id: "files" }, { kind: "skill", id: "" }, null]) assert.equal(storeRowId(row), "");
});

test("canEdit: a store item with text is edited; a plugin or project item, a Read only device, a missing or binary file open read only with one sentence", async () => {
  const { canEdit, itemOf } = await lib();
  const it = itemOf("skill:release-notes"), ok = { ok: true, text: "x", hash: "H", editable: true };
  assert.deepEqual(canEdit(it, ok), { ok: true, tag: "", why: "" });
  const plug = canEdit(itemOf({ id: "skill:pdf-tools", where: "plugin" }), ok);
  assert.equal(plug.ok, false); assert.equal(plug.tag, "From plugin"); assert.match(plug.why, /plugin/);
  const proj = canEdit(itemOf({ id: "skill:x", where: "project" }), null);
  assert.equal(proj.ok, false); assert.equal(proj.tag, "From project"); assert.match(proj.why, /project/);
  assert.deepEqual(canEdit(it, null), { ok: false, tag: "", why: "Could not reach the server." });
  assert.deepEqual(canEdit(it, { ok: true, device: true, access: "read", counts: {} }), { ok: false, tag: "Read only", why: "This device is Read only, so the text is not shown." });
  assert.equal(canEdit(it, { ok: false, error: "The store has no such item.", code: "missing" }).why, "The store has no such item.");
  assert.match(canEdit(it, { ok: true, text: "", hash: "H", editable: false }).why, /not text, or is over 200 KB/);
  assert.match(canEdit(it, { ok: true, text: "", hash: "", editable: false }).why, /too large/);
  assert.equal(canEdit(null, ok).ok, false);
});

test("lastSave, failText and savedText: the newest undoable save of this item, and plain sentences", async () => {
  const { lastSave, failText, savedText } = await lib();
  const history = [{ op: "o4", type: "adopt", status: "done", items: ["skill:a"], undoable: true, what: "Adopt skill a" }, { op: "o3", type: "save", status: "done", items: ["skill:b"], undoable: true, what: "Edit skill b (SKILL.md)" },
    { op: "o2", type: "save", status: "undone", items: ["skill:a"], undoable: false, what: "Edit skill a (SKILL.md)" }, { op: "o1", type: "save", status: "done", items: ["skill:a"], undoable: false, why: "Undo the later change first: Adopt skill a", what: "Edit skill a (refs/x.md)" }];
  assert.deepEqual(lastSave(history, "skill:b"), { op: "o3", what: "Edit skill b (SKILL.md)", undoable: true, why: "" });
  assert.deepEqual(lastSave(history, "skill:a"), { op: "o1", what: "Edit skill a (refs/x.md)", undoable: false, why: "Undo the later change first: Adopt skill a" }, "an undone save is skipped; a blocked one says why");
  assert.equal(lastSave(history, "skill:c"), null); assert.equal(lastSave(null, "skill:a"), null); assert.equal(lastSave([null, {}], "skill:a"), null);
  assert.equal(failText(null), "Could not reach the server."); assert.equal(failText({ ok: false, error: "This changed since you opened it.", code: "stale" }), "This changed since you opened it.");
  assert.equal(failText({ ok: false, code: "stale" }), "This changed since you opened it."); assert.match(failText({ ok: false, error: "bad text", code: "bad" }), /cannot be saved/);
  assert.equal(failText({ ok: false, error: "internal error" }), "That did not work. Try again."); assert.equal(failText({ ok: false, error: "not connected" }), "not connected.");
  assert.equal(savedText({ ok: true, op: "o9", hash: "H" }), "Saved. Chats pick it up at their next start."); assert.match(savedText({ ok: true, op: "", hash: "H" }), /Nothing changed/);
});

test("the editor draws text as text only, uses no browser dialog and no em dash, and every class it uses has a rule", () => {
  const ui = src("ui/libraryEditor.js"), view = src("lib/editorView.js");
  for (const s of [ui, view]) {
    assert.doesNotMatch(s, /innerHTML|insertAdjacentHTML|outerHTML|document\.write|DOMParser|createContextualFragment|srcdoc/, "no markup is ever parsed");
    assert.doesNotMatch(s, /\b(?:window\.)?(?:confirm|alert|prompt)\(/, "unsaved text is asked about through confirmDialog");
    assert.doesNotMatch(s, /\u2014|\u2013/, "no em or en dashes");
  }
  assert.doesNotMatch(ui, /lib\/markdown\.js|renderMd/, "a skill's Markdown is not rendered: it is shown as typed");
  assert.match(ui, /h\("textarea", \{ class: "field mono le-text"/, "one plain text box");
  assert.match(ui, /area\.value = /, "the text goes in as the box's value");
  const css = src("library.css") + src("components.css") + src("pages.css");
  const used = new Set([...ui.matchAll(/class: "([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/)).concat([...ui.matchAll(/cls: "([^"]+)"/g)].flatMap((m) => m[1].split(/\s+/))));
  const missing = [...used].filter((c) => c && !new RegExp("\\." + c.replace(/[\\^$.*+?()[\]{}|-]/g, "\\$&") + "(?![\\w-])").test(css));
  assert.deepEqual(missing, [], "classes without a rule");
  const lcss = src("library.css"), tokens = src("tokens.css");
  const mine = lcss.slice(lcss.indexOf("/* ---- the editor"));
  assert.ok(mine.length > 50 && lcss.indexOf("/* ---- the editor") > 0, "the editor's rules are appended at the end of library.css");
  assert.doesNotMatch(mine, /#[0-9a-f]{3,8}\b|rgb\(|hsl\(/i, "tokens only, no colours of its own");
  const defined = new Set([...tokens.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  assert.deepEqual([...new Set([...mine.matchAll(/var\((--[a-z0-9-]+)/g)].map((m) => m[1]))].filter((v) => !defined.has(v)), []);
});

test("the Library opens the editor: an Edit button for a row the store holds, and the byx:lib-edit event (the map never imports the editor)", () => {
  const l = src("ui/library.js");
  assert.match(l, /import \{ openLibraryEditor, storeItem, loadStore \} from "\.\/libraryEditor\.js";/);
  assert.match(l, /document\.addEventListener\("byx:lib-edit", \(e\) => \{ openLibraryEditor\(\{ item: e\.detail && e\.detail\.item, onSaved:/);
  assert.match(l, /rowEdits\(cur, storeItem\(sid\)\) \? fk\(button\("Edit", \{ onClick: \(\) => openLibraryEditor\(/);
  const ui = src("ui/libraryEditor.js");
  assert.match(ui, /export function openLibraryEditor\(\{ item, onSaved \} = \{\}\)/);
  assert.match(ui, /"\/api\/v2\/setup\/item\?item="/); assert.match(ui, /op: "save", item: it\.id, file: st\.file, text: s\.text, base: s\.base/); assert.match(ui, /op: "undo", id: last\.op/);
  assert.doesNotMatch(ui, /setupMap|firstRun/, "it stands alone");
  assert.match(ui, /if \(open\) \{ open\.focus\(\); return open\.handle; \}/, "one editor at a time");
});

test("rowEdits: the Library's Edit shows only when the store's one copy is what every account folder of the row links", async () => {
  const V = await lib();
  const row = (sources, id = "grilling") => ({ kind: "skill", id, sources });
  const U = (root) => ({ kind: "user", root }), P = { kind: "project", root: "example-app" };
  const item = (using, variants = []) => ({ id: "skill:grilling", name: "grilling", variants, links: [...new Set(using.map((u) => u.account))], using });
  const L = (account, variant = "grilling") => ({ account, variant, folder: false });
  assert.equal(V.rowEdits(row([U(".claude")]), item([L("you")])), true, "one account folder, linked");
  assert.equal(V.rowEdits(row([U(".claude"), U(".claude-work"), P]), item([L("you"), L("work")])), true, "both account folders linked; a project copy beside them does not matter");
  assert.equal(V.rowEdits(row([P]), item([L("you")])), false, "a project's own skill of the same name is not the store's copy");
  assert.equal(V.rowEdits(row([U(".claude")]), item([])), false, "in the store, but no account links it: the row shows an account copy that was never adopted");
  assert.equal(V.rowEdits(row([U(".claude"), U(".claude-work")]), item([L("you")])), false, "one of two account copies was never adopted");
  assert.equal(V.rowEdits(row([U(".claude"), U(".claude-work")]), item([L("you"), L("work", "grilling-work")], ["grilling-work"])), false, "two copies side by side: which one the row shows is not known here");
  assert.equal(V.rowEdits(row([U(".claude")]), item([L("you", "grilling-you")])), false, "the account links another copy than the one Edit would open");
  assert.equal(V.rowEdits(row([U(".claude")]), null), false, "the store does not hold it");
  assert.equal(V.rowEdits({ kind: "lib", type: "agent", id: "reviewer", sources: [U(".claude")] }, item([L("you")])), false, "only skill rows");
  assert.equal(V.rowEdits(row(undefined), item([L("you")])), false); assert.equal(V.rowEdits(null, null), false);
});

// ---- the real store module (v2/setup-adopt.js) in a temp folder: what it answers is what the editor's pure parts read. A decoy HOME stays empty.
test("against the real store module: read, save, a stale base, undo, and names that are no file are refused", { skip: (() => { try { cp.execFileSync("git", ["--version"], { stdio: "ignore" }); return false; } catch { return "git is not installed here"; } })() }, async () => {
  const os = require("os"), { createSetupAdopt } = require("../v2/setup-adopt");
  const V = await lib();
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "led-")), decoy = fs.mkdtempSync(path.join(os.tmpdir(), "led-decoy-")), store = path.join(root, "store");
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^BYX_/i.test(k) && !/^GIT_/i.test(k)));
  try {
    fs.mkdirSync(path.join(store, "skills", "release-notes", "refs"), { recursive: true });
    fs.writeFileSync(path.join(store, "skills", "release-notes", "SKILL.md"), "---\r\nname: release-notes\r\n---\r\nWrite the notes.\r\n");
    fs.writeFileSync(path.join(store, "skills", "release-notes", "refs", "style.md"), "short lines\n");
    fs.writeFileSync(path.join(store, "skills", "release-notes", "logo.bin"), Buffer.from([0, 1, 2, 0]));
    fs.writeFileSync(path.join(root, "secret.md"), "outside the store\n");
    const s = createSetupAdopt({ home: root, dataDir: path.join(root, "data"), accounts: () => [], defaultStore: () => store, env: { ...env, HOME: decoy, USERPROFILE: decoy }, consent: () => false });
    const it = V.itemOf("skill:release-notes"), status = async (fn) => { try { await fn(); return 200; } catch (e) { return e.status; } };

    const r = { ok: true, ...s.read(it.id, "") };
    assert.deepEqual(V.canEdit(it, r), { ok: true, tag: "", why: "" }); assert.equal(r.file, "SKILL.md");
    assert.deepEqual(V.fileOptions(r.files, r.file), { options: [{ value: "SKILL.md", label: "SKILL.md", hint: "49 B" }, { value: "refs/style.md", label: "refs/style.md", hint: "12 B" }], other: 1 });
    let st = V.loadedState(r);
    const box = V.eol(st.text);      // what a text box gives back for a file with Windows line ends
    assert.equal(V.canSave({ ...st, text: box }), false, "opening a CRLF file is not a change");
    st = { ...st, text: box + "One more line.\n" };
    assert.equal(V.canSave(st), true);
    const saved = await s.save(it.id, r.file, st.text, st.base, "you");
    assert.ok(saved.op && saved.hash && saved.hash !== r.hash);
    assert.equal(V.savedText({ ok: true, ...saved }), "Saved. Chats pick it up at their next start.");

    // a second editor still on the old copy: refused, with the newer hash; Keep my text then saves on it
    let e = null; try { await s.save(it.id, r.file, "theirs\n", r.hash, "you"); } catch (x) { e = x; }
    assert.equal(e.status, 409); assert.equal(e.code, "stale"); assert.equal(e.current, saved.hash);
    assert.equal(V.failText({ ok: false, error: e.message, code: e.code }), "This changed since you opened it.");
    const stale = V.staleState({ ...V.loadedState(r), text: "theirs\n" }, e.current), kept = V.afterStale(stale, "keep");
    assert.equal(V.canSave(kept), true);
    const over = await s.save(it.id, r.file, kept.text, kept.base, "you");
    assert.equal(s.read(it.id, "").text, "theirs\n"); assert.equal(s.read(it.id, "").hash, over.hash);

    // Undo last save: the newest save of this item, and the text is back
    const last = V.lastSave((await s.view()).history, it.id);
    assert.equal(last.op, over.op); assert.equal(last.undoable, true); assert.match(last.what, /^Edit skill release-notes \(SKILL\.md\)$/);
    assert.equal((await s.undo(last.op, "you")).undone, over.op);
    assert.equal(s.read(it.id, "").text, box + "One more line.\n", "exactly what the first save left");
    assert.equal(V.lastSave((await s.view()).history, it.id).op, saved.op, "the save before it is the next to undo");

    // a file that is not text opens read only; names that are no file of the item are refused, with or without Windows separators
    assert.equal(V.canEdit(it, { ok: true, ...s.read(it.id, "logo.bin") }).ok, false);
    for (const [item, file] of [["skill:release-notes", "../../secret.md"], ["skill:release-notes", "..\\..\\secret.md"], ["skill:release-notes", "refs\\style.md"], ["skill:release-notes", "C:\\x.md"], ["skill:release-notes", "/etc/passwd"], ["skill:..", ""], ["skill:../store", ""], ["agent:../secret.md", ""], ["command:..\\secret.md", ""], ["instructions:../secret", ""]]) {
      assert.equal(await status(() => s.read(item, file)), 400, item + " " + file);
      assert.equal(await status(() => s.save(item, file, "x\n", "", "you")), 400, "save " + item + " " + file);
    }
    assert.equal(fs.readFileSync(path.join(root, "secret.md"), "utf8"), "outside the store\n");
    assert.deepEqual(fs.readdirSync(decoy), [], "nothing was written to the decoy home");
  } finally { fs.rmSync(root, { recursive: true, force: true }); fs.rmSync(decoy, { recursive: true, force: true }); }
});

// ---- the fixture, over HTTP through the fake server (BYX_FAKE_SETUP_EDITOR=1)
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });
async function withFake(env, fn) {
  const port = await free();
  const fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "ignore"] });
  try {
    await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
    const base = "http://127.0.0.1:" + port;
    const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json().catch(() => null) }; };
    const post = async (p, b) => { const r = await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json().catch(() => null) }; };
    return await fn({ get, post });
  } finally { fake.kill(); }
}

test("the fixture: read, save, 409 for a stale base with the newer hash, then the newer text; undo; off without its flag", async () => {
  await withFake({ BYX_FAKE_SETUP_EDITOR: "1" }, async ({ get, post }) => {
    const A = "/api/v2/setup/adopt", I = "/api/v2/setup/item?item=";
    const view = await get(A);
    assert.equal(view.status, 200); assert.ok(view.body.items.some((i) => i.id === "skill:release-notes")); assert.deepEqual(view.body.history.filter((h) => h.type === "save"), []);
    const sk = await get(I + "skill%3Arelease-notes");
    assert.equal(sk.body.file, "SKILL.md"); assert.equal(sk.body.editable, true); assert.ok(sk.body.files.length > 1); assert.match(sk.body.text, /^---\nname: release-notes/);
    assert.equal((await get(I + "skill%3Arelease-notes&file=refs%2Fstyle.md")).body.file, "refs/style.md");
    assert.equal((await get(I + "skill%3Anope")).status, 404);
    const saved = await post(A, { op: "save", item: "skill:release-notes", file: "SKILL.md", text: "new text\n", base: sk.body.hash });
    assert.equal(saved.status, 200); assert.ok(saved.body.op); assert.notEqual(saved.body.hash, sk.body.hash);
    assert.equal((await get(I + "skill%3Arelease-notes")).body.text, "new text\n");
    const again = await post(A, { op: "save", item: "skill:release-notes", file: "SKILL.md", text: "other\n", base: sk.body.hash });
    assert.equal(again.status, 409); assert.equal(again.body.code, "stale"); assert.equal(again.body.current, saved.body.hash, "an old base is refused with the hash of what is there now");
    const h = (await get(A)).body.history;
    assert.equal(h[0].type, "save"); assert.equal(h[0].undoable, true); assert.deepEqual(h[0].items, ["skill:release-notes"]);
    const undone = await post(A, { op: "undo", id: h[0].op });
    assert.equal(undone.status, 200); assert.equal(undone.body.undone, h[0].op); assert.equal((await get(I + "skill%3Arelease-notes")).body.text, sk.body.text, "undo puts back exactly what was there");
    assert.equal((await post(A, { op: "undo", id: h[0].op })).status, 400);

    // the agent a chat edits meanwhile: it opens with base STALE, the save is refused, and the next read is the newer version
    const ag = await get(I + "agent%3Areviewer.md");
    assert.equal(ag.body.hash, "STALE");
    const refused = await post(A, { op: "save", item: "agent:reviewer.md", file: "reviewer.md", text: "mine\n", base: "STALE" });
    assert.equal(refused.status, 409); assert.deepEqual([refused.body.ok, refused.body.code, refused.body.current], [false, "stale", "NEW"]);
    const newer = await get(I + "agent%3Areviewer.md");
    assert.equal(newer.body.hash, "NEW"); assert.notEqual(newer.body.text, ag.body.text);
    assert.equal((await post(A, { op: "save", item: "agent:reviewer.md", file: "reviewer.md", text: "mine\n", base: "NEW" })).status, 200, "Keep my text: the newer base is accepted");
    assert.equal((await get(I + "agent%3Abig.bin.md")).body.editable, false);
    assert.equal((await post(A, { op: "adopt", item: "skill:x", account: "work" })).status, 400, "the editor's fixture changes nothing else");
  });
  await withFake({}, async ({ get }) => { const r = await get("/api/v2/setup/item?item=skill%3Arelease-notes"); assert.notEqual(r.status, 200, "off by default: the fake server answers as it always did"); });
});
