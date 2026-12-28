// The body of the permission card (ui/termNeeds.js draws it): the header, the action once, the answers and the Terminal link.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { relTime } from "../lib/group.js";

const SHORT = 16;      // an answer this short shares a row on a phone; a longer one takes a row of its own, under them
const LONG = 34;      // in a narrow split window an answer up to this long shares the row too

// The box that scrolls (the command, the diff, the rows) and, on a phone, the cue over its last line that there is more below (chat.css .is-more).
function scrollBox(box) {
  const wrap = h("div", { class: "perm-boxw" }, box, h("div", { class: "perm-more", "aria-hidden": "true" }, h("span", null, "Scroll for more"), icon("chevron", 14)));
  const mark = () => wrap.classList.toggle("is-more", box.scrollHeight - box.clientHeight - box.scrollTop > 2);
  box.addEventListener("scroll", mark, { passive: true });
  if (globalThis.ResizeObserver) new ResizeObserver(mark).observe(box);      // also when the card is first on the page, and when it is turned or shown again
  return wrap;
}

const DIFF_CLS = { "+": "tdiff-a", "-": "tdiff-d", " ": "tdiff-c" };

function bodyEls(pv) {
  const b = pv.body, out = [];
  if (b && b.type === "command") {
    out.push(scrollBox(h("pre", { class: "perm-box perm-cmd" }, h("span", { class: "perm-dollar" }, "$ "), h("code", null, b.command))));
    if (b.folder) out.push(h("div", { class: "perm-cwd", title: b.folder }, "in " + b.folder));
  } else if (b && b.type === "diff") {
    out.push(h("div", { class: "perm-file" }, h("code", { class: "mono" }, b.file),
      pv.cut || b.everywhere ? null : h("span", { class: "perm-counts mono" }, h("span", { class: "perm-add" }, "+" + b.added), b.whole ? null : h("span", { class: "perm-del" }, "-" + b.removed))));
    if (b.everywhere) out.push(h("div", { class: "perm-folder" }, "Replaces every occurrence."));
    out.push(scrollBox(h("div", { class: "perm-box tdiff", role: "group", "aria-label": "Changes to " + b.file }, ...b.lines.map((l) => h("div", { class: DIFF_CLS[l.t] || "tdiff-c" }, l.t + l.s)),
      b.more ? h("div", { class: "tdiff-m" }, b.more + " more line" + (b.more > 1 ? "s" : "")) : null)));
  } else if (b && b.type === "file") out.push(h("div", { class: "perm-file" }, h("code", { class: "mono" }, b.file)));
  else if (b && b.type === "rows") out.push(scrollBox(h("div", { class: "perm-box perm-rows" }, ...b.rows.map(([k, v]) => h("div", { class: "perm-row" }, h("span", { class: "perm-k" }, k), h("span", { class: "perm-v mono" }, v))))));
  else if (b && b.type === "text") out.push(scrollBox(h("pre", { class: "perm-box" }, h("code", null, b.text))));
  for (const line of (b && b.also) || []) out.push(h("div", { class: "perm-folder perm-also" }, line));
  if (pv.cut) out.push(h("div", { class: "tneeds-m perm-cut" }, "Shortened. The full request is in the terminal."));
  return out;
}

/** The card. why: the stalled block to show first; sent: the number pressed (the buttons lock). The note that can go with Deny is typed in the composer below. */
export function permCard(pv, { who, at, sent, why, onPick, onTerminal, onHover }) {
  const age = at ? (relTime(at) === "now" ? "just now" : relTime(at) + " ago") : "";
  const card = h("div", { class: "tneeds ask perm", role: "group", "aria-label": who + " needs you", dataset: { kind: "permission" } },
    h("div", { class: "tneeds-h askh" }, h("span", { class: "perm-ic perm-ic--" + pv.icon.slice(4), "aria-hidden": "true" }, icon(pv.icon, 16)), h("b", null, pv.title), h("span", { class: "grow" }),
      h("span", { class: "perm-wait", role: "img", "aria-label": who + " is waiting", title: age }, h("span", { class: "dot dot--needs" }), h("span", { class: "perm-wait-t" }, who + " is waiting")),
      h("button", { type: "button", class: "iconbtn perm-termi", "aria-label": "Answer in the terminal", title: "Answer in the terminal", disabled: pv.held && !!sent, onClick: onTerminal }, icon("term", 18))),      // a phone shows this one; elsewhere it is the link after the answers
    why, ...bodyEls(pv),
    pv.buttons.length ? null : h("div", { class: "tneeds-m" }, pv.note || "The options could not be read from the screen. Answer it in the Terminal tab."),
    h("div", { class: "perm-b" + (pv.buttons.length > 2 ? " perm-b--many" : ""), onPointerenter: () => onHover && onHover(true), onPointerleave: () => onHover && onHover(false) },
      ...pv.buttons.map((b) => h("button", { type: "button", class: "btn" + (b.primary ? " btn--primary" : "") + (b.danger ? " btn--danger" : "") + (b.label.length > SHORT ? " is-long" : "") + (b.label.length > LONG ? " is-xlong" : ""), disabled: !!sent, title: b.label !== b.raw && b.label.startsWith("Always ") ? b.raw : null, dataset: { n: String(b.n) }, onClick: () => onPick(b) },
        h("span", { class: "perm-l" }, b.label), h("span", { class: "mono nkey" }, String(b.n)))),
      h("button", { type: "button", class: "linkbtn perm-term", disabled: pv.held && !!sent, onClick: onTerminal }, "Answer in the terminal")));
  if (sent && typeof sent === "number") card.append(h("div", { class: "tneeds-m" }, "Sent " + sent + ". Waiting for " + who + " to carry on."));
  return card;
}

/** The card after its answer: one line. */
export const permDoneLine = (text, denied) => h("div", { class: "tneeds ask perm tneeds--done", role: "status" }, h("span", { class: denied ? "tneeds-no" : "tneeds-ok", "aria-hidden": "true" }, icon(denied ? "x" : "check", 16)), h("b", null, text));
