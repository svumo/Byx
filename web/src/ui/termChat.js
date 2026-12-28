// The transcript of a Claude terminal: the normalised stream (user and assistant messages, tool calls folded into activity cards,
// thinking, turn ends) drawn row by row. Each row has a stable key, so an update to one tool call
// redraws that part only and keeps the scroll position and whatever the person had expanded.
// Everything is built with DOM nodes, never innerHTML.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { renderMarkdown } from "../lib/markdown.js";
import { decisionLabel, hhmm, askView, sameEntry } from "../lib/termData.js";
import { activityCard, nowText, workOf } from "../lib/activityRows.js";
import { lightboxClick } from "./lightbox.js";
import { mediaSrc } from "../lib/transport.js";
import { stepDiff } from "../lib/diff.js";
export { stepDiff };

const DIFF_CLS = { "+": "tdiff-a", "-": "tdiff-d", " ": "tdiff-c" };
function diffEl(d, shortened) {
  return h("div", { class: "tdiff", role: "group", "aria-label": "Changes" + (d.file ? " to " + d.file : "") },
    d.file ? h("div", { class: "tdiff-h" }, d.file) : null,
    shortened ? h("div", { class: "tdiff-m" }, "Shortened: only the start of this change is shown") : null,
    ...d.lines.map((l) => h("div", { class: DIFF_CLS[l.t] || "tdiff-c" }, l.t + l.s)),
    d.more ? h("div", { class: "tdiff-m" }, d.more + " more line" + (d.more > 1 ? "s" : "")) : null);
}

function dur(ms) {
  if (ms < 10000) return (ms / 1000).toFixed(1) + "s";
  const s = Math.round(ms / 1000);      // rounded once, so no clock ever says "1m 60s"
  return s >= 3600 ? Math.floor(s / 3600) + "h " + Math.floor((s % 3600) / 60) + "m" : s >= 60 ? Math.floor(s / 60) + "m " + String(s % 60).padStart(2, "0") + "s" : s + "s";
}
const secs = (ms) => (ms == null ? "" : dur(Math.floor(ms / 1000) * 1000).replace(/\.\ds$/, "s"));      // a running clock counts whole seconds
const glyph = { failed: "x", running: "…", noresult: "–", stopped: "–", done: "✓" };

