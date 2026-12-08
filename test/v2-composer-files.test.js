"use strict";
// Files in the composer (lib/fileAttach.js, ui/composer.js): a file pasted (a screenshot, or a file copied in Explorer), picked or dropped is attached; a picture the
// box can shrink goes inline as before, anything else is uploaded at once (POST /api/v2/term-files, with its progress on the chip), and Send carries the ids.
// Plain words for a file over the limit or refused by the server; a removable chip per file; the drop highlight; New chat on a Linked Server says files can't go.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");

const ROOT = path.join(__dirname, "..");
const imp = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const text = (el) => gate.visibleText(el);
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));

/** mini-dom plus what the composer needs here: closest, a recording XMLHttpRequest and fetch, a canvas for the picture shrink, matchMedia. */
function withDom(t, { coarse = false, pictures = true } = {}) {
  const restore = dom.install();
  const P = Object.getPrototypeOf(document.createElement("div")), added = [];
  const def = (k, v) => { if (!(k in P)) { P[k] = v; added.push(k); } };
  def("closest", function (sel) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n.matches(sel)) return n; return null; });
  def("replaceChildren", function (...k) { this.textContent = ""; this.append(...k); });
  def("setSelectionRange", function (a, b) { this.selectionStart = a; this.selectionEnd = b; });
  def("getContext", () => ({ drawImage() {} }));
  def("toDataURL", () => "data:image/jpeg;base64,QUJD");
  const xhrs = [], fetches = [];
  const prev = { XMLHttpRequest: globalThis.XMLHttpRequest, fetch: globalThis.fetch, createImageBitmap: globalThis.createImageBitmap, matchMedia: globalThis.matchMedia, Event: globalThis.Event };
  globalThis.XMLHttpRequest = class {
    constructor() { this.upload = {}; this.headers = {}; xhrs.push(this); }
    open(m, u) { this.method = m; this.url = u; } setRequestHeader(k, v) { this.headers[k.toLowerCase()] = v; } send(b) { this.body = b; }
    abort() { this.aborted = true; if (this.onabort) this.onabort(); }
    progress(loaded, total) { this.upload.onprogress({ loaded, total, lengthComputable: true }); }
    respond(status, json) { this.status = status; this.responseText = JSON.stringify(json); this.onload(); }
  };
  globalThis.fetch = async (url, init = {}) => { fetches.push({ url, init }); return { ok: true, status: 200, headers: { get: () => "application/json" }, json: async () => ({ ok: true, skills: [], prompts: [] }), text: async () => "{}" }; };
  globalThis.createImageBitmap = pictures ? async () => ({ width: 3200, height: 1600 }) : undefined;
  globalThis.matchMedia = (q) => ({ matches: coarse && /coarse/.test(q), addEventListener() {} });
  globalThis.Event = class { constructor(type, o = {}) { Object.assign(this, dom.makeEvent(type, o)); } };
  t.after(() => { for (const k of added) delete P[k]; Object.assign(globalThis, prev); restore(); });
  return { xhrs, fetches };
}

async function composer(t, { uploadTo = () => "t3", noFilesWhy = null, attachTo = null, coarse = false, pictures = true } = {}) {
  const env = withDom(t, { coarse, pictures });
  const S = await imp("lib/socket.js"); S.setCsrf("c-token");
  const { setMentionSource } = await imp("ui/mention.js"); setMentionSource({ ws: null, getState: () => ({ projects: [], servers: [], v2terms: [] }) });
  const { createComposer } = await imp("ui/composer.js");
  const sent = [], flashes = [];
  const c = createComposer({ placeholder: "Message Claude", onSend: (x) => sent.push(x), onFlash: (k, m) => flashes.push([k, m]), uploadTo, noFilesWhy, attachTo });
  const outer = document.createElement("section"); outer.append(c.el); document.body.append(outer); c.dropOn(outer);
  const ta = c.el.querySelector(".ta"); ta.value = "";
  const chips = () => c.el.querySelectorAll(".fchip");
  return { c, ta, outer, sent, flashes, chips, ...env };
}
const file = (name, body, type = "") => new File([body], name, { type });
const paste = (ta, data) => { const e = dom.makeEvent("paste", { clipboardData: data }); ta.dispatchEvent(e); return e; };
const dt = (files, extra = {}) => ({ types: files.length ? ["Files"] : [], files, items: [], getData: () => "", ...extra });

