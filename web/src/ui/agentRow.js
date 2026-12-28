// The strip joined to the top of the message box while something runs beside the main turn, or while a sub-agent is open. Two buttons: Main chat, and what runs ("3 sub-agents · 1 job",
// or the open sub-agent's name), which opens the list. openAgentList is that list, also used by Details: it reads GET /api/v2/term/<id>/agents about every 3 s while it is open.
import { h, clear } from "../lib/dom.js";
import { byxText } from "../lib/brand.js";
import { popover } from "../components.js";
import { icon } from "../lib/icons.js";
import { duration } from "../lib/group.js";
import { STATE_WORD, jobWord, splitWork, workWord } from "../lib/agents.js";

const dotOf = (state) => (state === "running" ? "running" : state === "failed" ? "failed" : "stopped");
const dot = (state) => h("span", { class: "dot dot--" + dotOf(state), "aria-hidden": "true" });

const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };

/** onBack(); list(anchor) opens the list. The two buttons stay the same elements, so an open list keeps its place when the work changes. */
export function createAgentRow({ onBack, list }) {
  let openNow = "";
  const main = h("button", { class: "agchip", type: "button", onClick: () => { if (openNow) onBack(); } }, "Main chat");
  const mark = h("span", { "aria-hidden": "true" }), text = h("span", { class: "agchip-t" });
  const work = h("button", { class: "agchip agwork", type: "button", "aria-haspopup": "dialog", onClick: (e) => list(e.currentTarget) }, mark, text, h("span", { class: "agcaret", "aria-hidden": "true" }, "▾"));
  const el = h("div", { class: "agrow", role: "group", "aria-label": "Sub-agents and background work", hidden: true }, main, work);
  return {
    el,
    /** items: the summary's work; open: the open agent's id ("" for the main chat); info: its { name, state } once known. */
    draw(items, open, info) {
      const w = splitWork(items), own = w.agents.find((a) => a.id === open);
      openNow = open;
      el.hidden = !(w.agents.length || w.jobs.length || w.monitors.length || open);
      const state = open && !own ? (info && info.state) || "stopped" : "running", name = open ? (own && own.name) || (info && info.name) || "Sub-agent" : "";
      setText(text, name || workWord(w));
      mark.className = "dot dot--" + dotOf(state);
      main.classList.toggle("on", !open); work.classList.toggle("on", !!open);
      main.setAttribute("aria-pressed", String(!open));
      work.setAttribute("aria-label", (open ? "Sub-agent " + name + ", " + STATE_WORD[state] : workWord(w)) + ", show the list");
      work.title = text.textContent;
    },
    /** Back from a sub-agent: the button that opens the list. -> false when it is not shown. */
    focus() { if (el.hidden) return false; work.focus(); return true; },
    reset() { openNow = ""; el.hidden = true; },
  };
}