// One call, opened from its row. o: the item as the card sorted it ({ state, time, lines, name }).
function stepEl(s, o) {
  const dec = s.result && s.result.decision !== "once" ? decisionLabel(s.result.decision) : "";      // "allowed once" on every row was noise: only a denial or a session-wide allow is worth a tag
  const label = s.script ? "" : s.label;
  const d = h("details", { class: "tstep" + (o.state === "failed" ? " bad" : ""), dataset: { id: s.id } },
    h("summary", null,
      h("span", { class: "tglyph tglyph--" + (o.state === "failed" ? "error" : o.state), "aria-hidden": "true" }, glyph[o.state]), h("span", { class: "lbl" }, s.script ? "script" : s.name || "tool"), h("span", { class: "tlab" }, label || ""),
      dec ? h("span", { class: "tdec" + (s.result.decision === "denied" ? " tdec--no" : "") }, dec) : null,
      o.lines ? linesEl(o.lines) : null,
      o.note && o.state === "done" ? h("span", { class: "tact-note" }, o.note) : null,      // what the output itself states: "6 matches" on a search
      h("span", { class: "tact-t", "aria-live": "off" }, o.state === "noresult" ? "No result" : o.state === "stopped" ? "Stopped" : o.state === "running" ? secs(o.time) || "running" : o.time == null ? "" : dur(o.time))));
  const ask = s.name === "AskUserQuestion" ? askView(s) : null;       // Claude's own questions and plan read as text, the raw input stays one click away
  if (ask) d.append(h("div", { class: "task" }, ...ask.map((q) => h("div", { class: "task-q" },
    h("div", { class: "task-t" }, q.header ? h("span", { class: "qf-chip" }, q.header) : null, q.question),
    h("div", { class: "task-o" }, ...q.options.map((o) => h("span", { class: "task-opt" + (q.answer != null && q.answer.toLowerCase().includes(o.toLowerCase()) ? " on" : "") }, o))),
    q.answer != null ? h("div", { class: "task-a" }, "→ ", h("b", null, q.answer)) : h("div", { class: "tpend" }, "Waiting for your answer")))));
  if (s.name === "ExitPlanMode" && s.input && typeof s.input.plan === "string" && s.input.plan.trim()) d.append(h("details", { class: "tio", open: "" }, h("summary", null, "Plan"), h("pre", { class: "tplan" }, h("code", null, s.input.plan))));
  const diff = stepDiff(s.name, s.input);
  if (diff) d.append(diffEl(diff, s.truncated));
  const hasInput = s.input && typeof s.input === "object" && Object.keys(s.input).length;
  if (hasInput) d.append(h("details", { class: "tio" }, h("summary", null, "Input" + (s.truncated ? " (shortened)" : "")), h("pre", null, h("code", null, JSON.stringify(s.input, null, 2)))));
  if (s.result) {
    const bad = !!s.result.isError;
    d.append(h("details", { class: "tio" + (bad ? " bad" : "") }, h("summary", null, "Output" + (bad ? " · failed" : "") + (s.result.truncated ? " (shortened)" : "")),
      h("pre", null, h("code", null, s.result.text && s.result.text.trim() ? s.result.text : bad ? "(failed)" : "(no output)"))));
  } else if (o.state !== "done") d.append(h("div", { class: "tpend" }, o.state === "noresult" ? "No result" : "Waiting for the result"));
  return d;
}

const linesEl = (l) => h("span", { class: "tact-lines" }, h("span", { class: "tact-add" }, "+" + l.add), " ", h("span", { class: "tact-del" }, "−" + l.del));
const setText = (el, v) => { if (el.textContent !== v) el.textContent = v; };

/**
 * The activity card (lib/activityRows.js): a headline, then one <details> per kind of work. It is updated in place: the card and row nodes stay, a row is painted
 * only when its calls changed, and its items are built when it is first opened, so what the person opened, focused or scrolled stays.
 */
