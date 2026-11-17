// Needs you: one inbox for everything that is waiting on the person (GET /api/v2/needs-you): a router question, a command or
// approval gate, a failed task, and finished work to review. Every button calls the real task endpoints; when the server says
// "not available yet" (501) the card stays and says so.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { armedButton } from "../components.js";
import { longAgo, pctText, loadNeeds, answerTask, taskAction, answerRouter, answerRouterChoice, answerPermission, answerApproval, answerReview, failText } from "../lib/tasksData.js";

const topConfidence = (q) => { const c = ((q && q.options) || []).map((o) => o.confidence).filter((x) => typeof x === "number"); return c.length ? Math.max(...c) : null; };
const tag = (label, dot) => h("span", { class: "tk-tag" }, dot ? h("span", { class: "dot", style: { background: dot } }) : null, label);

/** Runs `fn` (returns a POST result) with the card's buttons disabled, and shows the failure under the card. */
function runner(card, errEl, after) {
  return async (fn) => {
    const btns = [...card.querySelectorAll("button")];
    btns.forEach((b) => { b.disabled = true; });
    errEl.hidden = true;
    let r; try { r = await fn(); } catch (e) { r = { ok: false, error: String((e && e.message) || e) }; }
    if (r && r.ok) { if (after) after(r); return r; }
    btns.forEach((b) => { b.disabled = false; });
    errEl.textContent = failText(r); errEl.hidden = false;
    return r;
  };
}

const btn = (label, onClick, kind, extra) => h("button", { class: "btn" + (kind ? " btn--" + kind : ""), type: "button", onClick }, extra || null, label);

/**
 * One card for a NeedsItem or a Task that needs the person. `item` has { id, kind, taskId, title, detail, project, at, question, error }.
 * `after()` runs once the server accepted the answer (the screen reloads from the server then).
 */
