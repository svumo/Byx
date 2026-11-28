// Composer: a growing text box with pasted/attached images (up to 4, shrunk to JPEG like the current console),
// a chip row for context controls, and a send button. Enter sends, Shift+Enter adds a line, Alt+Enter queues a
// follow-up while the agent is running (the server delivers it at the next pause).
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { attachMention } from "./mention.js";
import { attachSlash } from "./slash.js";
import { lightboxClick } from "./lightbox.js";
import { FILE_MIME, atPath } from "../lib/filesView.js";
import { MAX_IMAGES, shrink } from "../lib/imageShrink.js";

/**
 * opts: { placeholder, hero, onSend({text, images}), onFlash(kind, text) }
 * Returns { el, chipsEl, focus, setRunning, setBusy, getText, setText, clear, hasContent }.
 */
/** composer element -> its addFiles(list): a picture pasted on the page (outside any field) is handed to the chat on screen (app.js). */
export const composerFiles = new WeakMap();

export function createComposer({ placeholder, hero, onSend, onFlash, slashTool = null }) {
  let images = [], running = false;
  const ta = h("textarea", { class: "ta", name: "message", rows: hero ? 4 : 1, placeholder, "aria-label": "Message" });
  const previews = h("div", { class: "previews" });
  const chipsEl = h("div", { class: "chips" });
  const file = h("input", { type: "file", name: "images", accept: "image/png,image/jpeg,image/webp,image/gif", multiple: true, hidden: true });
  const attach = h("button", { class: "iconbtn", type: "button", "aria-label": "Attach an image", title: "Attach an image (or paste one)", onClick: () => file.click() }, icon("clip", 18));
  const send = h("button", { class: "sendbtn", type: "button", "aria-label": "Send", title: "Send" }, icon("send", 18));
  const el = h("div", { class: "composer" + (hero ? " composer--hero" : "") }, previews, ta, h("div", { class: "cbar" }, attach, chipsEl, send), file);

  const grow = () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, hero ? 320 : 180) + "px"; };
  const drawPreviews = () => {
    previews.textContent = ""; previews.hidden = !images.length;
    images.forEach((p, i) => previews.append(h("div", { class: "pv" }, h("button", { type: "button", class: "pvo", "aria-label": "View attachment " + (i + 1) + " full size", onClick: lightboxClick("data:" + p.mimeType + ";base64," + p.data, "attachment " + (i + 1)) }, h("img", { src: "data:" + p.mimeType + ";base64," + p.data, alt: "attachment " + (i + 1) })),
      h("button", { type: "button", class: "pvx", "aria-label": "Remove image", onClick: () => { images.splice(i, 1); drawPreviews(); } }, icon("x", 12)))));
  };
  async function addFiles(list) {
    const imgs = [...list].filter((f) => f && f.type && f.type.startsWith("image/")).slice(0, MAX_IMAGES - images.length);
    for (const f of imgs) { try { images.push(await shrink(f)); } catch { if (onFlash) onFlash("err", "Could not read that image"); } }
    drawPreviews(); ta.focus();
  }
  const hasContent = () => !!(ta.value.trim() || images.length);
  const submit = () => { if (!hasContent()) return; onSend({ text: ta.value.trim(), images: images.map((p) => ({ data: p.data, mimeType: p.mimeType })), followUp: running }); };

  ta.addEventListener("input", grow);
  ta.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit(); }
  });
  ta.addEventListener("paste", (e) => { const f = [...(e.clipboardData ? e.clipboardData.files : [])]; if (f.some((x) => x.type.startsWith("image/"))) { e.preventDefault(); addFiles(f); } });
  // A row dragged out of the Files tab carries its relative path: it becomes @path in the text (an ordinary file dropped from the desktop is still an image attachment).
  const insertText = (t) => { const s = ta.selectionStart == null ? ta.value.length : ta.selectionStart, e2 = ta.selectionEnd == null ? s : ta.selectionEnd; ta.value = ta.value.slice(0, s) + t + ta.value.slice(e2); ta.selectionStart = ta.selectionEnd = s + t.length; grow(); ta.focus(); };
  el.addEventListener("dragover", (e) => { const t = [...(e.dataTransfer ? e.dataTransfer.types : [])]; if (t.includes("Files") || t.includes(FILE_MIME)) e.preventDefault(); });
  el.addEventListener("drop", (e) => { const rel = e.dataTransfer && e.dataTransfer.getData(FILE_MIME); if (rel) { e.preventDefault(); insertText(atPath(rel)); return; } if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); addFiles(e.dataTransfer.files); } });
  file.addEventListener("change", () => { addFiles(file.files); file.value = ""; });
  send.addEventListener("click", submit);
  previews.hidden = true;
  attachMention(ta);   // the @ menu (Projects, Skills, Workflows, Servers, Agents)
  if (slashTool) attachSlash(ta, slashTool);   // the / menu of a chat's commands (only a chat composer passes slashTool)
  composerFiles.set(el, addFiles);

  return {
    el, chipsEl,
    focus: () => ta.focus(),
    setPlaceholder: (t) => { ta.placeholder = t; },
    getText: () => ta.value, setText(t) { ta.value = t || ""; grow(); },
    hasContent, insertText,
    clear() { ta.value = ""; images = []; drawPreviews(); grow(); },
    setBusy(b) { send.disabled = !!b; send.classList.toggle("is-busy", !!b); },      // a start is waiting for the server: the button is off, the text stays
    setRunning(r) { running = r; send.title = r ? "Queue as a follow-up" : "Send"; send.setAttribute("aria-label", send.title); },
  };
}