test("fileAttach: sizes in plain words, the limit message, pictures told apart, files of a paste or drop from .files or the items", async () => {
  const A = await imp("lib/fileAttach.js");
  assert.equal(A.sizeWords(12), "12 bytes"); assert.equal(A.sizeWords(2048), "2 KB"); assert.equal(A.sizeWords(31.24 * 1024 * 1024), "31.2 MB");
  assert.equal(A.fileProblem({ name: "big.zip", size: 30 * 1024 * 1024 }), "big.zip is 30 MB. Files can be up to 25 MB.");
  assert.equal(A.fileProblem({ name: "e.txt", size: 0 }), "e.txt is empty."); assert.equal(A.fileProblem({ name: "ok.txt", size: 3 }), "");
  assert.equal(A.LIMIT_WORDS, "Any file up to 25 MB");
  assert.ok(A.isPicture({ type: "image/png" }) && A.isPicture({ type: "image/jpeg" }) && !A.isPicture({ type: "image/heic" }) && !A.isPicture({ type: "image/svg+xml" }) && !A.isPicture({ type: "application/pdf" }));
  const f = { name: "a" };
  assert.ok(A.filesOf({ files: [f] })[0] === f, "from .files");
  assert.ok(A.filesOf({ files: [], items: [{ kind: "string" }, { kind: "file", getAsFile: () => f }] })[0] === f, "from the items (an Explorer copy in some browsers)");
  assert.equal(A.filesOf(null).length, 0); assert.equal(A.dragHasFiles({ types: ["Files"] }), true); assert.equal(A.dragHasFiles({ types: ["text/plain"] }), false);
});

test("paste a file copied in Explorer: uploaded at once with its progress on a chip, then Send carries its id; a paste of text stays text", async (t) => {
  const r = await composer(t);
  const e = paste(r.ta, { files: [file("build log.txt", "line one")], items: [] });
  assert.equal(e.defaultPrevented, true, "the file is not pasted as text");
  await tick();
  assert.equal(r.chips().length, 1); assert.match(text(r.chips()[0]), /build log\.txt/); assert.match(text(r.chips()[0]), /Uploading 0%/);
  const x = r.xhrs[0]; assert.equal(x.method, "POST"); assert.equal(x.url, "/api/v2/term-files?chat=t3&name=build%20log.txt");
  assert.deepEqual([x.headers["content-type"], x.headers["x-byx"], x.headers["x-csrf-token"]], ["application/octet-stream", "1", "c-token"]); assert.equal(x.withCredentials, true, "the page's cookie, as every request on a Server");
  x.progress(4, 8); assert.match(text(r.chips()[0]), /Uploading 50%/); x.progress(8, 8); assert.match(text(r.chips()[0]), /Saving…/, "all sent, waiting for the server"); x.progress(4, 8); assert.ok(r.chips()[0].classList.contains("is-up"));
  assert.equal(r.c.el.querySelector(".chint").textContent, "Uploading…");
  r.ta.value = "why did it fail?"; dom.key(r.ta, "Enter");
  assert.equal(r.sent.length, 0, "not sent while a file is still uploading"); assert.match(r.flashes.at(-1)[1], /Wait for the upload/);
  x.respond(200, { ok: true, file: { id: "t3/1700000000000-a1b2c3-build_log.txt", name: "build_log.txt", size: 8 } }); await tick();
  assert.match(text(r.chips()[0]), /8 bytes/); assert.ok(!r.chips()[0].classList.contains("is-up"));
  assert.equal(r.c.el.querySelector(".chint").textContent, "", "no hint once the upload is done (Enter sends is not said)");
  assert.match(text(r.c.el.querySelector(".fchips")), /Any file up to 25 MB/, "the limit is shown with the chips");
  dom.key(r.ta, "Enter");
  assert.equal(r.sent.length, 1); assert.deepEqual(r.sent[0].files, ["t3/1700000000000-a1b2c3-build_log.txt"]); assert.equal(r.sent[0].text, "why did it fail?");
  r.c.clear(); assert.equal(r.chips().length, 0);
  const plain = paste(r.ta, { files: [], items: [{ kind: "string" }], getData: () => "hello" });
  assert.equal(plain.defaultPrevented, false, "text is pasted as text"); assert.equal(r.xhrs.length, 1);
});

