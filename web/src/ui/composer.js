// Composer [.comp, spec 5.6 item 12]: one bordered box with the images strip (up to 4 pasted / attached pictures, shrunk to JPEG), the growing text box and
// one row: "+ Attach", "@", "/", the context chips (Agent | Plan, model, permissions or account: drawn by the screen into chipsEl), the hint and Send.
// Enter sends, Shift+Enter adds a line, Alt+Enter queues a follow-up while the agent is running (the server delivers it at the next pause); the hint (only while running) says
// which applies now. The @ and / menus open above the box (mention.js, slash.js). On a phone and in a split window the mini form [.comp.mini] keeps
// "+", the text, the chips and Send (composer.css).
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { menu } from "../components.js";
import { attachMention } from "./mention.js";
import { attachSlash } from "./slash.js";
import { lightboxClick } from "./lightbox.js";
import { FILE_MIME, atPath } from "../lib/filesView.js";
import { MAX_IMAGES, shrink } from "../lib/imageShrink.js";

/** composer element -> its addFiles(list): a picture pasted on the page (outside any field) is handed to the chat on screen (app.js). */
export const composerFiles = new WeakMap();

/** The hint beside Send (concept). Build choice: "Enter sends" is what everyone expects, so it is not said; Alt+Enter queuing a follow-up is not obvious, so that one shows while the agent runs. */
export const hintText = (running) => (running ? "Alt+Enter queues" : "");

let attachOpener = null;          // (session, tab, project) => opens the Attach sheet (ui/attachPicker.js); set once by app.js
export const setAttachOpener = (fn) => { attachOpener = fn; };

/**
 * opts: { placeholder, hero, onSend({text, images, followUp}), onFlash(kind, text), slashTool () => tool, attachTo () => { session?, project? } | null }
 * attachTo: what the Attach sheet attaches to (the chat, or on New chat the picked project); without it "+ Attach" adds a picture.
 * Returns { el, chipsEl, focus, setRunning, setBusy, getText, setText, clear, hasContent, insertText, menus }.
 */
export function createComposer({ placeholder, hero, onSend, onFlash, slashTool = null, attachTo = null, atButton = false }) {
  let images = [], running = false;
  const ta = h("textarea", { class: "ta", name: "message", rows: hero ? 4 : 1, placeholder, "aria-label": "Message" });
  const previews = h("div", { class: "previews imgs", "aria-label": "Pictures to send" });
  const chipsEl = h("div", { class: "chips" });
  const file = h("input", { type: "file", name: "images", accept: "image/png,image/jpeg,image/webp,image/gif", multiple: true, hidden: true });
  const attach = h("button", { class: "btn ghost c-att", type: "button", "aria-label": "Attach", "aria-haspopup": attachTo ? "menu" : null,
    title: attachTo ? "Attach skills, memory, projects or a picture" : "Attach a picture (or paste one)", onClick: (e) => openAttach(e.currentTarget) },
    h("span", { "aria-hidden": "true" }, "+"), h("span", { class: "c-attl" }, " Attach"));
  const atBtn = slashTool || atButton ? h("button", { class: "btn ghost c-at", type: "button", "aria-label": "Mention a project, skill, host or agent", title: "Mention (@)", onClick: () => mention.open() }, "@") : null;      // the @ and / buttons are a chat's (concept); New chat asks for @ too (atButton, concept #new); typing @ opens the menu everywhere
  const slBtn = slashTool ? h("button", { class: "btn ghost c-sl", type: "button", "aria-label": "Commands", title: "Commands (/)", onClick: () => slash && slash.open() }, "/") : null;
  const hint = h("span", { class: "chint" }, hintText(false));
  const send = h("button", { class: "send sendbtn", type: "button", "aria-label": "Send", title: "Send" }, icon("send", 16));
  const el = h("div", { class: "composer comp" + (hero ? " composer--hero" : "") }, previews, ta, h("div", { class: "cbar" }, attach, atBtn, slBtn, chipsEl, hint, send), file);

  function openAttach(anchor) {
    if (!(attachTo && attachOpener && attachTo())) { file.click(); return; }      // nothing to attach to here (a Linked Server's New chat): a picture
    menu(anchor, [{ label: "Skills, memory, projects…", value: "sheet", hint: "Attach to this chat" }, { label: "A picture…", value: "image", hint: "Or paste one" }], (it) => {
      if (it.value === "image") { file.click(); return; }
      const a = attachTo() || {};
      attachOpener(a.session || null, null, a.project || null);
    });
  }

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
  const mention = attachMention(ta);   // the @ menu (Projects, Skills, Workflows when the engine offers them, SSH hosts, Agents, Prompts)
  const slash = slashTool ? attachSlash(ta, slashTool) : null;   // the / menu of the commands and skills (a chat's composer and New chat's pass slashTool)
  composerFiles.set(el, addFiles);

  return {
    el, chipsEl,
    focus: () => ta.focus(),
    setPlaceholder: (t) => { ta.placeholder = t; },
    getText: () => ta.value, setText(t) { ta.value = t || ""; grow(); },
    hasContent, insertText,
    menus: { mention, slash },
    clear() { ta.value = ""; images = []; drawPreviews(); grow(); },
    setBusy(b) { send.disabled = !!b; send.classList.toggle("is-busy", !!b); },      // a start is waiting for the server: the button is off, the text stays
    setRunning(r) { running = !!r; send.title = running ? "Queue as a follow-up" : "Send"; send.setAttribute("aria-label", send.title); hint.textContent = hintText(running); },
  };
}
