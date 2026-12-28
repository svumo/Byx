// The transcript of a Claude terminal: the normalised stream (user and assistant messages, tool calls as jobs (ui/jobList.js),
// thinking, turn ends) drawn row by row. Each row has a stable key, so an update to one tool call
// redraws that part only and keeps the scroll position and whatever the person had expanded.
// Everything is built with DOM nodes, never innerHTML.
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { renderMarkdown } from "../lib/markdown.js";
import { hhmm, sameEntry } from "../lib/termData.js";
import { nowText } from "../lib/activityRows.js";
import { createJob, onJobClick, dur, secs } from "./jobList.js";
import { lightboxClick } from "./lightbox.js";
import { mediaSrc } from "../lib/transport.js";
export { stepDiff } from "../lib/diff.js";

// One picture as a thumbnail that opens full size: by its file name on the Server (GET /api/v2/term-images/<name>), a data: URL fetched with the auth header in
// Byx Desktop (lib/transport.js). A pasted picture and a picture a tool returned are drawn the same way.
function thumbEl(media, name, alt) {
  const img = h("img", { alt, loading: "lazy" }); media("/api/v2/term-images/" + encodeURIComponent(name), (u) => { img.src = u; });
  return h("button", { type: "button", class: "pvo tthumb", "aria-label": "View " + alt + " full size", onClick: (e) => { const u = img.getAttribute("src"); if (u) lightboxClick(u, alt)(e); } }, img);
}

