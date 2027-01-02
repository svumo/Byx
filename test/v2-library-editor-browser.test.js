// The Library's editor in a REAL headless Chrome (skipped when no Chrome or Edge is installed, or the console is not built). It serves the built public/v2 with the
// fake server (BYX_FAKE_LIBRARY=1 for the rows, BYX_FAKE_SETUP_EDITOR=1 for the store: test/fixtures/v2-term/setup-editor-fixture.js), so nothing live is touched.
// What it drives: the text is drawn as text, Save is off until something changed, a stale save keeps the text and offers both ways out, Undo last save puts the
// text back, a plugin's item is read only, closing with unsaved text asks. And at a phone (390), 1280 and 1600, light and dark: nothing off screen, 44 px buttons
// on the phone. BYX_EDITOR_SHOTS=<folder> keeps a picture of every screen there, to look at.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), cp = require("child_process"), os = require("os"), net = require("net");
const { findBrowser } = require("../v2/livebrowser");
const { TEST_CHROME_DIR } = require("./helpers/chrome-dir");      // the fake server's live browser never touches the real ~/.byx/chrome-profiles
const { removeProfile } = require("./helpers/remove-profile");
const { connect } = require("../v2/cdp");

const ROOT = path.join(__dirname, "..");
const CHROME = findBrowser(), BUILT = fs.existsSync(path.join(ROOT, "public", "v2", "index.html"));
const SKIP = !CHROME ? "no Chrome or Edge here" : !BUILT ? "the console is not built (npm run web:build)" : false;
const SHOTS = process.env.BYX_EDITOR_SHOTS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const free = () => new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

