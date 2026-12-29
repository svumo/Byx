// Composer [.comp, spec 5.6 item 12]: one bordered box with the images strip (up to 4 pasted / attached pictures, shrunk to JPEG), the file chips (any other
// file, uploaded at once with its progress, lib/fileAttach.js), the growing text box and one row: "+ Attach", "@", "/", the context chips (Agent | Plan,
// model, permissions or account: drawn by the screen into chipsEl), the hint, the mic (voice input: the words go in at the cursor, ui/voiceButton.js) and Send.
// Files come in four ways: "+ Attach" > "Photo or file…" (and "Take a photo" on a touch screen), a paste (a screenshot, or a file copied in Explorer / Finder),
// a drop on the box or on the chat around it (dropOn; the box lights up while files are dragged over), and a picture pasted on the page (app.js).
// Enter sends, Shift+Enter adds a line, Alt+Enter queues a follow-up while the agent is running (the server delivers it at the next pause); the hint (only while running) says
// which applies now. The @ and / menus open above the box (mention.js, slash.js). On a phone and in a split window the mini form [.comp.mini] keeps
// "+", the text, the chips, the mic and Send (composer.css).
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { menu } from "../components.js";
import { attachMention } from "./mention.js";
import { attachSlash } from "./slash.js";
import { lightboxClick } from "./lightbox.js";
import { FILE_MIME, atPath } from "../lib/filesView.js";
import { MAX_IMAGES, shrink } from "../lib/imageShrink.js";
import { afterSent } from "../lib/sentText.js";
import { createVoiceButton } from "./voiceButton.js";
import { spaced } from "../lib/voice.js";
import { MAX_FILES, LIMIT_WORDS, sizeWords, isPicture, fileProblem, filesOf, dragHasFiles, uploadFile, removeUpload } from "../lib/fileAttach.js";

/** composer element -> its addFiles(list): a picture or file pasted on the page (outside any field) is handed to the chat on screen (app.js). */
export const composerFiles = new WeakMap();

/** The hint beside Send (concept). Build choice: "Enter sends" is what everyone expects, so it is not said; Alt+Enter queuing a follow-up is not obvious, so that one shows while the agent runs. */
export const hintText = (running) => (running ? "Alt+Enter queues" : "");

let attachOpener = null;          // (session, tab, project) => opens the Attach sheet (ui/attachPicker.js); set once by app.js
export const setAttachOpener = (fn) => { attachOpener = fn; };

const MAX_NOTE = 2000;      // what the server keeps of a note sent with a denial
const NO_FILES = "Files and pictures can't go with a denial. Answer the question first.";
const NO_COMMANDS = "Commands can't go with a denial. Answer the question first.";

/** A touch screen (a phone, a tablet): the Attach menu also offers the camera. */
const touch = () => !!(globalThis.matchMedia && globalThis.matchMedia("(pointer: coarse)").matches);

/**
 * opts: { placeholder, hero, onSend({text, images, files, followUp}), onFlash(kind, text) (kind "clear": take that text away if it still shows), slashTool () => tool, attachTo () => { session?, project? } | null,
 *   uploadTo () => "t<N>" | "new" | null, noFilesWhy () => string }
 * attachTo: what the Attach sheet attaches to (the chat, or on New chat the picked project); without it "+ Attach" offers pictures and files only.
 * uploadTo: where a file goes (the chat's id, "new" on New chat); null = files can't go here (a Linked Server), and noFilesWhy() says why in plain words.
 * onSend's files: the ids of the uploaded files (lib/fileAttach.js), in the order they were added.
 * setReply(r): while a permission card with a Deny answer is open, this box is the note that goes with the denial. r: { key, who, busy, onSend(text) }, or null
 * for the normal composer. Only text can go with a denial, so attaching and commands are off. A draft that was there when the card came is not sent by Enter,
 * also with more written behind it: only the button sends it, or the person writes something else.
 * Returns { el, chipsEl, focus, setRunning, setBusy, getText, setText, pictures, setPictures, clear, dropFiles, dropOn, hasContent, insertText, stopVoice, menus }.
 */