test("a file from the clipboard items (no .files), and a file alone is a message", async (t) => {
  const r = await composer(t);
  paste(r.ta, { files: [], items: [{ kind: "file", getAsFile: () => file("spec.pdf", "%PDF", "application/pdf") }] }); await tick();
  assert.equal(r.chips().length, 1); r.xhrs[0].respond(200, { ok: true, file: { id: "t3/1700000000000-0a0b0c-spec.pdf", name: "spec.pdf", size: 4 } }); await tick();
  assert.equal(r.c.hasContent(), true); dom.key(r.ta, "Enter"); assert.deepEqual(r.sent[0].files, ["t3/1700000000000-0a0b0c-spec.pdf"]); assert.equal(r.sent[0].text, "");
});

test("a pasted screenshot still goes inline as a picture (shrunk, no upload); one the box can't read goes as a file", async (t) => {
  const r = await composer(t);
  paste(r.ta, { files: [file("shot.png", "png", "image/png")], items: [] }); await tick(5);
  assert.equal(r.c.el.querySelectorAll(".pv").length, 1, "a picture thumbnail"); assert.equal(r.xhrs.length, 0, "no upload"); assert.equal(r.chips().length, 0);
  r.ta.value = "see"; dom.key(r.ta, "Enter"); assert.deepEqual(r.sent[0].images, [{ data: "QUJD", mimeType: "image/jpeg" }]); assert.deepEqual(r.sent[0].files, []);
  const r2 = await composer(t, { pictures: false });
  paste(r2.ta, { files: [file("odd.png", "not really", "image/png")], items: [] }); await tick(5);
  assert.equal(r2.c.el.querySelectorAll(".pv").length, 0); assert.equal(r2.chips().length, 1, "uploaded as a file instead"); assert.equal(r2.xhrs.length, 1);
});

test("too big: an error chip in plain words, Send refused until it is removed; a refusal from the server shows its words; ✕ stops an upload or deletes the copy", async (t) => {
  const r = await composer(t);
  const big = { name: "video.mov", size: 30 * 1024 * 1024, type: "video/quicktime" };
  await r.c.addFiles([big]);
  assert.equal(r.xhrs.length, 0, "never uploaded"); assert.ok(r.chips()[0].classList.contains("is-err"));
  assert.match(text(r.chips()[0]), /video\.mov\s*30 MB\. Files can be up to 25 MB\./); assert.equal(r.chips()[0].title, "video.mov: 30 MB. Files can be up to 25 MB."); assert.deepEqual(r.flashes.at(-1), ["err", "video.mov is 30 MB. Files can be up to 25 MB."]);
  r.ta.value = "x"; dom.key(r.ta, "Enter"); assert.equal(r.sent.length, 0); assert.match(r.flashes.at(-1)[1], /was not attached/);
  r.chips()[0].querySelector(".fchip-x").click(); assert.equal(r.chips().length, 0);
  dom.key(r.ta, "Enter"); assert.equal(r.sent.length, 1, "sends once the red chip is gone");
  await r.c.addFiles([file("a.bin", "abc")]); await tick();
  r.xhrs[0].respond(413, { ok: false, error: "That file is 26 MB. The limit is 25 MB a file." }); await tick();
  assert.match(text(r.chips()[0]), /The limit is 25 MB a file/); r.chips()[0].querySelector(".fchip-x").click();
  await r.c.addFiles([file("b.txt", "b")]); await tick();
  r.chips()[0].querySelector(".fchip-x").click(); assert.equal(r.xhrs[1].aborted, true, "✕ during the upload stops it"); assert.equal(r.chips().length, 0);
  await r.c.addFiles([file("c.txt", "c")]); await tick(); r.xhrs[2].respond(200, { ok: true, file: { id: "t3/1700000000000-ffffff-c.txt", name: "c.txt", size: 1 } }); await tick();
  r.chips()[0].querySelector(".fchip-x").click(); await tick();
  const rm = r.fetches.find((f) => /term-files\/remove/.test(String(f.url))); assert.ok(rm, "the uploaded copy is deleted"); assert.deepEqual(JSON.parse(rm.init.body), { id: "t3/1700000000000-ffffff-c.txt" });
  const s = r.xhrs.length; await r.c.addFiles([file("d.txt", "d")]); await tick(); r.c.dropFiles(); assert.equal(r.xhrs[s].aborted, true, "another chat opened: unsent uploads go"); assert.equal(r.chips().length, 0);
});