export function needCard(item, { after, now = Date.now() } = {}) {
  const q = item.question, failed = item.kind === "failed", review = item.kind === "review";
  const err = h("div", { class: "tk-err", role: "alert", hidden: true });
  const body = h("div", { class: "tk-body" });
  const tone = failed ? "tk-card--err" : review ? "" : "tk-card--warn";
  const titles = { router: "Which project is this?", permission: "Approve a command", approval: item.title || "Approve to continue", failed: item.title, review: item.title };
  const subs = {
    router: q && q.error ? "Pi could not decide" : topConfidence(q) != null ? "Pi was only " + Math.round(topConfidence(q) * 100) + "% sure" : "Pi could not tell",
    failed: "failed", review: "finished",
  };
  const sub = [longAgo(item.at, now), subs[item.kind]].filter(Boolean).join(" · ");
  const dot = failed ? "var(--err)" : review ? "var(--accl)" : "var(--warn)";
  const head = h("div", { class: "tk-card-head" }, h("span", { class: "dot", style: { background: dot } }), h("b", { class: "tk-card-title" }, titles[item.kind] || item.title), h("span", { class: "grow" }), h("span", { class: "tk-card-sub" }, sub));
  const card = h("article", { class: "tk-card " + tone, "aria-label": titles[item.kind] || item.title }, head, body, err);
  const run = runner(card, err, after);
  const tid = item.taskId;
  const loose = !tid;       // a terminal or workflow gate that no task owns: the task API cannot answer it
  // Not part of a task: answered where it lives. The button takes you there (the terminal's own permission prompt, or the run page's approval/questions card).
  const looseNote = () => {
    const termId = q && q.terminalId, runId = q && q.runId;
    const go = termId ? h("a", { class: "btn btn--primary", href: "#/sessions/" + encodeURIComponent(termId) }, "Open the terminal to answer")
      : runId ? h("a", { class: "btn btn--primary", href: "#/workflows/run/" + encodeURIComponent(runId) }, q.gate === "questions" ? "Open the run to answer the questions" : "Open the run to answer")
      : null;
    return h("div", null, h("div", { class: "tk-note" }, "Answered " + (termId ? "in the terminal" : "on the workflow run") + ", not here."), go ? h("div", { class: "tk-actions" }, go) : null);
  };

  if (item.kind === "router" && q) {
    put(body, h("blockquote", { class: "tk-quote" }, q.text || item.title));
    if (q.error) put(body, h("div", { class: "tk-errbox" }, q.error));
    const opts = h("div", { class: "tk-actions" });
    let first = true;
    for (const o of q.options || []) {
      if (o.choice === "chat") put(opts, btn(o.label || "Just chat", () => run(() => answerTask(tid, answerRouterChoice("chat"))), "ghost"));
      else if (o.choice === "new-project") put(opts, btn(o.label || "New project…", () => run(() => answerTask(tid, answerRouterChoice("new-project")))));
      else { const primary = first && o.confidence != null; first = false; put(opts, btn(o.label || o.project, () => run(() => answerTask(tid, answerRouter(o.project))), primary ? "primary" : "", h("span", { class: "dot dot--sq", style: { background: primary ? "#fff" : "var(--proj)", opacity: primary ? ".85" : "1" } }))); if (o.confidence != null) opts.lastChild.append(h("span", { class: "tk-dim" }, pctText(o.confidence))); }
    }
    put(body, opts);
  } else if (item.kind === "permission" && q) {
    put(body, h("div", { class: "tk-tags" }, item.project ? tag(item.project, "var(--proj)") : null));
    put(body, h("pre", { class: "tk-cmd" }, q.message || "(no command text)"));
    if (loose) put(body, looseNote());
    else put(body, h("div", { class: "tk-actions" },
      btn("Allow once", () => run(() => answerTask(tid, answerPermission("allow-once"))), "primary"),
      btn("Allow for this task", () => run(() => answerTask(tid, answerPermission("allow-task")))),
      btn("Deny", () => run(() => answerTask(tid, answerPermission("deny"))))));
  } else if (item.kind === "approval" && q) {
    put(body, h("div", { class: "tk-tags" }, item.project ? tag(item.project, "var(--proj)") : null, tag("Workflow run " + q.runId)));
    if (loose) put(body, looseNote());
    else {
      const note = h("input", { class: "field", type: "text", name: "note", placeholder: "Note (optional)", "aria-label": "Note for the workflow", maxlength: "300" });
      put(body, note, h("div", { class: "tk-actions" },
        btn("Approve", () => run(() => answerTask(tid, answerApproval(true, note.value.trim()))), "primary"),
        btn("Reject", () => run(() => answerTask(tid, answerApproval(false, note.value.trim()))))));
    }
  } else if (failed) {
    put(body, h("div", { class: "tk-tags" }, item.project ? tag(item.project, "var(--proj)") : null, item.title ? h("span", { class: "tk-quote-s" }, item.title) : null));
    put(body, h("pre", { class: "tk-errbox tk-errbox--mono" }, item.error || item.detail || "The task failed."));
    put(body, h("div", { class: "tk-actions" },
      btn("Try once more", () => run(() => taskAction(tid, "retry")), "primary"),
      h("a", { class: "btn", href: "#/tasks/" + encodeURIComponent(tid || "") }, "Open the task"),
      armedButton({ label: "Discard the change", confirmLabel: "Confirm discard", variant: "ghost", onConfirm: () => run(() => taskAction(tid, "stop")) })));
  } else if (review) {
    const ask = h("div", { class: "tk-changes", hidden: true });
    const ta = h("textarea", { class: "tk-ta", name: "changes", rows: "3", placeholder: "What should change?", "aria-label": "What should change" });
    put(ask, ta, h("div", { class: "tk-actions" }, btn("Send changes", () => { const t = ta.value.trim(); if (!t) { err.textContent = "Say what should change first."; err.hidden = false; return; } run(() => answerTask(tid, answerReview("changes", t))); }, "primary"), btn("Cancel", () => { ask.hidden = true; }, "ghost")));
    put(body, h("div", { class: "tk-meta" }, [item.project, item.detail].filter(Boolean).join(" · ")));
    put(body, h("div", { class: "tk-actions" },
      h("a", { class: "btn", href: "#/tasks/" + encodeURIComponent(tid || "") }, "Open the task"),
      btn("Request changes", () => { ask.hidden = !ask.hidden; if (!ask.hidden) ta.focus(); }),
      btn("Accept", () => run(() => answerTask(tid, answerReview("accept"))), "primary")), ask);
  } else put(body, h("div", { class: "tk-meta" }, item.detail || ""));
  return card;
}