/** The list of a chat's work, one line each: what runs, and the finished work folded under one row. net: the chat's (lib/net.js); id: its terminal id; onOpen(agentId). */
export function openAgentList(anchor, { net, id, onOpen }) {
  const strip = anchor.closest(".agrow"), box = h("div", { class: "aglist" }, h("p", { class: "agnote" }, "Loading…"));
  const pop = popover(anchor, box, { label: "Sub-agents and background work", cls: "agpop" + (strip ? " agpop--box" : ""), up: !!strip, on: strip || anchor, onClose: () => { removeEventListener("resize", fit); if (sizes) sizes.disconnect(); } });      // on the strip: above it and as wide as the message box, which stays free
  const fit = () => { if (strip && strip.offsetWidth) pop.el.style.width = strip.offsetWidth + "px"; pop.place(); };
  // the strip moves when a phone's keyboard comes or goes, and when what stands under it changes
  const sizes = strip && typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => fit()) : null;
  if (sizes) for (const x of [strip.closest(".dock"), strip.closest(".chat")]) if (x) sizes.observe(x);      // the chat gets its new height a moment after the window does
  addEventListener("resize", fit);
  // Rows are built again only when the entries change; the times and what an agent does now are written into them, so the list stays where it was scrolled.
  let timer = 0, sig = null, height = "", all = false, last = [];
  const parts = new Map();      // entry id -> the two texts of its row that change
  const time = (e) => (e.startedAt ? duration(Math.max(0, (e.state === "running" ? Date.now() : e.endedAt || Date.now()) - e.startedAt)) : "");
  const about = (e) => (e.state === "failed" || e.state === "stopped" ? [STATE_WORD[e.state], time(e)].filter(Boolean).join(" · ") : time(e));
  const row = (e) => {
    const p = { about: h("span", { class: "agli-s" }), now: h("span", { class: "agli-now" }) };
    parts.set(e.id, p);
    const inner = [dot(e.state), h("span", { class: "agli-n", title: e.name }, e.kind === "agent" ? e.name : jobWord(e.name)), p.now, p.about, h("span", { class: "jsr" }, STATE_WORD[e.state] + (e.kind === "job" ? ", background job" : e.kind === "monitor" ? ", monitor" : ""))];
    return e.kind === "agent" && e.canOpen ? h("button", { class: "agli", type: "button", "data-agent": e.id, onClick: () => { pop.close(false); onOpen(e.id); } }, ...inner, icon("chevron", 14)) : h("div", { class: "agli" }, ...inner);
  };
  const toggle = () => { all = !all; show(last); const b = box.querySelector(".agli-more"); if (b) b.focus({ preventScroll: true }); };
  function show(entries) {
    const next = JSON.stringify([all, entries.map((e) => [e.id, e.kind, e.name, e.state, !!e.canOpen])]), first = sig === null;
    const at = box.contains(document.activeElement) ? document.activeElement.getAttribute("data-agent") : null, top = pop.el.scrollTop;
    const rebuild = next !== sig;
    last = entries;
    if (rebuild) {
      sig = next; parts.clear(); clear(box);
      const sorted = [...entries.filter((e) => e.kind === "agent"), ...entries.filter((e) => e.kind !== "agent")];      // the ones that open come first
      const running = sorted.filter((e) => e.state === "running"), done = sorted.filter((e) => e.state !== "running");
      box.append(...running.map(row));
      if (!running.length) box.append(h("p", { class: "agnote" }, "Nothing is running beside the main chat."));
      if (done.length) box.append(h("button", { class: "agli-more" + (all ? " on" : ""), type: "button", "data-agent": "finished", "aria-expanded": String(all), onClick: toggle }, icon("chevron", 14), done.length + " finished"));
      if (all) box.append(...done.map(row));
    }
    for (const e of entries) { const p = parts.get(e.id); if (!p) continue; setText(p.about, about(e)); setText(p.now, (e.state === "running" && e.now) || ""); }
    const now = box.offsetHeight + "|" + (strip ? Math.round(strip.getBoundingClientRect().top) : "");
    if (now !== height) { height = now; fit(); }
    if (!rebuild) return;
    pop.el.scrollTop = top;
    // the first load focuses the first row; a later one only gives back the focus a rebuilt row had
    const rows = [...box.querySelectorAll("button[data-agent]")];
    const to = rows.find((b) => first || b.getAttribute("data-agent") === at) || rows.find((b) => b.getAttribute("data-agent") === "finished") || rows[0];      // one that ended went under "N finished"
    if (to && (at !== null || first)) to.focus({ preventScroll: true });
  }
  fit();
  async function load() {
    const r = await net.getJson("/api/v2/term/" + encodeURIComponent(id) + "/agents");
    if (!box.isConnected) return;
    if (r && r.ok) show(r.agents);
    else {
      const s = await net.getJson("/api/stepup");      // the page can be open while this device is locked again: the open connection stays, a new request is refused
      if (!box.isConnected) return;
      const locked = !!(s && s.enabled && !s.unlocked);
      if (locked || sig === null) { sig = null; clear(box); box.append(h("p", { class: "agnote" }, locked ? byxText("Byx is locked on this device.") : "Could not read the list. Trying again…"), ...(locked && !net.remote ? [h("button", { class: "btn btn--sm btn--primary agunlock", type: "button", onClick: () => location.reload() }, "Unlock")] : [])); fit(); }
    }
    timer = setTimeout(load, 3000);
  }
  load();
  return { close: () => { clearTimeout(timer); pop.close(); } };
}
