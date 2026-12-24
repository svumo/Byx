// The Library's editor: one file of a skill, the instructions, a command or an agent in the store, as plain text in a sheet (wide from 900 px, the screen's
// height on a phone). Opened by the Library's Edit button or by a "byx:lib-edit" event ({ detail: { item } }: an item id, or an object with it), so the setup
// map never imports this file.
// The text is only ever the value of one text box: nothing typed or loaded is parsed as markup, and Markdown is shown as typed.
// The server keeps the rules (v2/setup-adopt.js): GET /api/v2/setup/item reads a file with its hash; POST /api/v2/setup/adopt { op: "save", item, file, text,
// base } is refused with 409 and the newer hash when the file changed since it was opened; { op: "undo", id } puts back what a save replaced.
// A refused save never drops the text: a banner offers "Load the newer version" or "Keep my text" (the next Save then overwrites on purpose).
// A plugin's or a project's item opens read only. Closing with unsaved text asks first. Pure parts: lib/editorView.js.
import { h, clear, put } from "../lib/dom.js";
import { sheet, button, tag, banner, picker, confirmDialog } from "../components.js";
import { request } from "../lib/transport.js";
import { postJson } from "../lib/socket.js";
import { itemOf, storePath, fileOptions, canEdit, loadedState, staleState, afterStale, canSave, unsaved, lastSave, failText, savedText } from "../lib/editorView.js";

const A = "/api/v2/setup/adopt";
/** GET that keeps the answer's body whatever the status (a 404 carries the sentence to show); null when nothing readable came. */
async function ask(path) {
  try { const r = await request(path, { cache: "no-store" }); return await r.json(); } catch { return null; }
}

// What the store holds, for the Library's Edit button and for "Undo last save": item ids and the store's history. Asked again at most every 20 s unless forced.
const store = { ids: new Set(), items: new Map(), history: [], at: 0, wait: null };
/** Does the store hold this item ("skill:release-notes")? Answers from the last loadStore(). */
export const storeHas = (id) => store.ids.has(id);
/** The store's row for this item ({ id, name, variants, links, using }), or null. Answers from the last loadStore(). */
export const storeItem = (id) => store.items.get(id) || null;
/** Read the store's list again. Resolves true when the set of items changed (the caller then redraws). */
export function loadStore(force) {
  if (store.wait) return store.wait;
  if (!force && store.at && Date.now() - store.at < 20000) return Promise.resolve(false);
  store.wait = ask(A).then((r) => {
    const ok = !!r && r.ok === true;
    const items = new Map((ok && Array.isArray(r.items) ? r.items : []).filter((i) => i && typeof i.id === "string").map((i) => [i.id, i]));
    const ids = new Set(items.keys()), mark = (m) => JSON.stringify([...m.values()].map((i) => [i.id, i.variants, i.using]));
    const changed = mark(items) !== mark(store.items);
    store.ids = ids; store.items = items; store.history = ok && Array.isArray(r.history) ? r.history : []; store.at = Date.now(); store.wait = null;
    return changed;
  });
  return store.wait;
}

// One editor at a time: a second Edit press or byx:lib-edit event while one is open brings that one forward and opens nothing (two editors on one file would
// each refuse the other's save as stale).
let open = null;

/** Open the editor on a store item. item: an id or { id, title, where, plugin, project, description, text }. onSaved({ item, file }) runs after a save or an undo.
 *  Returns { close } (the open editor's, when one is open already) or null when item names nothing the editor knows. */