export function createNeedsYou({ getState, onChanged }) {
  let items = null, counts = null, sig = "", loadedAt = 0, timer = 0, loading = false, err = "";
  const body = h("div", { class: "ny-list" });
  const badge = h("span", { class: "tk-badge", hidden: true });
  const head = h("header", { class: "page-head" },
    h("button", { class: "iconbtn only-narrow", type: "button", "aria-label": "Open sidebar", onClick: () => document.dispatchEvent(new CustomEvent("pi:sidebar")) }, icon("menu", 20)),
    h("div", { class: "ny-crumb" }, h("a", { href: "#/tasks" }, "Tasks"), h("span", { class: "tk-dim" }, "›"), h("b", { class: "ny-title" }, "Needs you"), badge),
    h("span", { class: "grow" }), h("span", { class: "tk-hint ny-hint" }, "Everything else keeps running while these wait"));
  const el = h("section", { class: "page needsyou", "aria-label": "Needs you" }, head, h("div", { class: "page-body ny-body" }, body));

  async function load() {
    if (loading) return; loading = true;
    const j = await loadNeeds(); loading = false;
    if (!j) { err = items ? "Could not refresh. Showing what was loaded " + longAgo(loadedAt) + "." : "Could not load the list from the server."; draw(true); return; }
    err = ""; loadedAt = Date.now();
    const next = JSON.stringify(j.items.map((i) => [i.id, i.at, i.kind, i.error || "", i.detail]));
    const changed = next !== sig || !items; sig = next; items = j.items; counts = j.counts;
    draw(changed);
  }
  const reload = () => { clearTimeout(timer); timer = setTimeout(load, 250); };

  function draw(rebuild) {
    const needs = (items || []).filter((i) => i.group === "needs"), review = (items || []).filter((i) => i.group === "review");
    badge.hidden = !needs.length; badge.textContent = String(needs.length);
    if (!rebuild && body.firstChild) { const e = body.querySelector(".ny-err"); if (e) { e.textContent = err; e.hidden = !err; } return; }
    clear(body);
    if (err) put(body, h("div", { class: "banner banner--err ny-err", role: "status" }, err));
    else put(body, h("div", { class: "ny-err", hidden: true }));
    if (!items) { put(body, h("div", { class: "empty" }, h("p", null, "Loading…"))); return; }
    if (!needs.length && !review.length) { put(body, h("div", { class: "empty" }, h("b", null, "Nothing needs you"), h("p", null, "Tasks that need an answer, fail or finish will show up here. Everything running keeps going without you."), h("a", { class: "btn", href: "#/tasks" }, "Back to Tasks"))); return; }
    const after = () => { load(); if (onChanged) onChanged(); };
    for (const i of needs) put(body, needCard(i, { after }));
    if (review.length) {
      put(body, h("div", { class: "tk-group" }, h("span", { class: "tk-group-t", style: { color: "var(--accl)" } }, "Ready to review"), h("span", { class: "tk-dim" }, String(review.length))));
      for (const i of review) put(body, needCard(i, { after }));
    }
  }

  return {
    el,
    update(st) {
      const s = (st.tasks || []).map((t) => t.id + ":" + t.state + ":" + t.updatedAt).join(",") + "|" + (st.taskCounts ? st.taskCounts.needs + "," + st.taskCounts.review : "");
      if (st.route.dest !== "needs") return;
      if (!el._poll) el._poll = setInterval(() => {
        if (!/^#\/needs/.test(location.hash)) { clearInterval(el._poll); el._poll = 0; el._last = null; return; }
        if (document.visibilityState !== "hidden") load();
      }, 20000);
      if (s !== el._last || Date.now() - loadedAt > 15000) { el._last = s; if (!items || Date.now() - loadedAt > 10000) load(); else reload(); }
    },
  };
}
