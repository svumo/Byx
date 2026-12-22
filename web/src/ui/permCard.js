// The body of the permission card (ui/termNeeds.js draws it): the header, the action once, one row of answers, the Terminal link and the note.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { relTime } from "../lib/group.js";

const DIFF_CLS = { "+": "tdiff-a", "-": "tdiff-d", " ": "tdiff-c" };

function bodyEls(pv) {
  const b = pv.body, out = [];
  if (b && b.type === "command") {
    out.push(h("pre", { class: "perm-box perm-cmd" }, h("span", { class: "perm-dollar" }, "$ "), h("code", null, b.command)));
    if (b.folder) out.push(h("div", { class: "perm-cwd", title: b.folder }, "in " + b.folder));
  } else if (b && b.type === "diff") {
    out.push(h("div", { class: "perm-file" }, h("code", { class: "mono" }, b.file),
      pv.cut || b.everywhere ? null : h("span", { class: "perm-counts mono" }, h("span", { class: "perm-add" }, "+" + b.added), h("span", { class: "perm-del" }, "-" + b.removed))));
    if (b.everywhere) out.push(h("div", { class: "perm-folder" }, "Replaces every occurrence."));
    out.push(h("div", { class: "perm-box tdiff", role: "group", "aria-label": "Changes to " + b.file }, ...b.lines.map((l) => h("div", { class: DIFF_CLS[l.t] || "tdiff-c" }, l.t + l.s)),
      b.more ? h("div", { class: "tdiff-m" }, b.more + " more line" + (b.more > 1 ? "s" : "")) : null));
  } else if (b && b.type === "file") out.push(h("div", { class: "perm-file" }, h("code", { class: "mono" }, b.file)));
  else if (b && b.type === "rows") out.push(h("div", { class: "perm-box perm-rows" }, ...b.rows.map(([k, v]) => h("div", { class: "perm-row" }, h("span", { class: "perm-k" }, k), h("span", { class: "perm-v mono" }, v)))));
  else if (b && b.type === "text") out.push(h("pre", { class: "perm-box" }, h("code", null, b.text)));
  if (pv.cut) out.push(h("div", { class: "tneeds-m perm-cut" }, "Shortened. The full request is in the terminal."));
  return out;
}

/** The card. note: { key, text } of the stored note; why: the stalled block to show first; sent: the number pressed (the buttons lock). */
export function permCard(pv, { who, at, sent, why, onPick, onTerminal, onNote, note }) {
  const age = at ? (relTime(at) === "now" ? "just now" : relTime(at) + " ago") : "";
  const card = h("div", { class: "tneeds ask perm", role: "group", "aria-label": who + " needs you", dataset: { kind: "permission" } },
    h("div", { class: "tneeds-h askh" }, h("span", { class: "perm-ic perm-ic--" + pv.icon.slice(4), "aria-hidden": "true" }, icon(pv.icon, 16)), h("b", null, pv.title), h("span", { class: "grow" }),
      h("span", { class: "perm-wait", role: "img", "aria-label": who + " is waiting", title: age }, h("span", { class: "dot dot--needs" }), h("span", { class: "perm-wait-t" }, who + " is waiting"))),
    why, ...bodyEls(pv),
    pv.buttons.length ? null : h("div", { class: "tneeds-m" }, "The options could not be read from the screen. Answer it in the Terminal tab."),
    h("div", { class: "perm-b" + (pv.buttons.length > 2 ? " perm-b--many" : "") },
      ...pv.buttons.map((b) => h("button", { type: "button", class: "btn" + (b.primary ? " btn--primary" : "") + (b.danger ? " btn--danger" : "") + (b.primary || b.danger ? "" : " perm-long"), title: b.label, disabled: !!sent, onClick: () => onPick(b) },
        h("span", { class: "perm-l" }, b.label), h("span", { class: "mono nkey" }, String(b.n)))),
      h("button", { type: "button", class: "linkbtn perm-term", disabled: pv.held && !!sent, onClick: onTerminal }, "Answer in the terminal")));
  if (pv.denyN != null) {
    const input = h("input", { type: "text", class: "tneeds-note", placeholder: "Or tell " + who + " what to do instead", maxlength: "2000", "aria-label": "Note to send to " + who + " with the denial", disabled: !!sent, dataset: { key: note.key } });
    input.value = note.text;
    const go = h("button", { type: "button", class: "perm-go", "aria-label": "Deny and send note", title: "Deny and send note", disabled: true }, icon("send", 14));
    const hint = h("div", { class: "tneeds-m perm-hint" }, "Enter denies the request and sends this note.");
    const sync = () => { const has = !!String(input.value || "").trim(); go.disabled = !has || !!sent; hint.hidden = !has; };
    let busy = false;
    const submit = async () => { const text = String(input.value || "").trim(); if (!text || sent || busy) return; busy = true; await onNote(text); busy = false; };
    input.addEventListener("input", () => { note.text = input.value; sync(); });
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); submit(); } });
    go.addEventListener("click", submit);
    sync();
    card.append(h("div", { class: "perm-note" }, input, go), hint);
  }
  if (sent && typeof sent === "number") card.append(h("div", { class: "tneeds-m" }, "Sent " + sent + ". Waiting for " + who + " to carry on."));
  return card;
}

/** The card after its answer: one line. */
export const permDoneLine = (text, denied) => h("div", { class: "tneeds ask perm tneeds--done", role: "status" }, h("span", { class: denied ? "tneeds-no" : "tneeds-ok", "aria-hidden": "true" }, icon(denied ? "x" : "check", 16)), h("b", null, text));