export function openLibraryEditor({ item, onSaved } = {}) {
  const it = itemOf(item);
  if (!it) return null;
  if (open) { open.focus(); return open.handle; }
  const st = { file: it.kind === "skill" ? "SKILL.md" : "", files: [], s: null, edit: { ok: false, tag: "", why: "" }, busy: true, loaded: false };
  let m = null, leaving = false, gone = false, filePick = null, self = null;
  const end = () => { gone = true; if (open === self) open = null; };

  const meta = h("div", { class: "le-meta" });
  const bannerSlot = h("div", { class: "le-banner" });
  const area = h("textarea", { class: "field mono le-text", name: "text", "aria-label": "Text of " + it.title, spellcheck: "false", autocomplete: "off", autocorrect: "off", autocapitalize: "off", wrap: "soft" });
  const why = h("p", { class: "lnote le-why" });
  const msg = h("p", { class: "lib-msg le-msg", role: "status" });
  const body = h("div", { class: "le-body" }, meta, bannerSlot, area, why, msg);
  const saveBtn = button("Save", { variant: "primary", onClick: () => save() });
  const undoBtn = button("Undo last save", { onClick: () => undo() });
  const closeBtn = button("Close", { variant: "ghost", onClick: () => tryClose() });
  const foot = [undoBtn, closeBtn, saveBtn];

  const say = (t, ok) => { msg.textContent = t || ""; msg.classList.toggle("ok", !!ok); };
  const opts = () => ({ editable: st.edit.ok, busy: st.busy });
  const itemUrl = (file) => "/api/v2/setup/item?item=" + encodeURIComponent(it.id) + (file ? "&file=" + encodeURIComponent(file) : "");

  function drawMeta() {
    clear(meta); filePick = null;
    put(meta, tag(it.label), st.edit.tag ? tag(st.edit.tag, { title: it.source || null }) : null);
    if (it.where !== "store") { if (it.source) put(meta, h("span", { class: "mono le-file" }, it.source)); return; }
    const { options, other } = fileOptions(st.files, st.file);
    if (it.kind === "skill" && options.length > 1) {
      filePick = picker({ options, value: st.file, label: "File", cls: "le-pick mono", onChange: (v) => switchFile(String(v)) });
      put(meta, h("span", { class: "mono le-file" }, "skills/" + it.name + "/"), filePick);
    } else put(meta, h("span", { class: "mono le-file" }, storePath(it, st.file)));
    if (other) put(meta, h("span", { class: "le-other" }, other === 1 ? "1 more file is not text" : other + " more files are not text"));
  }
  function draw() {
    const o = opts();
    clear(bannerSlot);
    if (st.s && st.s.stale) put(bannerSlot, banner("warn", "This changed since you opened it", "A chat or another device saved a newer version.", [
      button("Load the newer version", { onClick: () => settle("load"), disabled: st.busy }), button("Keep my text", { onClick: () => settle("keep"), disabled: st.busy })]));
    const showText = st.edit.ok || (it.where !== "store" && !!it.text);
    area.hidden = !showText; area.readOnly = !st.edit.ok || st.busy;
    why.textContent = !st.loaded ? "Loading\u2026" : st.edit.ok ? "" : (it.where !== "store" && it.description && !it.text ? it.description + " " : "") + st.edit.why;
    why.hidden = !why.textContent;
    saveBtn.hidden = !st.edit.ok; saveBtn.disabled = !canSave(st.s, o);
    const last = st.edit.ok ? lastSave(store.history, it.id) : null;
    undoBtn.hidden = !last; undoBtn.disabled = st.busy || !last || !last.undoable;
    undoBtn.title = !last ? "" : last.undoable ? "Puts back what the last save replaced: " + last.what : last.why || "This save cannot be undone any more.";
  }

  async function load(file, keepNote) {
    st.busy = true; if (!keepNote) say(""); draw();
    if (it.where !== "store") {      // a plugin's or a project's item: nothing is asked of the store, and nothing can be saved
      st.edit = canEdit(it, null); st.loaded = true; st.busy = false; area.value = it.text;
      drawMeta(); draw();
      return;
    }
    const [res] = await Promise.all([ask(itemUrl(file)), loadStore(true)]);
    if (gone) return;
    st.loaded = true; st.busy = false; st.edit = canEdit(it, res);
    if (res && res.ok && Array.isArray(res.files)) st.files = res.files;
    if (res && res.ok && typeof res.file === "string") st.file = res.file; else if (file) st.file = file;
    st.s = st.edit.ok ? loadedState(res) : null;
    area.value = st.s ? st.s.text : "";
    drawMeta(); draw();
  }
  const leave = (title, text, confirm) => confirmDialog({ title, text, confirm, cancel: "Keep editing", warn: true });
  async function switchFile(file) {
    if (file === st.file) return;
    if (unsaved(st.s, opts()) && !(await leave("Open another file?", "The text you changed in " + st.file + " is not saved.", "Open without saving"))) { if (filePick) filePick.setValue(st.file); return; }
    load(file);
  }

  async function save() {
    if (!canSave(st.s, opts())) return;
    const s = st.s;
    st.busy = true; say(""); draw();
    const r = await postJson(A, { op: "save", item: it.id, file: st.file, text: s.text, base: s.base });
    if (gone) return;
    st.busy = false;
    if (r && r.ok) {
      st.s = loadedState({ text: s.text, hash: r.hash });
      say(savedText(r), true);
      await loadStore(true);
      if (gone) return;
      draw();
      if (onSaved) onSaved({ item: it.id, file: st.file });
      return;
    }
    if (r && r.code === "stale") { st.s = staleState(s, r.current); draw(); return; }
    say(failText(r)); draw();
  }
  // The stale banner's two buttons. Both read the newer version first: one shows it, the other only takes its hash as the base of the next save.
  async function settle(choice) {
    if (!st.s || !st.s.stale || st.busy) return;
    st.busy = true; say(""); draw();
    const fresh = await ask(itemUrl(st.file));
    if (gone) return;
    st.busy = false;
    const got = fresh && fresh.ok && fresh.editable !== false && typeof fresh.text === "string" ? { text: fresh.text, hash: String(fresh.hash || "") } : null;
    const next = afterStale(st.s, choice, got);
    if (next === st.s || next.stale) { say("Could not read the newer version. Try again."); draw(); return; }
    st.s = next;
    if (choice === "load") { area.value = next.text; say("This is the newer version. Your text was not saved.", true); }
    else say("Your text is kept. Save now writes it over the newer version.", true);
    draw(); area.focus();
  }
  async function undo() {
    const last = lastSave(store.history, it.id);
    if (!last || !last.undoable || st.busy) return;
    if (unsaved(st.s, opts()) && !(await leave("Undo the last save?", "The text you changed since is not saved and will be dropped.", "Undo the last save"))) return;
    st.busy = true; say(""); draw();
    const r = await postJson(A, { op: "undo", id: last.op });
    if (gone) return;
    if (!r || !r.ok) { st.busy = false; say(failText(r)); await loadStore(true); if (!gone) draw(); return; }
    say("The last save is undone. The text is back as it was before it.", true);
    await load(st.file, true);
    if (onSaved && !gone) onSaved({ item: it.id, file: st.file });
  }

  const ASK = ["Close without saving?", "The text you changed is not saved.", "Close without saving"];
  async function tryClose() {
    if (unsaved(st.s, opts()) && !(await leave(...ASK))) return;
    leaving = true; if (m) m.close();
  }
  // Escape, the X and a press beside the sheet close it at once (components.js sheet). With unsaved text that is asked about, and "Keep editing" opens it again as it was.
  async function closed() {
    if (leaving || !unsaved(st.s, opts())) { end(); return; }
    if (await leave(...ASK)) { end(); return; }
    mount();
  }
  function mount() {
    m = sheet({ title: it.title, body, foot, cls: "modal--libedit", label: "Edit " + it.title, onClose: closed, focus: () => (area.hidden ? closeBtn : area) });
  }

  area.addEventListener("input", () => { if (!st.s || area.readOnly) return; st.s = { ...st.s, text: area.value }; if (msg.textContent) say(""); draw(); });
  area.addEventListener("keydown", (e) => { if ((e.ctrlKey || e.metaKey) && !e.altKey && String(e.key).toLowerCase() === "s") { e.preventDefault(); save(); } });
  self = open = { handle: { close: () => { leaving = true; if (m) m.close(); } }, focus: () => { try { (area.hidden ? closeBtn : area).focus(); } catch { /* not on the page right now */ } } };
  drawMeta(); draw(); mount();
  load("");
  return self.handle;
}