export function createComposer({ placeholder, hero, onSend, onFlash, slashTool = null, attachTo = null, atButton = false, uploadTo = null, noFilesWhy = null, net = undefined }) {      // net: where files upload (lib/net.js; a chat on a Linked Server uploads there)
  /** @type {{ key: number, name: string, size: number, state: "up" | "ok" | "err", pct: number, id: string, error: string, abort: () => void, el?: any, bar?: any, meta?: any }[]} */
  let files = [];
  let images = [], running = false, seq = 0;
  let reply = null, said = "", heldDraft = null, basePlaceholder = placeholder;      // heldDraft: the text that was in the box when the card came; Enter does not send it, nor what is added to it
  const canFiles = () => !!(uploadTo && uploadTo());
  const whyNot = () => (noFilesWhy && noFilesWhy()) || "Files can't be attached here. Pictures can.";
  const flash = (k, t) => { if (onFlash) onFlash(k, t); };
  const ta = h("textarea", { class: "ta", name: "message", rows: hero ? 4 : 1, placeholder, "aria-label": "Message" });
  const previews = h("div", { class: "previews imgs", "aria-label": "Pictures to send" });
  const fileRow = h("div", { class: "fchips", role: "list", "aria-label": "Files to send" });
  const chipsEl = h("div", { class: "chips" });
  const file = h("input", { type: "file", name: "files", multiple: true, hidden: true, tabindex: "-1", "aria-hidden": "true" });
  const cam = h("input", { type: "file", name: "photo", accept: "image/*", capture: "environment", hidden: true, tabindex: "-1", "aria-hidden": "true" });
  const attachTitle = attachTo ? "Attach skills, memory, projects, photos or files" : "Attach photos or files (or paste or drop them)";
  const attach = h("button", { class: "btn ghost c-att", type: "button", "aria-label": "Attach", "aria-haspopup": "menu",
    title: attachTitle, onClick: (e) => openAttach(e.currentTarget) },
    h("span", { "aria-hidden": "true" }, "+"), h("span", { class: "c-attl" }, " Attach"));
  const atBtn = slashTool || atButton ? h("button", { class: "btn ghost c-at", type: "button", "aria-label": "Mention a project, skill, host or agent", title: "Mention (@)", onClick: () => mention.open() }, "@") : null;      // the @ and / buttons are a chat's (concept); New chat asks for @ too (atButton, concept #new); typing @ opens the menu everywhere
  const slBtn = slashTool ? h("button", { class: "btn ghost c-sl", type: "button", "aria-label": "Commands", title: "Commands (/)", onClick: () => slash && slash.open() }, "/") : null;
  const hint = h("span", { class: "chint" }, hintText(false));
  const send = h("button", { class: "send sendbtn", type: "button", "aria-label": "Send", title: "Send" }, icon("send", 16));
  const voice = createVoiceButton({ insert: (t) => insertText(spaced(ta.value.slice(0, ta.selectionStart == null ? ta.value.length : ta.selectionStart), t)), flash: (k, t) => flash(k, t), net, field: () => ta });      // net: a chat on a Linked Server is transcribed there
  const dropNote = h("div", { class: "cdrop", "aria-hidden": "true" }, icon("clip", 16), h("span", null, "Drop to attach"), h("small", null, LIMIT_WORDS));
  const el = h("div", { class: "composer comp" + (hero ? " composer--hero" : "") }, previews, fileRow, ta, h("div", { class: "cbar" }, attach, atBtn, slBtn, chipsEl, hint, voice.el, send), file, cam, dropNote);

  // "+ Attach": the Attach sheet (where there is one), photos and files (any type, up to 25 MB; or pictures only where files can't go, and the menu says why),
  // and the camera on a touch screen. With nothing but "Photo or file…" to offer, the picker opens at once.
  function openAttach(anchor) {
    const sheet = !!(attachTo && attachOpener && attachTo()), fileOk = canFiles(), camera = touch();
    file.accept = fileOk ? "" : "image/png,image/jpeg,image/webp,image/gif";
    if (!sheet && !camera && fileOk) { file.click(); return; }
    const items = [];
    if (sheet) items.push({ label: "Skills, memory, projects…", value: "sheet", hint: "Attach to this chat" });
    items.push(fileOk ? { label: "Photo or file…", value: "file", hint: LIMIT_WORDS } : { label: "Picture…", value: "file", hint: "Or paste one" });
    if (camera) items.push({ label: "Take a photo", value: "camera", hint: "With the camera" });
    if (!fileOk) items.push({ note: whyNot() });
    menu(anchor, items, (it) => {
      if (it.value === "file") { file.click(); return; }
      if (it.value === "camera") { cam.click(); return; }
      const a = attachTo() || {};
      attachOpener(a.session || null, null, a.project || null);
    });
  }

  // As tall as the text up to a limit, then it scrolls inside. Over a phone's keyboard the limit is about four lines (a quarter of what shows on a small phone, but never under 70 px), so the chat stays readable above it.
  const limit = () => (document.documentElement.classList.contains("kb-open") ? Math.max(70, Math.min(120, Math.round((globalThis.visualViewport ? visualViewport.height : 480) / 4))) : hero ? 320 : 180);
  const grow = () => {
    const at = ta.scrollTop; ta.style.height = "auto"; const full = ta.scrollHeight, h1 = Math.min(full, limit()); ta.style.height = h1 + "px";
    if (full > h1) ta.scrollTop = ta.selectionEnd === ta.value.length ? full : at;      // measuring resets the scroll: the line being typed stays in view
  };
  const drawPreviews = () => {
    previews.textContent = ""; previews.hidden = !images.length;
    images.forEach((p, i) => previews.append(h("div", { class: "pv" }, h("button", { type: "button", class: "pvo", "aria-label": "View attachment " + (i + 1) + " full size", onClick: lightboxClick("data:" + p.mimeType + ";base64," + p.data, "attachment " + (i + 1)) }, h("img", { src: "data:" + p.mimeType + ";base64," + p.data, alt: "attachment " + (i + 1) })),
      h("button", { type: "button", class: "pvx", "aria-label": "Remove image", onClick: () => { images.splice(i, 1); drawPreviews(); } }, icon("x", 12)))));
  };
  // One chip per file: its name, then its size, the upload's progress or why it failed (red), and a ✕ that stops the upload or deletes the uploaded copy.
  const metaText = (f) => (f.state === "up" ? (f.pct >= 1 ? "Saving…" : "Uploading " + Math.round(f.pct * 100) + "%") : f.state === "err" ? f.error : sizeWords(f.size));
  const pending = () => files.some((f) => f.state === "up");
  function paint(f) {
    if (!f.el) return;
    f.el.className = "fchip" + (f.state === "up" ? " is-up" : f.state === "err" ? " is-err" : "");
    f.meta.textContent = metaText(f); f.el.title = f.state === "err" ? f.name + ": " + f.error : f.name; f.bar.style.width = (f.state === "up" ? Math.round(f.pct * 100) : 100) + "%";
    hint.textContent = pending() ? "Uploading…" : hintText(running);
  }
  function drawFiles() {
    fileRow.textContent = ""; fileRow.hidden = !files.length;
    for (const f of files) {
      f.meta = h("small", { class: "fchip-m" }); f.bar = h("i", { class: "fchip-bar", "aria-hidden": "true" });
      f.el = h("div", { class: "fchip", role: "listitem", title: f.name },
        h("span", { class: "fchip-ic", "aria-hidden": "true" }, icon("file", 14)),
        h("span", { class: "fchip-t" }, h("b", { class: "fchip-n" }, f.name), f.meta),
        f.bar,
        h("button", { type: "button", class: "fchip-x", "aria-label": "Remove " + f.name, title: "Remove", onClick: () => removeFile(f) }, icon("x", 12)));
      paint(f); fileRow.append(f.el);
    }
    if (files.length) fileRow.append(h("span", { class: "fchips-note" }, LIMIT_WORDS));
    hint.textContent = pending() ? "Uploading…" : hintText(running);
  }
  function removeFile(f) {
    const i = files.indexOf(f); if (i < 0) return;
    files.splice(i, 1);
    if (f.state === "up") f.abort(); else if (f.state === "ok" && f.id) removeUpload(f.id, net);
    drawFiles(); ta.focus();
  }
  function addFile(f) {
    const chat = uploadTo ? uploadTo() : null;
    if (!chat) { flash("err", whyNot()); return; }
    if (files.length >= MAX_FILES) { flash("err", "Up to " + MAX_FILES + " files a message. Send these first, then add more."); return; }
    const it = { key: ++seq, name: String((f && f.name) || "file"), size: (f && f.size) || 0, state: /** @type {"up" | "ok" | "err"} */ ("up"), pct: 0, id: "", error: "", abort: () => {} };
    const why = fileProblem(f);
    files.push(it);
    if (why) { it.state = "err"; it.error = why.startsWith(it.name + " is ") ? why.slice(it.name.length + 4) : why; flash("err", why); return; }      // the chip already names the file: "30 MB. Files can be up to 25 MB."
    const u = uploadFile(chat, f, (p) => { it.pct = p; paint(it); }, net);
    it.abort = u.abort;
    u.done.then((r) => {
      if (!files.includes(it)) { if (r.ok) removeUpload(r.file.id, net); return; }      // removed while it was uploading: the copy that arrived anyway is deleted
      if (r.ok) { it.state = "ok"; it.id = r.file.id; it.size = r.file.size || it.size; } else { it.state = "err"; it.error = r.error; flash("err", r.error); }
      paint(it);
    });
  }
  async function addFiles(list) {
    const all = [...(list || [])].filter(Boolean); if (!all.length) return;
    if (reply) return hintNote("err", NO_FILES);
    for (const f of all) {
      if (isPicture(f) && images.length < MAX_IMAGES) { try { images.push(await shrink(f)); continue; } catch { /* not readable as a picture here: it goes as a file */ } }
      if (isPicture(f) && !canFiles()) { flash("err", "Up to " + MAX_IMAGES + " pictures a message."); continue; }
      addFile(f);
    }
    drawPreviews(); drawFiles(); ta.focus();
  }
  const hasContent = () => !!(ta.value.trim() || images.length || files.some((f) => f.state === "ok"));
  let flushing = false;
  const submit = async () => {
    if (voice.active()) { if (flushing) return; flushing = true; try { await voice.flush(); } finally { flushing = false; } }      // Send while recording: stop and wait for the final words first
    if (reply) return submitReply();
    if (pending()) { flash("", "Wait for the upload to finish, then send."); return; }
    if (files.some((f) => f.state === "err")) { flash("err", "A file was not attached (marked in red). Remove it, then send."); return; }
    if (!hasContent()) return;
    onSend({ text: ta.value.trim(), images: images.map((p) => ({ data: p.data, mimeType: p.mimeType })), files: files.map((f) => f.id), followUp: running });
  };

  // The note that goes with a denial (setReply). What is said about it is about the card, so it goes when the card goes.
  const hintNote = (k, t) => { said = t; flash(k, t); };
  function submitReply() {
    const text = ta.value.trim();
    if (!text || reply.busy) return;
    if (/^\/[a-z][\w:-]*(\s|$)/i.test(text)) return hintNote("err", NO_COMMANDS);
    if (text.length > MAX_NOTE) return hintNote("err", "Shorten it: a note sent with a denial can be up to " + MAX_NOTE + " characters.");
    reply.onSend(text);
  }
  function paintSend() {
    const deny = !!reply, label = deny ? "Deny and send" : running ? "Queue as a follow-up" : "Send";
    send.title = label; send.setAttribute("aria-label", label);
    send.classList.toggle("send--deny", deny);
    send.textContent = ""; send.append(deny ? h("span", null, label) : icon("send", 16));
    send.disabled = deny && (reply.busy || !ta.value.trim());
    el.classList.toggle("is-empty", deny && !ta.value.trim());      // a phone shows the button once there is text (chat.css)
  }
  function setReply(r) {
    const was = reply;
    if (!r && !was) return;
    if (said && (!r || r.key !== was.key)) { flash("clear", said); said = ""; }
    reply = r;
    if (r && (!was || was.key !== r.key)) heldDraft = ta.value.trim() || null;
    if (!r) heldDraft = null;
    ta.placeholder = r ? "Or tell " + r.who + " what to do instead" : basePlaceholder;
    ta.setAttribute("aria-label", r ? "Note to send to " + r.who + " with the denial" : "Message");
    attach.disabled = !!r; attach.title = r ? NO_FILES : attachTitle;
    if (slBtn) { slBtn.disabled = !!r; slBtn.title = r ? NO_COMMANDS : "Commands (/)"; if (r && slash) slash.close(); }
    el.classList.toggle("is-reply", !!r);
    for (const row of [previews, fileRow]) row.title = r ? "Not sent with a denial. Kept for your next message." : "";
    paintSend();
    if (!r || !was) grow();      // the box is another width now
  }

  const guarded = () => heldDraft !== null && ta.value.trimStart().startsWith(heldDraft);
  ta.addEventListener("kb-change", () => { if (ta.scrollHeight) grow(); });      // a phone's keyboard has come or gone (app.js): the limit is another one. A hidden box measures 0 and keeps its height; refit() when it shows again
  ta.addEventListener("input", () => { if (!guarded()) heldDraft = null; if (reply) paintSend(); grow(); });
  ta.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    if (reply && e.repeat) return;
    if (reply && guarded()) return hintNote("", "You started this before the question came up. Press Deny and send to use it as the note, or write something else.");
    submit();
  });
  // A paste with files in it (a screenshot, a file copied in Explorer or Finder) attaches them; a paste of text stays text.
  ta.addEventListener("paste", (e) => { const f = filesOf(e.clipboardData); if (f.length) { e.preventDefault(); addFiles(f); } });
  // A row dragged out of the Files tab carries its relative path: it becomes @path in the text. Files dragged from the desktop are attached; the box lights up
  // while they are over it or over the chat around it (dropOn). Drag events give no "left for good", so the light goes out a moment after the last dragover.
  const insertText = (t) => { const s = ta.selectionStart == null ? ta.value.length : ta.selectionStart, e2 = ta.selectionEnd == null ? s : ta.selectionEnd; ta.value = ta.value.slice(0, s) + t + ta.value.slice(e2); ta.selectionStart = ta.selectionEnd = s + t.length; if (reply) paintSend(); grow(); ta.focus(); };
  let dropT = 0;
  const unlit = () => { clearTimeout(dropT); el.classList.remove("is-drop"); };
  const lit = () => { if (reply) return; el.classList.add("is-drop"); clearTimeout(dropT); dropT = setTimeout(unlit, 250); };
  function dropOn(target) {
    target.addEventListener("dragover", (e) => {
      if (e.defaultPrevented) return;
      const dt = e.dataTransfer, t = [...(dt ? dt.types : [])];
      if (dragHasFiles(dt)) { e.preventDefault(); if (dt) dt.dropEffect = "copy"; lit(); } else if (t.includes(FILE_MIME)) e.preventDefault();
    });
    target.addEventListener("drop", (e) => {
      if (e.defaultPrevented) return;      // the box under the pointer took it already
      unlit();
      const dt = e.dataTransfer, rel = dt && dt.getData(FILE_MIME);
      if (rel) { e.preventDefault(); insertText(atPath(rel)); return; }
      const f = filesOf(dt); if (f.length) { e.preventDefault(); addFiles(f); }
    });
  }
  dropOn(el);
  file.addEventListener("change", () => { addFiles(file.files); file.value = ""; });
  cam.addEventListener("change", () => { addFiles(cam.files); cam.value = ""; });
  send.addEventListener("click", submit);
  previews.hidden = true; fileRow.hidden = true;
  const mention = attachMention(ta);   // the @ menu (Projects, Skills, SSH hosts, Agents, Prompts)
  const slash = slashTool ? attachSlash(ta, () => (reply ? "" : slashTool())) : null;   // the / menu of the commands and skills (a chat's composer and New chat's pass slashTool)
  composerFiles.set(el, addFiles);

  return {
    el, chipsEl, addFiles, dropOn,
    focus: () => ta.focus(),
    setPlaceholder: (t) => { basePlaceholder = t; if (!reply) ta.placeholder = t; },
    setReply,
    refit: () => { if (ta.scrollHeight) grow(); },
    getText: () => ta.value, setText(t) { ta.value = t || ""; if (reply) paintSend(); grow(); },
    /** The pictures in the box, and putting a kept draft's back. */
    pictures: () => images.slice(), setPictures(list) { images = (list || []).slice(); drawPreviews(); },
    hasContent, insertText,
    /** Ends a voice recording or transcription with nothing inserted (the box moves to another chat or leaves the screen). */
    stopVoice: () => voice.cancel(), flushVoice: () => voice.flush(),
    /** How many more pictures and files the box takes. */
    room: () => ({ images: MAX_IMAGES - images.length, files: MAX_FILES - files.length }),
    /** Returned messages come back as a draft, in front of what is in the box: their text, pictures and already uploaded files. Nothing is sent. */
    putBack({ text = "", images: pics = [], files: ups = [] }) {
      ta.value = [text, ta.value].filter((x) => x.trim()).join("\n\n");
      images = [...pics, ...images];
      files = [...ups.map((u) => ({ key: ++seq, name: u.name, size: u.size, state: /** @type {"ok"} */ ("ok"), pct: 1, id: u.id, error: "", abort: () => {} })), ...files];
      drawPreviews(); drawFiles(); if (reply) paintSend(); grow();
    },
    menus: { mention, slash },
    clear() { ta.value = ""; images = []; files = []; drawPreviews(); drawFiles(); grow(); },
    /** A sent message's text leaves the box; what was written behind it stays, with the caret where it was. Other text, or an edited one, is left as it is. */
    dropText(sent) {
      const rest = afterSent(ta.value, sent); if (rest === null) return;
      const held = guarded(), cut = ta.value.length - rest.length, a = ta.selectionStart, b = ta.selectionEnd;
      ta.value = rest; if (held) heldDraft = rest.trim() || null;
      if (rest && a != null) { ta.selectionStart = Math.max(0, a - cut); ta.selectionEnd = Math.max(0, b - cut); }
      mention.close(); if (slash) slash.close();      // an open menu points at a place in the old text
      if (reply) paintSend(); grow();
    },
    /** What a sent message carried leaves the box; pictures and files added since stay. images: as onSend gave them; ids: the uploaded files' ids. */
    dropSent(sent, ids) {
      const gone = new Set((sent || []).map((p) => p.data)), had = new Set(ids || []); if (!gone.size && !had.size) return;
      images = images.filter((p) => !gone.has(p.data)); files = files.filter((f) => !had.has(f.id)); drawPreviews(); drawFiles();
    },
    /** Another chat is opened in this box: files uploaded for the last one can't go to it, so their chips go (uploads stopped, copies deleted). */
    dropFiles() { for (const f of files.slice()) removeFile(f); },
    setBusy(b) { send.disabled = !!b; send.classList.toggle("is-busy", !!b); },      // a start is waiting for the server: the button is off, the text stays
    setRunning(r) { running = !!r; if (!reply) { send.title = running ? "Queue as a follow-up" : "Send"; send.setAttribute("aria-label", send.title); } hint.textContent = pending() ? "Uploading…" : hintText(running); },
  };
}
