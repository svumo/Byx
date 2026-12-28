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
  let sig = "", chips = [], more = null, openAt = -1;
  function fit() {
    if (el.hidden || !el.clientWidth) return;
    for (const c of chips) c.hidden = false;
    if (more) more.hidden = false;
    const fixed = [...el.children].filter((c) => c !== more && !chips.includes(c)).reduce((n, c) => n + c.offsetWidth + 6, 0);
    const shown = new Set(fitChips(chips.map((c) => c.offsetWidth), el.clientWidth - fixed, more ? more.offsetWidth : 0, openAt));
    chips.forEach((c, i) => { c.hidden = !shown.has(i); });
    if (more) { const n = chips.length - shown.size; more.hidden = !n; more.textContent = "+" + n + " more"; more.setAttribute("aria-label", n + " more sub-agents, show the list"); }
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
      chips = agents.map((a) => chip(a.id === open ? " on" : "", { "data-agent": a.id, title: a.name, "aria-pressed": String(a.id === open), "aria-label": "Sub-agent " + a.name + ", " + STATE_WORD[a.state], disabled: a.canOpen ? null : true, onClick: () => onOpen(a.id) }, dot(a.state), h("span", { class: "agchip-t" }, a.name)));
      openAt = agents.findIndex((a) => a.id === open);
      more = chips.length ? chip(" agmore", { onClick: (e) => list(e.currentTarget) }, "+0 more") : null;
      el.append(...chips, ...(more ? [more] : []));
      if (w.jobs.length) el.append(chip(" agjobs", { onClick: (e) => list(e.currentTarget) }, jobsWord(w.jobs.length)));
      if (w.monitors.length) el.append(chip(" agjobs", { onClick: (e) => list(e.currentTarget) }, monitorsWord(w.monitors.length)));
      fit();
      if (focused !== null) this.focus(focused);
    },
    fit,
    /** -> false when that chip is gone or not shown. */
    focus(agent) { const c = [...el.querySelectorAll("[data-agent]")].find((x) => x.getAttribute("data-agent") === agent); if (!c || c.hidden || el.hidden) return false; c.focus(); return true; },
    reset() { sig = ""; chips = []; more = null; clear(el); el.hidden = true; },
  };
}

/** The list of a chat's running and finished work. net: the chat's (lib/net.js); id: its terminal id; onOpen(agentId). */
export function openAgentList(anchor, { net, id, onOpen }) {
  const box = h("div", { class: "aglist" }, h("p", { class: "agnote" }, "Loading…"));
  const pop = popover(anchor, box, { label: "Sub-agents and background work", cls: "agpop" });
  let timer = 0, sig = "";
  const row = (e) => {
    const kind = e.kind === "job" ? "Background job" : e.kind === "monitor" ? "Monitor" : "";
    const time = e.startedAt ? duration(Math.max(0, (e.state === "running" ? Date.now() : e.endedAt || Date.now()) - e.startedAt)) : "";
    const inner = [dot(e.state), h("span", { class: "agli-n", title: e.name }, e.name), h("span", { class: "agli-s" }, [kind, STATE_WORD[e.state], time].filter(Boolean).join(" · ")), e.now ? h("span", { class: "agli-now" }, e.now) : null];
    return e.kind === "agent" && e.canOpen ? h("button", { class: "agli", type: "button", "data-agent": e.id, onClick: () => { pop.close(false); onOpen(e.id); } }, ...inner) : h("div", { class: "agli" }, ...inner);
  };
  async function load() {
    const r = await net.getJson("/api/v2/term/" + encodeURIComponent(id) + "/agents");
    if (!box.isConnected) return;
    if (r && r.ok) {
      const next = JSON.stringify(r.agents) + Math.floor(Date.now() / 3000);
      if (next !== sig) {
        sig = next;
        const at = box.contains(document.activeElement) ? document.activeElement.getAttribute("data-agent") : null;
        const running = r.agents.filter((e) => e.state === "running"), done = r.agents.filter((e) => e.state !== "running");
        clear(box);
        box.append(...running.map(row));
        if (done.length) box.append(h("div", { class: "agli-h" }, "Finished"), ...done.map(row));
        if (!r.agents.length) box.append(h("p", { class: "agnote" }, "Nothing runs beside the main chat."));
        const again = [...box.querySelectorAll("button.agli")].find((b) => b.getAttribute("data-agent") === at) || (at === null && !box.contains(document.activeElement) ? box.querySelector("button.agli") : null);
        if (again) again.focus();
      }
    } else if (!sig) { clear(box); box.append(h("p", { class: "agnote" }, "Could not read the list.")); }
    timer = setTimeout(load, 3000);
  }
  load();
  return { close: () => { clearTimeout(timer); pop.close(); } };
}