function build(e, media = mediaSrc) {
  switch (e.kind) {
    case "user": {
      const names = e.imageNames || [], other = (e.images || 0) - names.length;          // images whose file is ours show as thumbnails; the rest (pasted into the terminal) only as a count
      return h("div", { class: "row u" + (e.pending || e.waiting ? " pending" : "") }, h("div", { class: "bub" },
        names.length ? h("div", { class: "tthumbs" }, ...names.map((n, i) => thumbEl(media, n, "attached image " + (i + 1)))) : null,
        e.fileNames && e.fileNames.length ? h("div", { class: "tfiles", role: "list", "aria-label": "Attached files" }, ...e.fileNames.map((n) => h("span", { class: "tfile", role: "listitem", title: n }, icon("file", 12), h("span", { class: "tfile-n" }, n)))) : null,
        e.text,
        other > 0 ? h("div", { class: "timg" }, other + (other > 1 ? " images" : " image") + " attached") : null,
        e.fileCount ? h("div", { class: "timg" }, e.fileCount + (e.fileCount > 1 ? " files" : " file") + " attached") : null,
        e.pending ? h("div", { class: "bub-state", role: "status" }, "sending…") : null,
        e.waiting ? h("div", { class: "bub-state", role: "status" }, "Waiting in Claude's queue") : null));      // the first message of a new chat, not in the transcript yet (lib/termData.js withPendingFirst)
    }
    case "text": { const b = h("div", { class: "bub" }); renderMarkdown(h, b, e.text); return h("div", { class: "row a" }, b); }
    case "thinking": {
      const all = e.text.trim().replace(/[*_#`>]/g, "").replace(/\s+/g, " ");
      return h("details", { class: "tthink" }, h("summary", null, h("span", { class: "tthink-l" }, "Thinking"), h("span", { class: "tthink-p" }, all.length > 400 ? all.slice(0, 399) + "…" : all)), h("div", { class: "tthink-b" }, e.text));      // two lines (chat.css); a click shows the rest
    }
    case "event": return h("div", { class: "tevent tevent--" + e.tone, role: "note" },
      h("span", { class: "tevent-pill" }, h("span", { class: "tevent-i", "aria-hidden": "true" }, e.tone === "stop" ? "■" : "›"), h("b", null, e.label), e.sub && e.tone !== "stop" ? h("span", { class: "tevent-s" }, e.sub) : null, e.at ? h("span", { class: "tevent-t" }, hhmm(e.at)) : null));
    case "turn": return h("div", { class: "tturn" }, h("span", null, dur(e.ms)));
    case "compact": return h("details", { class: "tcompact" }, h("summary", null, "Conversation compacted" + (e.at ? " · " + hhmm(e.at) : "")), e.text ? h("div", { class: "tthink-b" }, e.text) : null);
    case "shots": {      // the pictures a tool returned, under its call (termData.js buildTimeline)
      const who = (e.tool || "tool").replace(/^mcp__[^_]+__/, "");
      return h("div", { class: "tshots", role: "group", "aria-label": "Pictures from " + who }, h("div", { class: "tthumbs" }, ...e.names.map((n, i) => thumbEl(media, n, who + " picture " + (i + 1)))),
        e.left > 0 ? h("div", { class: "timg" }, e.left + (e.left > 1 ? " more pictures" : " more picture") + " not shown") : null);
    }
    case "note": return h("div", { class: "note" + (e.bad ? " err" : "") }, e.text);
    default: return h("div");
  }
}

/** opts.media: how a picture is fetched (lib/net.js mediaSrc: this computer's engine, or a Linked Server for a chat there). opts.fullCall: one call in full (ui/jobList.js). */
export function createTermLog({ media = mediaSrc, fullCall = null } = {}) {
  const el = h("div", { class: "log tlog", role: "log", "aria-label": "Transcript", "aria-live": "polite" });
  const rows = new Map();
  let tail = null, pinned = true, reading = false, away = false, timer = 0;      // reading: they opened something and have not gone back to the very end since. away: the log was off its end meanwhile
  const left = () => el.scrollHeight - el.scrollTop - el.clientHeight;
  // One listener for every job's buttons. A log at its very end keeps following it, also when a job's line or a step is pressed there. Elsewhere, and for Show all and
  // the earlier steps, opening makes the log longer and the person reads there: it no longer follows its end until they go back to it.
  el.addEventListener("click", (e) => {
    const button = e.target && e.target.closest ? e.target.closest("[data-act]") : null; if (!button) return;
    const high = el.scrollHeight, atEnd = pinned && !(left() > 2) && /^(job|step)$/.test(button.getAttribute("data-act")); onJobClick(e);
    away = left() > 2;
    if (atEnd) reading = false; else if (el.scrollHeight > high) reading = true; else if (!away) reading = false;
    pinned = !reading && (pinned || !away); tick(); clock();
  });
  el.addEventListener("scroll", () => { if (left() > 2) away = true; else if (away) reading = away = false; pinned = !reading && left() < 160; }, { passive: true });
  // The log changes height when a phone's keyboard opens or closes and when the message box grows: a log that was at its end stays there, one that is being read stays where it is.
  let tall = 0, ended = true;
  el.addEventListener("scroll", () => { if (el.clientHeight === tall) ended = left() < 8; }, { passive: true });      // not between a change of height and the look at it below
  if (typeof ResizeObserver === "function") new ResizeObserver(() => {
    const now = el.clientHeight, first = !tall; if (!now || now === tall) return;
    tall = now;
    if (!first && ended && !reading) el.scrollTop = el.scrollHeight;
  }).observe(el);
  const stopClock = () => { if (timer) clearInterval(timer); timer = 0; };
  // One clock per log for the steps' live times: it runs only while something runs, and stops when the log leaves the page.
  function tick() {
    if (!el.isConnected) return stopClock();
    let any = false;
    for (const r of rows.values()) if (r.job && r.job.ticking) { r.job.update(r.e, { ...r.at, follow: false }); any = true; }      // only the times move
    if (!any) stopClock();
  }
  const clock = () => { const any = [...rows.values()].some((r) => r.job && r.job.ticking); if (any && !timer) timer = setInterval(tick, 1000); else if (!any) stopClock(); };
  // The first step of a job that is in view: what the person reads. -> how to put it back where it was after the job was drawn again.
  function hold(jobEl) {
    const top = el.getBoundingClientRect().top, step = [...jobEl.querySelectorAll(".jstep")].find((x) => x.getBoundingClientRect().bottom > top);
    if (!step) return null;
    const id = step.getAttribute("data-id"), was = step.getBoundingClientRect().top;
    return () => {
      const now = [...jobEl.querySelectorAll(".jstep")].find((x) => x.getAttribute("data-id") === id);
      if (now) el.scrollTop += now.getBoundingClientRect().top - was;
    };
  }

  return {
    el,
    /** entries: from buildTimeline. tailEl: node kept last (the "Running on ..." line) or null. live: the chat is running. learning: words in sentences (lib/stepWords.js). */
    sync(entries, tailEl, { live = false, learning = false, agents = [], onAgent = null, onAgents = null } = {}) {
      const agentsKey = agents.map((a) => a.id + ":" + a.step).join(",");
      const titles = [];      // the jobs' lines from the top down, for lib/jobSentences.js
      const stick = pinned; const keep = new Set(); let prev = null, dirty = false, current = "", turn = entries.length;
      while (turn > 0 && !(entries[turn - 1].kind === "user" && !entries[turn - 1].midTurn && !entries[turn - 1].waiting) && entries[turn - 1].kind !== "turn") turn--;      // where this turn begins: a call an earlier one left without a result is not running, even when the chat is
      for (let i = entries.length - 1; i >= 0; i--) { const k = entries[i].kind; if (k === "shots" || k === "note" || entries[i].waiting) continue; if (k === "tools") current = entries[i].key; break; }      // the job the chat is working in: nothing came after it
      for (const [i, e] of entries.entries()) {
        keep.add(e.key);
        let r = rows.get(e.key);
        if (e.kind === "tools") {
          const above = titles.length;
          const at = { live: live && i >= turn, current: e.key === current, learning, follow: stick, earlier: () => titles.slice(0, above), agents, agentsKey, onAgent, onAgents };
          if (!r) { r = { e, at, job: createJob({ fullCall }) }; r.el = r.job.el; r.job.update(e, at); rows.set(e.key, r); dirty = true; }
          else if (!sameEntry(r.e, e) || r.at.live !== at.live || r.at.current !== at.current || r.at.learning !== learning || r.at.agentsKey !== agentsKey) {
            // A job above what the person reads folds by itself (its work ended): the rows under it would jump up. The view keeps its place: the scroll moves by how far the
            // job's bottom edge really moved. Measured, not worked out from the heights: a browser with scroll anchoring (Chrome) has already kept the place for a job that
            // is wholly above the view, so the edge did not move and nothing is added a second time; one without it (Safari) gets the whole height.
            const box = !stick && !r.job.shut ? r.el.getBoundingClientRect() : null, above = box && box.top < el.getBoundingClientRect().top;
            const back = box ? hold(r.el) : null;
            r.e = e; r.at = at; r.job.update(e, at); dirty = true;
            if (above && r.job.shut) el.scrollTop += r.el.getBoundingClientRect().bottom - box.bottom;
            else if (back && !r.job.shut) back();      // it stays open: what is read stays where it is, also when the earlier steps come back above it
          }
          else r.e = e;
          titles.push(r.job.title);
        } else if (!r || !sameEntry(r.e, e)) {                    // by identity of the stream objects: no JSON of every tool output on every update
          const n = build(e, media);
          if (r && r.el.parentNode) r.el.replaceWith(n);
          r = { e, el: n }; rows.set(e.key, r); dirty = true;
        } else r.e = e;
        const want = prev ? prev.nextSibling : el.firstChild;
        if (r.el !== want) { el.insertBefore(r.el, want); dirty = true; }
        prev = r.el;
      }
      for (const [k, r] of rows) if (!keep.has(k)) { r.el.remove(); rows.delete(k); dirty = true; }
      if (tail && tail !== tailEl) { tail.remove(); dirty = true; }
      tail = tailEl || null;
      if (tail && el.lastChild !== tail) { el.append(tail); dirty = true; }
      clock();
      if (reading && left() > 2) away = true;
      if (stick && dirty) el.scrollTop = el.scrollHeight;      // only when something changed: setting scrollTop forces a layout of the whole transcript
    },
    reset() { stopClock(); el.textContent = ""; rows.clear(); tail = null; pinned = true; reading = false; },
    scrollEnd() { el.scrollTop = el.scrollHeight; pinned = true; reading = false; },
  };
}

// The live line at the end of a running transcript: a pulsing green dot, a word that changes every few seconds (or what the running tool is doing),
// and how long the turn has run. One element, updated in place by its own timer, which stops when the line leaves the page.
const IDLE_WORDS = ["Thinking", "Working", "Pondering", "Tinkering", "Mulling it over", "Piecing it together", "Cooking", "Figuring it out"];
export function createRunTail() {
  const word = h("span", { class: "trun-w" }), time = h("span", { class: "trun-t" });
  const el = h("div", { class: "trun", role: "status", "aria-live": "off" }, h("span", { class: "trun-dot", "aria-hidden": "true" }), word, time);
  let since = 0, doing = "", i = Math.floor(Math.random() * IDLE_WORDS.length), shownAt = 0, timer = 0;
  const pick = () => (doing ? "Working" : IDLE_WORDS[i % IDLE_WORDS.length]);      // the job right above already names the running step: the tail does not say it a second time
  function tick() {
    if (!el.isConnected) { clearInterval(timer); timer = 0; return; }
    const now = Date.now();
    if (now - shownAt > 3200) { i++; shownAt = now; const w = pick() + "…"; if (word.textContent !== w) { word.classList.remove("in"); void word.offsetWidth; word.textContent = w; word.classList.add("in"); } }
    time.textContent = since ? secs(Math.max(0, now - since)) : "";
  }
  return {
    el,
    /** since: when the turn began (ms); step: the running call, if any, worded as on its job (plumbing like Poll counts as thinking). */
    set({ since: s, step }) {
      since = s || 0; const t = nowText(step) || "";
      if (t !== doing) { doing = t; shownAt = 0; }
      if (!timer) timer = setInterval(tick, 1000);
      tick();
    },
  };
}