let fake, browser, cdp, origin, profile;
test.before(async () => {
  if (SKIP) return;
  const port = await free();
  fake = cp.spawn(process.execPath, [path.join(ROOT, "test", "fixtures", "v2-term", "fake-server.js"), String(port)], { cwd: ROOT, env: { ...process.env, BYX_FAKE_LIBRARY: "1", BYX_FAKE_SETUP_EDITOR: "1", BYX_CHROME_DIR: TEST_CHROME_DIR }, stdio: ["ignore", "pipe", "ignore"] });
  await new Promise((res, rej) => { let s = ""; fake.stdout.on("data", (d) => { s += d; if (s.includes("fake Byx on")) res(); }); fake.on("exit", (c) => rej(new Error("fake server exited " + c))); });
  origin = "http://127.0.0.1:" + port;
  profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-lib-editor-test-"));
  browser = cp.spawn(CHROME, ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 200 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  cdp = await connect(ws, { timeoutMs: 30000 });
});
test.after(async () => { try { cdp && cdp.close && cdp.close(); } catch { /* gone */ } try { browser && browser.kill(); } catch { /* gone */ } try { fake && fake.kill(); } catch { /* gone */ } await removeProfile(profile, browser); });

const BOX = ".modal--libedit";
// what is wrong with the sheet on screen, and its sizes
const MEASURE = `(() => {
  const box = document.querySelector('${BOX}'), bad = [], phone = innerWidth < 900;
  if (!box) return { bad: ['no sheet'] };
  const r = box.getBoundingClientRect();
  if (r.left < -.5 || r.top < -.5 || r.right > innerWidth + .5 || r.bottom > innerHeight + .5) bad.push('the sheet is off screen');
  if (document.documentElement.scrollWidth > innerWidth) bad.push('the page overflows sideways');
  for (const el of box.querySelectorAll('button, textarea')) {
    if (!el.getClientRects().length) continue;
    const b = el.getBoundingClientRect(), name = el.textContent.trim().slice(0, 30) || el.getAttribute('aria-label') || el.tagName;
    if (b.left < r.left - .5 || b.right > r.right + .5 || b.top < r.top - .5 || b.bottom > r.bottom + .5) bad.push(name + ' is outside the sheet');
    if (phone && el.tagName === 'BUTTON' && b.height < 43.5) bad.push(name + ' is under 44px: ' + b.height);
    const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2); if (!hit || !(el === hit || el.contains(hit))) bad.push(name + ' is covered');
  }
  for (const el of box.querySelectorAll('.le-meta, .le-banner, .sheet-foot, .sheet-head, .sheet-body')) if (el.scrollWidth > el.clientWidth + 1) bad.push(el.className + ' overflows sideways');
  const ta = box.querySelector('textarea'), shown = (el) => !!el && el.getClientRects().length > 0, btn = (t) => [...box.querySelectorAll('.sheet-foot button')].find((b) => b.textContent.trim() === t);
  return { bad, w: Math.round(r.width), h: Math.round(r.height), vw: innerWidth, vh: innerHeight, taH: shown(ta) ? Math.round(ta.getBoundingClientRect().height) : 0, readOnly: !!ta && ta.readOnly,
    save: shown(btn('Save')) ? (btn('Save').disabled ? 'off' : 'on') : 'none', undo: shown(btn('Undo last save')) ? (btn('Undo last save').disabled ? 'off' : 'on') : 'none',
    tags: [...box.querySelectorAll('.le-meta .tag')].map((t) => t.textContent), file: (box.querySelector('.le-meta .le-file') || {}).textContent || '', picker: shown(box.querySelector('.le-meta .pkb')),
    banner: shown(box.querySelector('.le-banner .banner')), msg: box.querySelector('.le-msg').textContent, why: box.querySelector('.le-why').textContent, title: box.querySelector('h2').textContent,
    markup: box.querySelectorAll('.le-body b, .le-body script').length - box.querySelectorAll('.le-banner b').length };
})()`;

/** A page on the Library at this size and theme, with a clean store. fn gets helpers that drive the editor. */
async function withPage(w, h, mobile, theme, fn) {
  await fetch(origin + "/fake/setup-editor/reset");
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 30000 });
  const ev = async (expression) => { const r = await S("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails).slice(0, 400)); return r.result.value; };
  const until = async (expression, what) => { for (let i = 0; i < 100; i++) { if (await ev(expression)) return; await sleep(100); } assert.fail(what + " (" + w + "x" + h + " " + theme + ")"); };
  const P = {
    ev, S, until,
    open: async (item, ready) => { await ev("document.dispatchEvent(new CustomEvent('byx:lib-edit', { detail: { item: " + JSON.stringify(item) + " } }))"); await until("!!document.querySelector('" + BOX + "') && " + (ready || "document.querySelector('" + BOX + " textarea').value.length > 0"), "the editor opened"); await sleep(250); },
    type: async (text) => { await ev("(() => { const t = document.querySelector('" + BOX + " textarea'); t.focus(); t.setSelectionRange(t.value.length, t.value.length); })()"); await S("Input.insertText", { text }); await sleep(150); },
    press: async (label, root = BOX) => { await ev("[...document.querySelectorAll(" + JSON.stringify(root + " button") + ")].find((b) => b.textContent.trim() === " + JSON.stringify(label) + ").click()"); await sleep(250); },
    text: () => ev("document.querySelector('" + BOX + " textarea').value"),
    measure: () => ev(MEASURE),
    closed: () => until("!document.querySelector('" + BOX + "')", "the editor closed"),
    shot: async (name) => { if (SHOTS) { fs.mkdirSync(SHOTS, { recursive: true }); fs.writeFileSync(path.join(SHOTS, name + "-" + w + "-" + theme + ".png"), Buffer.from((await S("Page.captureScreenshot", { format: "png" })).data, "base64")); } },
  };
  try {
    for (const d of ["Page", "Runtime"]) await S(d + ".enable");
    await S("Emulation.setDeviceMetricsOverride", { width: w, height: h, deviceScaleFactor: 1, mobile });
    await S("Page.addScriptToEvaluateOnNewDocument", { source: "try { localStorage.setItem('byx.v2.theme', " + JSON.stringify(theme) + "); localStorage.setItem('byx.v2.lib.tab', 'all'); } catch (e) {}" });      // the Library's own list: a new browser opens on My setup
    await S("Page.navigate", { url: origin + "/v2/#/library" });
    await until("!!document.querySelector('.page.library .lb-row')", "the Library is up");
    await ev("document.documentElement.setAttribute('data-theme', " + JSON.stringify(theme) + ")");
    await sleep(300);
    return await fn(P);
  } finally { await cdp.send("Target.closeTarget", { targetId }); }
}

const SIZES = [[390, 800, true], [1280, 800, false], [1600, 900, false]];
for (const [w, h, mobile] of SIZES) for (const theme of ["dark", "light"]) {
  test("the editor at " + w + " (" + theme + "): editing, the stale banner and a read-only plugin item are whole and on screen", { skip: SKIP, timeout: 120000 }, async () => {
    await withPage(w, h, mobile, theme, async (P) => {
      const at = (m) => w + " " + theme + ": " + JSON.stringify(m);
      // editing a skill with several files
      await P.open("skill:release-notes");
      let m = await P.measure();
      assert.deepEqual(m.bad, [], at(m)); assert.equal(m.save, "off", "Save is off until something changed: " + at(m)); assert.equal(m.title, "release-notes"); assert.deepEqual(m.tags, ["Skill"]);
      assert.equal(m.picker, true, "a skill with several text files gets the file picker"); assert.equal(m.markup, 0, "a tag in the text made no element: " + at(m)); assert.equal(m.readOnly, false);
      assert.ok((await P.text()).includes("<script>alert(1)</script>"), "the text is there as typed");
      await P.type("\nOne more line, typed here.\n");
      m = await P.measure();
      assert.equal(m.save, "on", at(m)); assert.deepEqual(m.bad, [], at(m));
      assert.ok(m.taH >= 160, "the text box has room: " + at(m));
      if (w < 900) assert.ok(m.h >= m.vh - 34 && m.w >= m.vw - 34, "the screen's height on a phone: " + at(m)); else assert.ok(m.w >= 700 && m.w <= 860, "wide from 900 px: " + at(m));
      await P.shot("editing");
      await P.press("Close");
      await P.until("!!document.querySelector('.ndlg')", "closing with unsaved text asks");
      await P.shot("close-asks");
      await P.press("Close without saving", ".ndlg"); await P.closed();

      // a stale save: the banner, and the text is still there
      await P.open("agent:reviewer.md");
      await P.type("My own line.\n"); await P.press("Save");
      await P.until("!!document.querySelector('" + BOX + " .le-banner .banner')", "the stale banner is up");
      m = await P.measure();
      assert.deepEqual(m.bad, [], at(m)); assert.equal(m.save, "off", "no Save while the banner waits: " + at(m)); assert.ok((await P.text()).endsWith("My own line.\n"), "the text was kept");
      assert.equal(await P.ev("document.querySelector('" + BOX + " .le-banner .banner b').textContent"), "This changed since you opened it");
      await P.shot("stale");
      await P.press("Keep my text");
      await P.until("!document.querySelector('" + BOX + " .le-banner .banner')", "the banner is gone");
      m = await P.measure();
      assert.equal(m.save, "on", "the next Save is the overwrite: " + at(m)); assert.ok((await P.text()).endsWith("My own line.\n")); assert.match(m.msg, /Your text is kept/);
      await P.press("Save");
      await P.until("/^Saved\\./.test(document.querySelector('" + BOX + " .le-msg').textContent)", "saved");
      m = await P.measure();
      assert.equal(m.msg, "Saved. Chats pick it up at their next start."); assert.equal(m.save, "off"); assert.equal(m.undo, "on", "the history has a save to undo: " + at(m)); assert.deepEqual(m.bad, [], at(m));
      await P.shot("saved");
      await P.press("Close"); await P.closed();

      // a plugin's item: read only, no Save
      await P.open({ id: "skill:pdf-tools", where: "plugin", plugin: "writer-tools", description: "Reads PDF files.", text: "---\nname: pdf-tools\ndescription: Reads PDF files.\n---\n\nOpen the file, then read it page by page.\n" });
      m = await P.measure();
      assert.deepEqual(m.bad, [], at(m)); assert.equal(m.save, "none"); assert.equal(m.undo, "none"); assert.equal(m.readOnly, true); assert.deepEqual(m.tags, ["Skill", "From plugin"]); assert.match(m.why, /read only here/);
      await P.shot("readonly");
      await P.press("Close"); await P.closed();
    });
  });
}

test("Load the newer version, Undo last save, another file, Escape with unsaved text, and the Library's own Edit button", { skip: SKIP, timeout: 120000 }, async () => {
  await withPage(1280, 800, false, "dark", async (P) => {
    // Load the newer version replaces the text and says the typed text was not saved
    await P.open("agent:reviewer.md");
    const first = await P.text();
    await P.type("Mine.\n"); await P.press("Save");
    await P.until("!!document.querySelector('" + BOX + " .le-banner .banner')", "the stale banner is up");
    await P.press("Load the newer version");
    await P.until("!document.querySelector('" + BOX + " .le-banner .banner')", "the banner is gone");
    const newer = await P.text();
    assert.ok(newer.includes("A chat added this line") && !newer.includes("Mine."), "the newer version is shown");
    let m = await P.measure(); assert.equal(m.save, "off"); assert.match(m.msg, /newer version/);
    // a save on it, then Undo last save puts the newer version back
    await P.type("Second try.\n"); await P.press("Save");
    await P.until("/^Saved\\./.test(document.querySelector('" + BOX + " .le-msg').textContent)", "saved");
    await P.press("Undo last save");
    await P.until("/undone/.test(document.querySelector('" + BOX + " .le-msg').textContent)", "undone");
    assert.equal(await P.text(), newer, "exactly what was there before the save"); assert.notEqual(newer, first);
    m = await P.measure(); assert.equal(m.undo, "none", "nothing left to undo"); assert.equal(m.save, "off");
    await P.press("Close"); await P.closed();

    // a skill's other file through the picker; a file that is not text is counted, not offered
    await P.open("skill:release-notes");
    assert.match(await P.ev("document.querySelector('" + BOX + " .le-other').textContent"), /1 more file is not text/);
    await P.ev("document.querySelector('" + BOX + " .le-meta .pkb').click()"); await sleep(200);
    assert.deepEqual(await P.ev("[...document.querySelectorAll('.pkm [role=option]')].map((o) => o.getAttribute('data-value'))"), ["SKILL.md", "refs/example.md", "refs/style.md"]);
    await P.ev("document.querySelector('.pkm [data-value=\"refs/style.md\"]').click()");
    await P.until("document.querySelector('" + BOX + " textarea').value.startsWith('# Style')", "the other file is open");
    // Escape with unsaved text closes the sheet, asks, and Keep editing brings it back as it was
    await P.type("Kept across Escape.\n");
    await P.S("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); await P.S("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 });
    await P.until("!!document.querySelector('.ndlg')", "Escape with unsaved text asks");
    await P.press("Keep editing", ".ndlg");
    await P.until("!!document.querySelector('" + BOX + "') && !document.querySelector('.ndlg')", "the editor is back");
    assert.ok((await P.text()).endsWith("Kept across Escape.\n"), "with the text"); assert.equal((await P.measure()).save, "on");
    // Ctrl+S saves
    await P.S("Input.dispatchKeyEvent", { type: "keyDown", key: "s", code: "KeyS", windowsVirtualKeyCode: 83, modifiers: 2 }); await P.S("Input.dispatchKeyEvent", { type: "keyUp", key: "s", code: "KeyS", windowsVirtualKeyCode: 83, modifiers: 2 });
    await P.until("/^Saved\\./.test(document.querySelector('" + BOX + " .le-msg').textContent)", "Ctrl+S saved");
    await P.press("Close"); await P.closed();

    // a file that is not text opens read only; an item the store does not have says so
    await P.open("agent:big.bin.md", "/not text/.test(document.querySelector('" + BOX + " .le-why').textContent)");
    m = await P.measure(); assert.equal(m.save, "none"); assert.equal(m.taH, 0); assert.deepEqual(m.tags, ["Agent", "Read only"]);
    await P.press("Close"); await P.closed();
    await P.open("skill:not-there", "/no such item/.test(document.querySelector('" + BOX + " .le-why').textContent)");
    await P.press("Close"); await P.closed();
    assert.equal(await P.ev("(() => { document.dispatchEvent(new CustomEvent('byx:lib-edit', { detail: { item: 'mcp:files' } })); return !!document.querySelector('" + BOX + "'); })()"), false, "an MCP server is not edited here");

    // the Library: Edit only on a row the store holds
    const pick = async (name) => { await P.ev("location.hash = '#/library'"); await sleep(300); await P.ev("(() => { const t = [...document.querySelectorAll('.lb-tabs .tab')].find((b) => /^Skills/.test(b.textContent)); t.click(); })()"); await sleep(300);
      await P.ev("(() => { for (const g of document.querySelectorAll('.lb-ghead[aria-expanded=false]')) g.click(); })()"); await sleep(300);
      await P.ev("document.querySelector('.lb-row[aria-label=" + JSON.stringify(name) + "]').click()"); await sleep(500); };
    const acts = () => P.ev("[...document.querySelectorAll('.lb-detail .tk-dacts button')].map((b) => b.textContent.trim())");
    await pick("grilling");
    await P.until("[...document.querySelectorAll('.lb-detail .tk-dacts button')].some((b) => b.textContent.trim() === 'Edit')", "the store holds grilling: Edit is offered");
    await pick("tdd");
    assert.ok(!(await acts()).includes("Edit"), "the store does not hold tdd: no Edit");
    await pick("release-notes");
    await sleep(800);
    assert.ok(!(await acts()).includes("Edit"), "the store holds a release-notes, but this row is a project's own skill: no Edit");
    await pick("grilling");
    await P.press("Edit", ".lb-detail .tk-dacts");
    await P.until("!!document.querySelector('" + BOX + "') && document.querySelector('" + BOX + " textarea').value.includes('name: grilling')", "the Library's Edit opens the store's copy");
    m = await P.measure(); assert.equal(m.file, "skills/grilling/SKILL.md"); assert.equal(m.picker, false, "one file: no picker");
    // one editor at a time: a second Edit event while one is open opens nothing and leaves the open one as it is
    await P.ev("document.dispatchEvent(new CustomEvent('byx:lib-edit', { detail: { item: 'skill:release-notes' } }))"); await sleep(600);
    assert.equal(await P.ev("document.querySelectorAll('" + BOX + "').length"), 1, "no second sheet");
    assert.ok((await P.text()).includes("name: grilling"), "the open editor is untouched");
    await P.press("Close"); await P.closed();
    await P.open("skill:release-notes");
    assert.equal((await P.measure()).title, "release-notes", "after closing, the next Edit opens");
  });
});