test("drop: files dragged over the box or the chat light the box up; a drop attaches them once; a row of the Files tab still becomes @path", async (t) => {
  const r = await composer(t);
  const over = dom.makeEvent("dragover", { dataTransfer: dt([file("x.txt", "x")]) }); r.outer.dispatchEvent(over);
  assert.equal(over.defaultPrevented, true); assert.ok(r.c.el.classList.contains("is-drop"), "the box lights up"); assert.match(r.c.el.querySelector(".cdrop").textContent, /Drop to attach/);
  await tick(300); assert.ok(!r.c.el.classList.contains("is-drop"), "and goes out after the drag left");
  const textDrag = dom.makeEvent("dragover", { dataTransfer: { types: ["text/plain"], files: [] } }); r.outer.dispatchEvent(textDrag); assert.equal(textDrag.defaultPrevented, false, "text is not a file drop");
  r.ta.dispatchEvent(dom.makeEvent("drop", { dataTransfer: dt([file("one.txt", "1")]) })); await tick();
  assert.equal(r.chips().length, 1, "dropped on the box: attached once, not again by the chat around it"); assert.equal(r.xhrs.length, 1);
  r.outer.dispatchEvent(dom.makeEvent("drop", { dataTransfer: dt([file("two.txt", "2"), file("three.txt", "3")]) })); await tick();
  assert.equal(r.chips().length, 3, "dropped on the chat");
  const { FILE_MIME } = await imp("lib/filesView.js");
  r.ta.value = ""; r.ta.dispatchEvent(dom.makeEvent("drop", { dataTransfer: { types: [FILE_MIME], files: [], getData: (k) => (k === FILE_MIME ? "src/app.js" : "") } }));
  assert.match(r.ta.value, /@src\/app\.js/); assert.equal(r.chips().length, 3);
});

test("+ Attach: picks any file (no accept filter) at once, and offers the camera on a touch screen", async (t) => {
  const r = await composer(t);
  const input = r.c.el.querySelector('input[name="files"]'); let picked = 0; input.click = () => { picked++; };
  r.c.el.querySelector(".c-att").click(); assert.equal(picked, 1, "straight to the picker"); assert.equal(input.accept, "", "any type");
  assert.equal(input.getAttribute("multiple"), "");
  const cam = r.c.el.querySelector('input[name="photo"]'); assert.equal(cam.getAttribute("accept"), "image/*"); assert.equal(cam.getAttribute("capture"), "environment");
  const p = await composer(t, { coarse: true }); p.c.el.querySelector(".c-att").click();
  const rows = document.body.querySelectorAll('.menu [role="menuitem"]').map((b) => text(b));
  assert.ok(rows.some((x) => /Photo or file…/.test(x) && /Any file up to 25 MB/.test(x)), rows.join(" | ")); assert.ok(rows.some((x) => /Take a photo/.test(x)));
  const pc = p.c.el.querySelector('input[name="photo"]'); let shot = 0; pc.click = () => { shot++; };
  document.body.querySelectorAll('.menu [role="menuitem"]').find((b) => /Take a photo/.test(text(b))).click(); assert.equal(shot, 1);
});

