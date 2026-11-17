// Small pieces shared by the Workflows screens: page header with breadcrumbs, usage strip, status pill, a message line.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { meter, modal } from "../components.js";
import { accountColor } from "../lib/group.js";
import { accountStrip } from "../lib/fleet.js";
import { TONE_DOT, TONE_LABEL, wfHash } from "../lib/wfData.js";

export const menuBtn = () => h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20));

const letter = (id) => h("span", { class: "abadge", style: { color: accountColor(id), background: "color-mix(in srgb, " + accountColor(id) + " 20%, transparent)" }, title: id }, (id || "?")[0]);
export function usageStrip(st) {
  return h("div", { class: "ustrip", "aria-label": "Usage per account" }, ...accountStrip(st).map((a) =>
    h("div", { class: "ustrip-i", title: a.known ? a.id + " " + a.pct + "% of the " + (a.win || "5h") + " limit" : a.id + ": no usage reported" }, letter(a.id),
      h("div", { class: "ustrip-m" }, a.known ? meter(a.pct, { small: true }) : h("span", { class: "meter meter--sm" }), h("small", null, a.known ? a.pct + "% · " + (a.win || "5h") : "no data")))));
}

/** crumbs: [{ label, href? }, ...]; the last one is the current page. */
export function crumbs(items) {
  const out = [];
  items.forEach((c, i) => {
    if (i) out.push(h("span", { class: "wf-sep", "aria-hidden": "true" }, "›"));
    out.push(i === items.length - 1 ? h("b", { class: "wf-crumb-now" }, c.label) : h("a", { class: "wf-crumb", href: c.href }, c.label));
  });
  return h("nav", { class: "wf-crumbs", "aria-label": "Breadcrumb" }, ...out);
}

export const statusPill = (tone, text) => h("span", { class: "wf-pill wf-pill--" + tone }, h("span", { class: "dot dot--" + TONE_DOT[tone] }), text || TONE_LABEL[tone]);

/** A one-line message area; say("text") shows it for 6 s, say("") hides it. */
export function messageLine() {
  const el = h("div", { class: "fl-msg wf-msg", role: "status", hidden: true }); let t = 0;
  const say = (text, bad = true) => { el.textContent = text || ""; el.hidden = !text; el.classList.toggle("wf-msg--ok", !bad); clearTimeout(t); if (text) t = setTimeout(() => say(""), 6000); };
  return { el, say };
}

/** "Run it now" dialog for a workflow with a manual trigger: optional text for the first step, then wf_run. wf: { id, name, triggers: [{ id, kind }] }. */
export function runDialog({ api, nav, wf }) {
  const manual = wf.triggers.filter((t) => t.kind === "manual");
  const sel = manual.length > 1 ? h("select", { class: "field", name: "trigger", "aria-label": "Trigger" }, ...manual.map((t) => h("option", { value: t.id }, t.id))) : null;
  const input = h("textarea", { class: "ta wf-inbox-ta", name: "input", rows: 4, placeholder: "Optional text for the first step (it receives it as {text})", "aria-label": "Input" });
  const err = h("div", { class: "lib-msg" });
  // Start from any branch, and name the new branch the work goes on. Both are optional and apply to this run only.
  const baseIn = h("input", { class: "field", name: "base", list: "wf-branch-list", placeholder: "Start from branch (blank = the workflow's own)", "aria-label": "Start from branch", autocomplete: "off", spellcheck: "false" });
  const listEl = h("datalist", { id: "wf-branch-list" });
  const branchIn = h("input", { class: "field", name: "branch", placeholder: "Name for the new branch (blank = automatic)", "aria-label": "New branch name", autocomplete: "off", spellcheck: "false" });
  if (api.branches) api.branches(wf.id).then((r) => { if (r && r.ok) { baseIn.placeholder = "Start from branch (blank = " + r.base + ")"; for (const b of r.branches) listEl.append(h("option", { value: b })); } }).catch(() => {});
  const go = async () => {
    if (!manual.length) { err.textContent = "This workflow has no manual trigger."; return; }
    const text = input.value.trim(), r = await api.run(wf.id, text ? { text } : undefined, sel ? sel.value : manual[0].id, { base: baseIn.value.trim(), branch: branchIn.value.trim() });
    if (!r.ok) { err.textContent = r.error || "Could not start it"; return; }
    m.close(); nav(wfHash.run(r.runId));
  };
  const m = modal({ title: "Run " + wf.name, body: [h("p", { class: "fd-p" }, "This starts a real run on your accounts and uses Claude usage."), sel, input, baseIn, listEl, branchIn, err],
    foot: [h("button", { class: "btn btn--ghost", type: "button", onClick: () => m.close() }, "Cancel"), h("button", { class: "btn btn--primary", type: "button", onClick: go }, "Start run")] });
}

export const folderIcon = () => icon("folder", 12);
export const projChip = (name) => h("span", { class: "wf-projchip" }, folderIcon(), name);
export { h, clear, put, icon };
