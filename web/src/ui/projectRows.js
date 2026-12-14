// The compact project rows of Settings › Project folders and the discover list (ui/discoverList.js): one line each (name, path, one tag, its buttons), laid out
// as cards in a grid, 8 to a group until "Show N more" (the sidebar's words). Everything goes in as text.
import { h } from "../lib/dom.js";
import { ROWS_SHOWN, cutRows } from "../lib/firstRun.js";

/** One row. el: "label" when lead is its checkbox. The tag is always there (hidden while empty), so a later answer can fill it in without a redraw. */
export function projectRow({ el = "div", lead = null, name = "", path, tag = "", acts = [] }) {
  const tagText = h("span", { class: "tag-l" }, tag), tagEl = h("span", { class: "tag prow-tag", title: tag }, tagText);
  tagEl.hidden = !tag;
  const row = h(el, { class: "card prow" }, lead,
    name ? h("b", { class: "prow-n", title: name }, name) : null,
    h("span", { class: "prow-p mono", title: path }, path),
    tagEl,
    acts.some(Boolean) ? h("span", { class: "prow-acts" }, ...acts) : null);
  const setTag = (text) => { tagText.textContent = text; tagEl.title = text; tagEl.hidden = !text; };
  return Object.assign(row, { setTag });
}

/** The rows of one group in the grid, and its "Show N more" button. open: the Set of group keys shown in full, kept by the caller across redraws. */
export function rowGrid(key, rows, draw, open) {
  const grid = h("div", { class: "prows" });
  const toggle = h("button", { class: "linkbtn prows-more", type: "button" });
  const fill = () => {
    const all = open.has(key), cut = cutRows(rows, all);
    grid.textContent = "";
    grid.append(...cut.shown.map(draw));
    toggle.textContent = all ? "Show fewer" : "Show " + cut.more + " more";
    toggle.setAttribute("aria-expanded", String(all));
  };
  toggle.addEventListener("click", () => { if (open.has(key)) open.delete(key); else open.add(key); fill(); });
  fill();
  return rows.length > ROWS_SHOWN ? [grid, toggle] : [grid];
}
