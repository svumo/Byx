// Settings › General › Panel tabs: which tabs a new chat shows next to Chat (lib/panelTabs.js def). The switches change a draft; Save asks once, in an app
// dialog, whether the chats there are now follow it too ("Only new chats", the suggested answer, or "All chats"), when that answer would change anything.
// One chat's tabs are changed from its tab row (a right click, a long press or "⋯", ui/panelTabsMenu.js).
import { h, clear } from "../lib/dom.js";
import { switchEl, dialog } from "../components.js";
import { HIDEABLE, askApply, cleanHidden } from "../lib/panelTabs.js";

export const APPLY_COPY = {
  title: "Apply to existing chats too?",
  text: "Only new chats: the chats you have now keep the tabs they show.\n\nAll chats: every chat switches to these tabs, including chats where you picked tabs yourself.",
  onlyNew: "Only new chats", all: "All chats",
};

/**
 * tp: the app's panel tab prefs ({ get(), setDefault(def, mode) }, app.js). existing(): the chat ids there are now.
 * ask(opts) -> Promise<"new" | "all" | null>: the question (tests pass their own; the app's dialog by default).
 */
export function createPanelTabsSettings({ tp, existing = () => [], ask = askDialog }) {
  const el = h("div", { class: "grp set-ptabs", id: "set-panel-tabs" });
  const list = h("div", { class: "card list" });
  const acts = h("div", { class: "set-ptabs-acts", hidden: true });
  el.append(h("h3", null, "Panel tabs"), h("p", { class: "d" }, "The tabs a new chat shows next to Chat. To change one chat, right-click its tab row (or press and hold, or use \u22ef)."), list, acts);
  let draft = null;      // hidden ids while the person is changing them, else null (the saved default shows)
  const cur = () => draft || tp.get().def;
  let sig = "";
  function draw() {
    const hidden = cur(), s = JSON.stringify([hidden, tp.get().def, !!draft]);
    if (s === sig) return;      // Settings redraws with every change in the app: the switches are only rebuilt when what they show changed (a rebuild would eat a click)
    sig = s;
    clear(list); list.append(
      h("div", { class: "li" }, h("div", { class: "li-t" }, h("b", null, "Chat"), h("small", null, "Always shown.")), switchOff()),
      ...HIDEABLE.map(([id, label]) => h("div", { class: "li" }, h("div", { class: "li-t" }, h("b", null, label)),
        switchEl({ checked: !hidden.includes(id), label: "Show " + label + " in new chats", onChange: (on) => { draft = cleanHidden(on ? cur().filter((x) => x !== id) : [...cur(), id]); draw(); } }))));
    const dirty = !!draft && draft.join() !== tp.get().def.join();
    acts.hidden = !dirty;
    clear(acts); acts.append(...(dirty ? [h("button", { type: "button", class: "btn", onClick: () => { draft = null; draw(); } }, "Cancel"), h("button", { type: "button", class: "btn btn--primary", onClick: save }, "Save")] : []));
  }
  // Chat's switch: on and greyed (it cannot be hidden)
  function switchOff() { const b = switchEl({ checked: true, label: "Chat is always shown" }); b.disabled = true; b.setAttribute("aria-disabled", "true"); return b; }
  async function save() {
    if (!draft) return;
    const def = draft;
    let mode = "new";
    if (askApply(tp.get(), def, existing())) { mode = await ask(APPLY_COPY); if (!mode) return; }      // Escape, X or the backdrop: nothing saved, the draft stays
    tp.setDefault(def, mode); draft = null; draw();
  }
  return { el, update() { draw(); } };
}

/** The question as the app's dialog: "Only new chats" first and focused (the suggested answer), then "All chats". */
export function askDialog(copy = APPLY_COPY) {
  return new Promise((resolve) => {
    dialog({ title: copy.title, text: copy.text, onClose: (a) => resolve(a ? a.mode : null),
      actions: [{ label: copy.onlyNew, primary: true, mode: "new" }, { label: copy.all, mode: "all" }] });
  });
}