/** history: the card is drawn for work that was already there (a chat opened again, an earlier turn): rows that failed then stay closed. */
export function createActivityCard({ history = false } = {}) {
  const head = h("b", { class: "tact-head" }), sub = h("span", { class: "tact-sub", "aria-live": "off" }), side = h("span", { class: "tact-side" }), time = h("span", { class: "tact-t", "aria-live": "off" });      // the log is a live region: a ticking clock must not be read out every second
  const top = h("div", { class: "tact-top" }, h("span", { class: "tact-dot", "aria-hidden": "true" }), head, sub, side, time, h("span", { class: "tact-chev", "aria-hidden": "true" }, icon("chevron", 14)));
  const el = h("div", { class: "tact" }, top), rows = new Map();
  let ticking = false, first = true;
  // The headline is the parent of its rows: a card whose work is over folds to that one line, a tap opens it. Build choice: work that runs, and work that failed, is open by
  // itself; what the person chose for this card stays, and a card they opened a row in is one they are reading: it does not fold by itself either.
  // Without rows there is nothing to fold: the headline is then plain text, not a button. (The line the fold writes is not read out: the log is a live region.)
  let picked = null, shut = false, words = "", lastSub = "", any = false;
  const fold = () => {
    el.classList.toggle("tact--shut", shut); top.classList.toggle("tact-top--none", !any); setText(sub, lastSub || (shut ? words : ""));
    if (any) { top.setAttribute("role", "button"); top.setAttribute("tabindex", "0"); top.setAttribute("aria-expanded", String(!shut)); }
    else for (const a of ["role", "tabindex", "aria-expanded"]) top.removeAttribute(a);
  };
  const flip = () => { if (!any) return; picked = shut = !shut; fold(); };
  top.addEventListener("click", flip);
  top.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } });

  // The open items of one row: one element per call, replaced only when that call changed.
  function fill(rec) {
    let prev = null; const keep = new Set();
    for (const it of rec.row.items) {
      keep.add(it.id);
      let have = rec.items.get(it.id);
      if (!have || have.step !== it.step || have.state !== it.state) {
        const n = stepEl(it.step, it);
        if (have) {      // what was open and focused in the old one carries over
          const was = [have.el, ...have.el.querySelectorAll("details")], now = [n, ...n.querySelectorAll("details")];
          was.forEach((x, i) => { if (now[i] && x.hasAttribute("open")) now[i].setAttribute("open", ""); });
          const focused = have.el.contains(document.activeElement);
          have.el.replaceWith(n);
          if (focused) { const f = n.querySelector("summary"); if (f) f.focus(); }
        }
        have = { el: n, step: it.step, state: it.state }; rec.items.set(it.id, have);
      } else if (it.state === "running" && it.time != null) setText(have.el.querySelector("summary .tact-t"), secs(it.time));
      const want = prev ? prev.nextSibling : rec.box.firstChild;
      if (have.el !== want) rec.box.insertBefore(have.el, want);
      prev = have.el;
    }
    for (const [id, have] of rec.items) if (!keep.has(id)) { have.el.remove(); rec.items.delete(id); }
  }

  function makeRow(row) {
    const word = h("span", { class: "tact-word" }), names = h("span", { class: "tact-names" }), count = h("span", { class: "tact-count", "aria-live": "off" }), box = h("div", { class: "tact-items" });
    const sum = h("summary", null, icon("act-" + row.kind, 18), word, names, count);
    const d = h("details", { class: "tact-row tact-row--" + row.kind, dataset: { key: row.key } }, sum, box);
    sum.addEventListener("click", () => { if (picked == null) picked = false; });      // the person opened or closed a row: they are in this card, so it stays open (a row that opened by itself for a failure does not count)
    const rec = { el: d, word, names, count, box, items: new Map(), sig: null, row, built: false, failures: new Set() };
    d.addEventListener("toggle", () => { if (d.open && !rec.built) { rec.built = true; fill(rec); } });
    return rec;
  }

  function paint(rec, row, hiddenCount) {
    rec.row = row;
    const sig = [row.state, row.word, row.names, row.tally, hiddenCount, ...row.items.flatMap((i) => [i.step, i.state])];
    if (rec.sig && rec.sig.length === sig.length && sig.every((x, i) => x === rec.sig[i])) {
      if (row.state === "running" && row.time != null) setText(rec.count, secs(row.time) + (hiddenCount ? " · +" + hiddenCount + " subagent" : ""));
      if (rec.built) fill(rec);      // only the running clocks move
      return;
    }
    rec.sig = sig;
    rec.el.classList.toggle("bad", row.failed);
    setText(rec.word, row.word); setText(rec.names, row.names); rec.names.setAttribute("title", row.names);
    const extra = hiddenCount ? " · +" + hiddenCount + " subagent" : "";
    if (row.state === "running") setText(rec.count, (secs(row.time) || "") + extra);
    else if (row.lines) { clear(rec.count); if (row.failed) rec.count.append(row.tally + " failed · "); rec.count.append(linesEl(row.lines)); }
    else setText(rec.count, row.tally + extra);
    if (rec.built) fill(rec);
    // A row opens by itself once for each new failure, when it arrives while the chat is on screen. In history it stays closed (red, with its count): opening the chat
    // again must not open rows the person had closed.
    const fresh = row.items.filter((i) => i.state === "failed" && !rec.failures.has(i.id));
    if (fresh.length) { for (const i of fresh) rec.failures.add(i.id); if (!(history && first)) { rec.el.open = true; if (!rec.built) { rec.built = true; fill(rec); } } }
  }

  function update(e, { live = false, current = false, doing = null, now = Date.now() } = {}) {
    const card = activityCard(e.steps, { live, current, doing, now, hidden: new Set(e.hide || []) });
    const busy = !card && live && current, state = card ? card.state : busy ? "working" : "done";      // no card: only finished waiting calls, drawn for the count of subagent messages
    ticking = !!(card && card.ticking);
    if (el.getAttribute("data-state") !== state) { el.setAttribute("data-state", state); el.className = "tact tact--" + state; }
    setText(head, card ? card.headline : busy ? nowText(doing) || "Working" : "Finished"); lastSub = card ? card.sub : "";
    setText(time, !card || card.elapsed == null ? "" : card.ticking || card.elapsed >= 1000 ? secs(card.elapsed) : dur(card.elapsed));
    const list = card ? card.rows : [], agents = list.some((r) => r.key === "agent");
    setText(side, e.side && !agents ? "+" + e.side + " subagent" : "");
    if (e.side) side.setAttribute("title", e.side + " subagent message" + (e.side > 1 ? "s" : "") + " hidden");
    const keep = new Set(); let prev = top;
    for (const row of list) {
      keep.add(row.key);
      let rec = rows.get(row.key);
      if (!rec) { rec = makeRow(row); rows.set(row.key, rec); }
      paint(rec, row, row.key === "agent" ? e.side || 0 : 0);
      if (prev.nextSibling !== rec.el) el.insertBefore(rec.el, prev.nextSibling);
      prev = rec.el;
    }
    for (const [k, rec] of rows) if (!keep.has(k)) { rec.el.remove(); rows.delete(k); }
    words = list.map((r) => r.word).join(", "); any = list.length > 0; shut = !any ? false : picked != null ? picked : state === "done"; fold();
    first = false;
  }
  return { el, update, get ticking() { return ticking; }, get shut() { return shut; } };
}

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
      const first = e.text.trim().split("\n")[0].replace(/[*_#`>]/g, "").trim();
      return h("details", { class: "tthink" }, h("summary", null, h("span", { class: "tthink-l" }, "Thought"), h("span", { class: "tthink-p" }, first.length > 110 ? first.slice(0, 109) + "…" : first)), h("div", { class: "tthink-b" }, e.text));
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

/** opts.media: how a picture is fetched (lib/net.js mediaSrc: this computer's engine, or a Linked Server for a chat there). */
export function createTermLog({ media = mediaSrc } = {}) {
  const el = h("div", { class: "log tlog", role: "log", "aria-label": "Transcript", "aria-live": "polite" });
  const rows = new Map();
  let tail = null, pinned = true, timer = 0;
  el.addEventListener("scroll", () => { pinned = el.scrollHeight - el.scrollTop - el.clientHeight < 160; }, { passive: true });
  const stopClock = () => { if (timer) clearInterval(timer); timer = 0; };
  // One clock per log for the cards' live times: it runs only while something runs, and stops when the log leaves the page.
  function tick() {
    if (!el.isConnected) return stopClock();
    let any = false;
    for (const r of rows.values()) if (r.card && r.card.ticking) { r.card.update(r.e, r.at); any = true; }
    if (!any) stopClock();
  }

  return {
    el,
    /** entries: from buildTimeline. tailEl: node kept last (the "Running on ..." line) or null. live: the chat is running. */
    sync(entries, tailEl, { live = false } = {}) {
      const fresh = rows.size === 0;      // the first cards of a chat that was just opened: history, as are cards of turns that are over
      const stick = pinned; const keep = new Set(); let prev = null, dirty = false, current = "", turn = entries.length;
      while (turn > 0 && !(entries[turn - 1].kind === "user" && !entries[turn - 1].midTurn && !entries[turn - 1].waiting) && entries[turn - 1].kind !== "turn") turn--;      // where this turn begins: a call an earlier one left without a result is not running, even when the chat is
      for (let i = entries.length - 1; i >= 0; i--) { const k = entries[i].kind; if (k === "shots" || k === "note" || entries[i].waiting) continue; if (k === "tools") current = entries[i].key; break; }      // the card the chat is working in: nothing came after it
      const doing = live ? workOf(entries.slice(turn).flatMap((e) => (e.kind === "tools" ? e.steps : []))) : null;
      for (const [i, e] of entries.entries()) {
        keep.add(e.key);
        let r = rows.get(e.key);
        if (e.kind === "tools") {
          const at = { live: live && i >= turn, current: e.key === current, doing: e.key === current ? doing : null };
          if (!r) { r = { e, at, card: createActivityCard({ history: fresh || !at.live }) }; r.el = r.card.el; r.card.update(e, at); rows.set(e.key, r); dirty = true; }
          else if (!sameEntry(r.e, e) || r.at.live !== at.live || r.at.current !== at.current || r.at.doing !== at.doing) {
            // A card above what the person reads folds by itself (its work ended): the rows under it would jump up. The view keeps its place: the scroll moves by how far the
            // card's bottom edge really moved. Measured, not worked out from the heights: a browser with scroll anchoring (Chrome) has already kept the place for a card that
            // is wholly above the view, so the edge did not move and nothing is added a second time; one without it (Safari) gets the whole height.
            const box = !stick && !r.card.shut ? r.el.getBoundingClientRect() : null, above = box && box.top < el.getBoundingClientRect().top;
            r.e = e; r.at = at; r.card.update(e, at); dirty = true;
            if (above && r.card.shut) el.scrollTop += r.el.getBoundingClientRect().bottom - box.bottom;
          }
          else r.e = e;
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
      if (!timer && [...rows.values()].some((r) => r.card && r.card.ticking)) timer = setInterval(tick, 1000);
      else if (timer && ![...rows.values()].some((r) => r.card && r.card.ticking)) stopClock();
      if (stick && dirty) el.scrollTop = el.scrollHeight;      // only when something changed: setting scrollTop forces a layout of the whole transcript
    },
    reset() { stopClock(); el.textContent = ""; rows.clear(); tail = null; pinned = true; },
    scrollEnd() { el.scrollTop = el.scrollHeight; pinned = true; },
  };
}

// The live line at the end of a running transcript: a pulsing green dot, a word that changes every few seconds (or what the running tool is doing),
// and how long the turn has run. One element, updated in place by its own timer, which stops when the line leaves the page.
const IDLE_WORDS = ["Thinking", "Working", "Pondering", "Tinkering", "Mulling it over", "Piecing it together", "Cooking", "Figuring it out"];
export function createRunTail() {
  const word = h("span", { class: "trun-w" }), time = h("span", { class: "trun-t" });
  const el = h("div", { class: "trun", role: "status", "aria-live": "off" }, h("span", { class: "trun-dot", "aria-hidden": "true" }), word, time);
  let since = 0, doing = "", i = Math.floor(Math.random() * IDLE_WORDS.length), shownAt = 0, timer = 0;
  const pick = () => (doing ? "Working" : IDLE_WORDS[i % IDLE_WORDS.length]);      // the card right above already names the running step: the tail does not say it a second time
  function tick() {
    if (!el.isConnected) { clearInterval(timer); timer = 0; return; }
    const now = Date.now();
    if (now - shownAt > 3200) { i++; shownAt = now; const w = pick() + "…"; if (word.textContent !== w) { word.classList.remove("in"); void word.offsetWidth; word.textContent = w; word.classList.add("in"); } }
    time.textContent = since ? secs(Math.max(0, now - since)) : "";
  }
  return {
    el,
    /** since: when the turn began (ms); step: the running call, if any, worded as on the card (plumbing like Poll counts as thinking). */
    set({ since: s, step }) {
      since = s || 0; const t = nowText(step) || "";
      if (t !== doing) { doing = t; shownAt = 0; }
      if (!timer) timer = setInterval(tick, 1000);
      tick();
    },
  };
}
