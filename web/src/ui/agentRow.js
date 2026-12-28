// The one row above the message box while something runs beside the main turn, or while a sub-agent is open: Main chat, a chip per sub-agent, "+N more", jobs, monitors.
// openAgentList is the list behind "+N more", the job and monitor chips, and Details: it reads GET /api/v2/term/<id>/agents about every 3 s while it is open.
import { h, clear } from "../lib/dom.js";
import { popover } from "../components.js";
import { duration } from "../lib/group.js";
import { STATE_WORD, splitWork, jobsWord, monitorsWord, fitChips } from "../lib/agents.js";

const dot = (state) => h("span", { class: "dot dot--" + (state === "running" ? "running" : state === "failed" ? "failed" : "stopped"), "aria-hidden": "true" });

/** onOpen(agentId), onBack(), list(anchor) opens the list. */
export function createAgentRow({ onOpen, onBack, list }) {
  const el = h("div", { class: "agrow", role: "group", "aria-label": "Sub-agents and background work", hidden: true });
  let sig = "", chips = [], extras = [], more = null, openAt = -1;
  function fit() {
    if (el.hidden || !el.clientWidth) return;
    const all = chips.length + extras.reduce((n, x) => n + x.n, 0);
    el.classList.add("agmeasure");      // the open chip at its own width, not shrunk (chat.css)
    for (const c of chips) c.hidden = false;
    for (const x of extras) x.el.hidden = false;
    if (more) { more.hidden = false; more.textContent = "+" + all + " more"; }
    const main = el.firstChild ? el.firstChild.offsetWidth + 6 : 0;
    const f = fitChips(chips.map((c) => c.offsetWidth), el.clientWidth - main, more ? more.offsetWidth : 0, openAt, extras.map((x) => x.el.offsetWidth));
    const shown = new Set(f.shown);
    el.classList.remove("agmeasure");
    chips.forEach((c, i) => { c.hidden = !shown.has(i); });
    extras.forEach((x, i) => { x.el.hidden = i >= f.extras; });
    const n = chips.length - shown.size + extras.slice(f.extras).reduce((t, x) => t + x.n, 0);
    if (more) { more.hidden = !n; more.textContent = "+" + n + " more"; more.setAttribute("aria-label", n + " more, show the list"); }
  }
  if (typeof ResizeObserver === "function") new ResizeObserver(fit).observe(el);
  const chip = (cls, attrs, ...kids) => h("button", { class: "agchip" + cls, type: "button", ...attrs }, ...kids);
  return {
    el,
    /** work: the summary's; open: the open agent's id ("" for the main chat); info: its { name, state } once known. */
    draw(work, open, info) {
      const w = splitWork(work), agents = w.agents.map((a) => ({ id: a.id, name: a.name, state: "running", canOpen: a.canOpen }));
      if (open && !agents.some((a) => a.id === open)) agents.push({ id: open, name: (info && info.name) || "Sub-agent", state: (info && info.state) || "stopped", canOpen: true });
      const next = JSON.stringify([agents, open, w.jobs.length, w.monitors.length]);
      el.hidden = !(agents.length || w.jobs.length || w.monitors.length || open);
      if (next === sig) return;
      sig = next;
      const focused = el.contains(document.activeElement) ? document.activeElement.getAttribute("data-agent") : null;
      clear(el);
      el.append(chip(open ? "" : " on", { "data-agent": "", "aria-pressed": String(!open), onClick: () => { if (open) onBack(); } }, "Main chat"));
      chips = agents.map((a) => chip(a.id === open ? " on agopen" : "", { "data-agent": a.id, title: a.name, "aria-pressed": String(a.id === open), "aria-label": "Sub-agent " + a.name + ", " + STATE_WORD[a.state], disabled: a.canOpen ? null : true, onClick: () => onOpen(a.id) }, dot(a.state), h("span", { class: "agchip-t" }, a.name)));
      openAt = agents.findIndex((a) => a.id === open);
      extras = [[w.jobs.length, jobsWord], [w.monitors.length, monitorsWord]].filter(([n]) => n).map(([n, word]) => ({ n, el: chip(" agjobs", { onClick: (e) => list(e.currentTarget) }, word(n)) }));
      more = chips.length || extras.length ? chip(" agmore", { hidden: true, onClick: (e) => list(e.currentTarget) }, "+0 more") : null;
      el.append(...chips, ...(more ? [more] : []), ...extras.map((x) => x.el));
      fit();
      if (focused !== null) this.focus(focused);
    },
    fit,
    /** -> false when that chip is gone or not shown. */
    focus(agent) { const c = [...el.querySelectorAll("[data-agent]")].find((x) => x.getAttribute("data-agent") === agent); if (!c || c.hidden || el.hidden) return false; c.focus(); return true; },
    reset() { sig = ""; chips = []; extras = []; more = null; clear(el); el.hidden = true; },
  };
}