test("New chat on a Linked Server: files can't go and the box says so in plain words (the Attach menu and a drop); pictures only in the picker", async (t) => {
  const why = "Files can't be sent to a chat on a Linked Server yet. Pictures can: paste or attach them.";
  const r = await composer(t, { uploadTo: () => null, noFilesWhy: () => why });
  await r.c.addFiles([file("notes.txt", "n")]);
  assert.equal(r.xhrs.length, 0); assert.equal(r.chips().length, 0); assert.deepEqual(r.flashes.at(-1), ["err", why]);
  r.c.el.querySelector(".c-att").click();
  const m = document.body.querySelector(".menu"); assert.ok(m, "a menu, so the reason can be read"); assert.match(text(m), /Picture…/); assert.match(text(m), /Linked Server yet/);
  assert.equal(r.c.el.querySelector('input[name="files"]').accept, "image/png,image/jpeg,image/webp,image/gif");
});

test("newChatMessage carries New chat's file ids; checkSlash refuses a /command with files", async () => {
  const N = await imp("lib/newChatModels.js");
  assert.deepEqual(N.newChatMessage({ text: "go", files: ["new/1700000000000-a1b2c3-brief.md"], account: "work", kind: "claude", model: "opus" }).files, ["new/1700000000000-a1b2c3-brief.md"]);
  assert.equal("files" in N.newChatMessage({ text: "go", account: "work", kind: "claude", model: "opus" }), false);
  const { checkSlash } = await imp("lib/slashData.js");
  assert.match(checkSlash("claude", "/compact", { files: 1 }).why, /cannot carry files/); assert.equal(checkSlash("claude", "hello", { files: 2 }).ok, true);
  const Q = await imp("lib/termQueue.js"), q = Q.createFollowQueue();
  assert.deepEqual(q.add("t1", { files: ["t1/1700000000000-a1b2c3-a.txt"] }).item.files, ["t1/1700000000000-a1b2c3-a.txt"], "a queued follow-up keeps its files");
});

test("transcript view: a message's attached files show as chips with their names", async (t) => {
  withDom(t);
  const { buildTimeline } = await imp("lib/termData.js");
  const tl = buildTimeline([{ type: "message", role: "user", id: "u1", at: 1, blocks: [{ type: "file", name: "report.pdf" }, { type: "text", text: "summarise" }] }]);
  assert.deepEqual(tl[0].fileNames, ["report.pdf"]); assert.equal(tl[0].text, "summarise");
  const alone = buildTimeline([{ type: "message", role: "user", id: "u2", at: 1, blocks: [{ type: "file", name: "a.log" }] }]); assert.equal(alone.length, 1, "a file alone is still a message");
});

test("transport upload: in Byx Desktop it goes to the engine's address with the launch header and no cookie; a failed connection resolves status 0", async (t) => {
  const env = withDom(t);
  const T = await imp("lib/transport.js");
  T.configure({ baseUrl: "http://127.0.0.1:43117", headers: { "X-Byx-Launch": "k".repeat(40) } }); t.after(() => T.configure(null));
  const seen = []; const u = T.upload("/api/v2/term-files?chat=new&name=a.txt", new Blob(["abc"]), { headers: { "x-byx": "1" }, onProgress: (s, n) => seen.push([s, n]) });
  const x = env.xhrs[0]; assert.equal(x.url, "http://127.0.0.1:43117/api/v2/term-files?chat=new&name=a.txt"); assert.equal(x.withCredentials, false);
  assert.equal(x.headers["x-byx-launch"], "k".repeat(40)); assert.equal(x.headers["x-byx"], "1");
  x.progress(1, 3); assert.deepEqual(seen, [[1, 3]]);
  x.respond(200, { ok: true }); assert.deepEqual(await u.done, { status: 200, json: { ok: true } });
  const v = T.upload("/api/x", new Blob(["a"])); env.xhrs[1].onerror(); assert.deepEqual(await v.done, { status: 0, json: null });
  assert.deepEqual(await T.upload("//evil.example/x", new Blob(["a"])).done, { status: 0, json: null }, "a path that is not on the engine is never sent");
});