const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

/** The list of a chat's running and finished work. net: the chat's (lib/net.js); id: its terminal id; onOpen(agentId). */
export function openAgentList(anchor, { net, id, onOpen }) {
  const box = h("div", { class: "aglist" }, h("p", { class: "agnote" }, "Loading…"));
  const pop = popover(anchor, box, { label: "Sub-agents and background work", cls: "agpop" });
  // Rows are built again only when the entries change; the times and what an agent does now are written into them, so the list stays where it was scrolled.
  let timer = 0, sig = null, height = -1;
  const parts = new Map();      // entry id -> the two texts of its row that change
  const about = (e) => {
    const kind = e.kind === "job" ? "Background job" : e.kind === "monitor" ? "Monitor" : "";
    const time = e.startedAt ? duration(Math.max(0, (e.state === "running" ? Date.now() : e.endedAt || Date.now()) - e.startedAt)) : "";
    return [kind, STATE_WORD[e.state], time].filter(Boolean).join(" · ");
  };
  const row = (e) => {
    const p = { about: h("span", { class: "agli-s" }), now: h("span", { class: "agli-now", hidden: true }) };
    parts.set(e.id, p);
    const inner = [dot(e.state), h("span", { class: "agli-n", title: e.name }, e.name), p.about, p.now];
    return e.kind === "agent" && e.canOpen ? h("button", { class: "agli", type: "button", "data-agent": e.id, onClick: () => { pop.close(false); onOpen(e.id); } }, ...inner) : h("div", { class: "agli" }, ...inner);
  };
  function show(entries) {
    const next = JSON.stringify(entries.map((e) => [e.id, e.kind, e.name, e.state, !!e.canOpen])), first = sig === null;
    const at = box.contains(document.activeElement) ? document.activeElement.getAttribute("data-agent") : null, top = pop.el.scrollTop;
    const rebuild = next !== sig;
    if (rebuild) {
      sig = next; parts.clear(); clear(box);
      const running = entries.filter((e) => e.state === "running"), done = entries.filter((e) => e.state !== "running");
      box.append(...running.map(row));
      if (done.length) box.append(h("div", { class: "agli-h" }, "Finished"), ...done.map(row));
      if (!entries.length) box.append(h("p", { class: "agnote" }, "Nothing runs beside the main chat."));
    }
    for (const e of entries) { const p = parts.get(e.id); setText(p.about, about(e)); setText(p.now, e.now || ""); p.now.hidden = !e.now; }
    if (box.offsetHeight !== height) { height = box.offsetHeight; pop.place(); }
    if (!rebuild) return;
    pop.el.scrollTop = top;
    // the first load focuses the first row; a later one only gives back the focus a rebuilt row had
    const to = [...box.querySelectorAll("button.agli")].find((b) => first || b.getAttribute("data-agent") === at);
    if (to && (at !== null || first)) to.focus({ preventScroll: true });
  }
  async function load() {
    const r = await net.getJson("/api/v2/term/" + encodeURIComponent(id) + "/agents");
    if (!box.isConnected) return;
    if (r && r.ok) show(r.agents);
    else if (sig === null) { clear(box); box.append(h("p", { class: "agnote" }, "Could not read the list.")); }
    timer = setTimeout(load, 3000);
  }
  load();
  return { close: () => { clearTimeout(timer); pop.close(); } };
}
