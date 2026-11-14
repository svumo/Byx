const ICONS = {
  menu: '<path d="M4 7h16M4 12h16M4 17h10"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  send: '<path d="M12 19V5M5.5 11.5L12 5l6.5 6.5"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor" stroke="none"/>',
  clip: '<path d="M20 11l-8 8a5 5 0 0 1-7-7l8.5-8.5a3.3 3.3 0 0 1 4.7 4.7L9.5 16.5a1.7 1.7 0 0 1-2.4-2.4L15 6.2"/>',
  chat: '<path d="M20.5 12a8 8 0 0 1-11.6 7.1L4 20l1.1-4.4A8 8 0 1 1 20.5 12z"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2H9l2 2h7.5a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.5H15"/>',
  term: '<rect x="3.5" y="4.5" width="17" height="12" rx="2"/><path d="M8 20h8M12 16.5V20"/>',
  dot: '<circle cx="12" cy="12" r="4.5" fill="currentColor" stroke="none"/>',
  x: '<path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/>',
  server: '<rect x="3.5" y="4" width="17" height="6.5" rx="2"/><rect x="3.5" y="13.5" width="17" height="6.5" rx="2"/><path d="M7 7.3h.01M7 16.8h.01"/>',
  power: '<path d="M12 4v7"/><path d="M7.2 6.8a7 7 0 1 0 9.6 0"/>',
  archive: '<rect x="3.5" y="4" width="17" height="4" rx="1"/><path d="M5.5 8v9a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2V8"/><path d="M10 12h4"/>',
  mvfolder: '<path d="M3.5 7.5a2 2 0 0 1 2-2H9l2 2h7.5a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/><path d="M9.5 14.5h5M13 12.5l2 2-2 2"/>',
  camera: '<path d="M4 9a2 2 0 0 1 2-2h1.3l1-1.6a1 1 0 0 1 .9-.4h5.6a1 1 0 0 1 .9.4l1 1.6H18a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2z"/><circle cx="12" cy="13" r="3.2"/>',
  image: '<rect x="3.5" y="5" width="17" height="14" rx="2.5"/><circle cx="9" cy="10" r="1.5"/><path d="M4 17.5l4.5-4.5 3 3 4-4 4.5 4.5"/>',
  doc: '<path d="M7 3.5h7l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 19V5a1.5 1.5 0 0 1 1.5-1.5z"/><path d="M14 3.5V8h4.5"/>'
};
function ico(name, size) {
  const n = document.createElement("span"); n.className = "ico";
  n.innerHTML = '<svg width="' + (size || 20) + '" height="' + (size || 20) + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round">' + (ICONS[name] || "") + '</svg>';
  return n;
}
window.onerror=function(m,s,l){var e=document.getElementById("sub");if(e){e.textContent="JS error: "+m+" line "+l;e.style.color="var(--status-error)"}};
let saved = [], archived = [], wantOpen = false, folders = {}, tab = "chat";
// Survive the update reload: remember whether we were on an unsent new-chat draft and its text.
let draft = false, drafts = {}; try { drafts = JSON.parse(localStorage.getItem("drafts") || "{}"); } catch {}
const setDraftFlag = (v) => { try { localStorage.setItem("draftFlag", v ? "1" : "0"); } catch {} };
applyTheme();
const verMeta = document.querySelector('meta[name="ver"]');
let myVer = verMeta ? verMeta.content : null;
let lastTyped = 0;
async function chkVer() {
  try { const r = await fetch("/ver", { cache: "no-store" }); const v = (await r.text()).trim(); if (myVer && v && v !== myVer) scheduleReload(); } catch {}
}
// Never yank the page out from under the user: reload only when no session is running and
// they have not typed for 10s. chkVer's interval re-checks every 5s until it can fire.
let reloadPending = false;
function scheduleReload() {
  if (reloadPending) return; reloadPending = true;
  const tryNow = () => {
    if (sessions.some((s) => s.running) || Date.now() - lastTyped < 10000) return; // retried by interval
    reloadPending = false; hardReload();
  };
  setTimeout(tryNow, 300);
  setInterval(tryNow, 5000);
}
document.addEventListener("visibilitychange", () => { if (!document.hidden) chkVer(); });
window.addEventListener("pageshow", chkVer); window.addEventListener("focus", chkVer);
setInterval(chkVer, 5000);
async function hardReload() { try { for (const k of await caches.keys()) await caches.delete(k); } catch {} location.reload(); }
document.addEventListener("visibilitychange", () => { if (!document.hidden && ws && ws.readyState !== 1) { try { ws.close(); } catch {} } });
// Keep the layout glued to the real visible area: full screen when the keyboard is closed, shrunk to the keyboard-free area when open.
(function () {
  const vv = window.visualViewport, root = document.documentElement;
  function fit() {
    const full = Math.max(screen.height, window.innerHeight);
    const kb = vv && vv.height < window.innerHeight - 120;
    document.body.classList.toggle("kb", !!kb);
    root.style.setProperty("--h", kb ? vv.height + "px" : "100lvh");
    root.style.setProperty("--t", kb ? vv.offsetTop + "px" : "0px");
    if (!kb) window.scrollTo(0, 0);
    if (kb) { const l = document.getElementById("log"); if (l) l.scrollTop = l.scrollHeight; }
  }
  if (vv) { vv.addEventListener("resize", fit); vv.addEventListener("scroll", fit); }
  window.addEventListener("orientationchange", () => setTimeout(fit, 300));
  window.addEventListener("focusout", () => setTimeout(fit, 100));
  window.addEventListener("focusin", () => { setTimeout(fit, 50); setTimeout(fit, 300); setTimeout(fit, 600); });
  fit();
})();
let ws, cur = null, sessions = [], live = null, cmds = {}, globalCmds = [], models = [], autoMade = false, PROJECTS = [];
const $ = (id) => document.getElementById(id), log = $("log");
const tx = (o) => ws && ws.readyState === 1 && ws.send(JSON.stringify(o));
const el = (tag, props = {}, text) => { const e = document.createElement(tag); Object.assign(e, props); if (text != null) e.textContent = text; return e; };
const cs = () => sessions.find((s) => s.id === cur);

function conn() {
  ws = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/ws");
  ws.onclose = () => { $("sub").textContent = "reconnecting…"; $("sub").className = "";
    // If the second-factor cookie expired, the socket is refused: send the page to the unlock screen instead of retrying forever.
    fetch("/api/stepup", { credentials: "same-origin", cache: "no-store" }).then((r) => r.json()).then((j) => { if (j && j.enabled && !j.unlocked) location.reload(); }).catch(() => {});
    setTimeout(conn, 1500); };
  ws.onopen = () => { tx({ type: "saved" }); if (cur) tx({ type: "open", id: cur }); if (window.wfHook) wfHook.open(); };
  ws.onmessage = (e) => {
    const m = JSON.parse(e.data);
    if (m.type === "ver") { if (myVer === null) myVer = m.v; else if (m.v !== myVer) { $("sub").textContent = "updating…"; scheduleReload(); } return; }
    if (typeof m.type === "string" && m.type.startsWith("wf_")) { if (window.wfHook) wfHook.msg(m); return; }
    if (m.type === "sessions") {
      sessions = m.sessions; folders = m.folders || folders;
      if (!sessions.length && !autoMade) { autoMade = true; tx({ type: "resume_latest" }); }
      if (!cur && !draft && sessions[0]) {
        // Prefer the chat the user actually had open (survives reloads); only then a live
        // terminal session, then anything. Matching by file too, since ids change on server restart.
        let last = null; try { last = localStorage.getItem("lastChat"); } catch {}
        const remembered = last && (sessions.find((s) => s.id === last) || sessions.find((s) => s.file && s.file === last));
        open((remembered || sessions.find((x) => x.term && x.running) || sessions.find((x) => x.term) || sessions[0]).id);
      }
      return head();
    }
    if (m.type === "saved") { saved = m.saved; archived = m.archived || []; return drawer(); }
    if (m.type === "created") { if (wantOpen) { wantOpen = false; open(m.id); } return; }
    if (m.type === "models") { if (m.id === cur) { models = m.models; pickModel(); } return; }
    if (m.type === "error" && !m.id) return note("err", m.error);
    if (m.type === "commands" && m.id === "*") { globalCmds = m.commands || []; return; }
    if (m.id !== cur) return;
    if (m.type === "snapshot") { clear(); m.messages.forEach(add); if (m.streaming) delta(m.streaming); cmds[cur] = m.commands || []; m.ui.forEach(dialog); log.scrollTop = log.scrollHeight; } // a freshly opened chat always starts at the bottom
    else if (m.type === "msg") { if (m.message.role === "assistant" && live) { live.row.remove(); live = null; } add(m.message); }
    else if (m.type === "delta") delta(m.delta);
    else if (m.type === "delta") delta(m.delta);
    else if (m.type === "think") thinkAppend(m.delta);
    else if (m.type === "tool_start") toolStep(m.callId, m.name, m.args);
    else if (m.type === "tool") { toolDone(m); if (cur && Date.now() - (lastUsageReq || 0) > 4000) { lastUsageReq = Date.now(); tx({ type: "usage", id: cur }); } }
    else if (m.type === "notify") note(m.level === "error" ? "err" : "", m.message);
    else if (m.type === "error") note("err", m.error);
    else if (m.type === "ui") dialog(m.req);
    else if (m.type === "ui_done") hideDlg();
    else if (m.type === "commands") cmds[m.id] = m.commands;
    else if (m.type === "usage") { usage = m; rings(); }
  };
}

function clear() { log.textContent = ""; live = null; toolSteps.clear(); think.text = ""; think.el = null; if (!cur) log.appendChild(el("div", { id: "empty" }, "")); const e = $("empty"); if (e) { e.appendChild(el("b", {}, "Starting a session…")); e.appendChild(document.createTextNode("Open the menu to manage sessions")); } }
function head() {
  const s = cs();
  $("t").placeholder = !s && draft ? "How can I help you today?" : "Reply";
  $("name").textContent = s ? s.name : draft ? "New chat" : "Pi";
  $("sub").textContent = !s ? (draft ? "type your first message" : sessions.length ? "select a session" : "starting…") : !s.alive ? "disconnected – waiting…" : s.running ? "working…" : (s.model ? shortModel(s.model) : "ready") + (s.thinking ? " · " + s.thinking : "");
  $("sub").className = s && s.running ? "run" : "";
  $("sub").onclick = s && s.running ? showThink : null;
  $("sub").title = s && s.running ? "Tap to see thinking" : "";
  if (tab !== "chat") { $("name").textContent = TT[tab]; $("sub").textContent = ""; }
  for (const x of sessions) {
    const r = !!(x.alive && x.running);
    if (wasRun[x.id] && !r && x.id === cur) { const w = $("work"); if (w) w.remove(); log.appendChild(el("div", { className: "done" }, "Done")); tx({ type: "usage", id: cur }); }
    if (!wasRun[x.id] && r && x.id === cur) { think.text = ""; if (think.el) think.el.textContent = ""; }
    wasRun[x.id] = r;
  }
  scroll();
  const st = $("stat"); st.textContent = "";
  if (s && s.alive) {
    const chip = (t, cls, f) => st.appendChild(el("button", { className: "sc " + (cls || ""), onclick: f }, t));
    chip(s.model ? shortModel(s.model) : "model", "", () => tx({ type: "models", id: cur }));
    chip("thinking · " + (s.thinking || "–"), "", () => choose("Thinking", ["off", "minimal", "low", "medium", "high", "xhigh"], (v) => tx({ type: "set_thinking", id: cur, level: v })));
    if (!s.term) chip(s.mode === "plan" ? "plan" : "agent", s.mode === "plan" ? "pl" : "ag", () => choose("Mode", ["Agent (full tools)", "Plan (read-only)"], (v) => { const want = v.indexOf("Plan") >= 0 ? "plan" : "agent"; if (want !== (s.mode || "agent")) tx({ type: "send", id: cur, message: "/" + want }); }));
  }
  const g = $("go"); g.className = s && s.running ? "stop" : ""; g.textContent = ""; g.appendChild(ico(s && s.running ? "stop" : "send", 22));
  const f = $("fup"); f.style.display = s && s.running ? "flex" : "none"; f.disabled = !$("t").value.trim(); f.textContent = ""; f.appendChild(ico("send", 20));
  const ca = $("cacc"); if (ca) { ca.textContent = ""; ca.className = s && s.acc === "glm" ? "glm" : ""; if (s && s.alive && s.acc) ca.appendChild(el("b", {}, s.acc)); }
  const cm = $("cmod"); if (cm) cm.textContent =s && s.alive ? (s.model ? shortModel(s.model) : "model") + (s.thinking ? " " + s.thinking : "") : "";
  drawer();
}
function saveDrafts() { try { const keep = {}; for (const k of Object.keys(drafts)) if (drafts[k]) keep[k] = drafts[k]; localStorage.setItem("drafts", JSON.stringify(keep)); } catch {} }
function swapDraft(to) { const t = $("t"); drafts[cur || "__new"] = t.value; t.value = drafts[to] || ""; saveDrafts(); $("sug").textContent = ""; grow(); }
function open(id) { if (tab !== "chat") setTab("chat"); if (id !== cur || draft) swapDraft(id); draft = false; document.body.classList.remove("draft"); setDraftFlag(false); cur = id; try { localStorage.setItem("lastChat", id); } catch {} usage = null; rings(); tx({ type: "usage", id }); clear(); tx({ type: "open", id }); head(); closeDrawer(); }
function scroll() {
  const s = cs(); let w = $("work");
  // Only follow the stream when the user is already at (or near) the bottom; never drag
  // them back down if they scrolled up to read while the agent is working.
  const near = log.scrollHeight - log.scrollTop - log.clientHeight < 90;
  if (s && s.alive && s.running) {
    if (!w) { w = el("div", { id: "work" }, "Working"); for (let i = 0; i < 3; i++) w.appendChild(el("span", { className: "dd" }, ".")); }
    log.appendChild(w);
  } else if (w) w.remove();
  if (near) log.scrollTop = log.scrollHeight;
}
const wasRun = {};
const toolSteps = new Map();

// ---- rendering
function inline(p, text) {
  text.split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).forEach((t) => {
    if (t.startsWith("`") && t.endsWith("`") && t.length > 2) p.appendChild(el("code", {}, t.slice(1, -1)));
    else if (t.startsWith("**") && t.endsWith("**") && t.length > 4) p.appendChild(el("b", {}, t.slice(2, -2)));
    else p.appendChild(document.createTextNode(t));
  });
}
function md(box, text) {
  box.textContent = "";
  text.split(/```/).forEach((part, i) => {
    if (i % 2) { const nl = part.indexOf("\n"); const code = nl >= 0 ? part.slice(nl + 1) : part; box.appendChild(el("pre", {}, "")).appendChild(el("code", {}, code.replace(/\n$/, ""))); }
    else part.split(/\n{2,}/).forEach((para) => {
      if (!para.trim()) return;
      const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
      const isSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
      const lines = para.trim().split("\n"); let buf = [];
      const flush = () => { if (buf.length) { const p = el("p"); inline(p, buf.join("\n")); box.appendChild(p); buf = []; } };
      for (let k = 0; k < lines.length;) {
        if (isRow(lines[k]) && k + 1 < lines.length && isSep(lines[k + 1])) {
          flush();
          let e = k + 2; while (e < lines.length && isRow(lines[e])) e++;
          const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
          const wrap = el("div", { className: "tw" }), tb = el("table"), th = el("thead"), tr0 = el("tr");
          cells(lines[k]).forEach((c) => { const x = el("th"); inline(x, c); tr0.appendChild(x); }); th.appendChild(tr0); tb.appendChild(th);
          const body = el("tbody");
          for (let r = k + 2; r < e; r++) { const tr = el("tr"); cells(lines[r]).forEach((c) => { const x = el("td"); inline(x, c); tr.appendChild(x); }); body.appendChild(tr); }
          tb.appendChild(body); wrap.appendChild(tb); box.appendChild(wrap); k = e;
        } else buf.push(lines[k++]);
      }
      flush();
    });
  });
}
function bubble(kind) {
  const e = $("empty"); if (e) e.remove();
  const row = el("div", { className: "row " + kind }), b = el("div", { className: "bub" }); row.appendChild(b); log.appendChild(row); return { row, b };
}
function lastBlock() { let l = log.lastElementChild; if (l && l.id === "work") l = l.previousElementSibling; return l; }
function toolGroup() {
  let g = lastBlock();
  if (!(g && g.classList.contains("tools"))) { g = el("details", { className: "tools" }); g.n = 0; g.appendChild(el("summary")); log.appendChild(g); }
  if (!g.n) g.n = 0;
  return g;
}
const argLabel = (a) => {
  if (a == null) return "";
  if (typeof a === "string") return a.slice(0, 70);
  const s = a.command || a.path || a.file_path || a.pattern || a.query || a.url || (Object.keys(a).length ? JSON.stringify(a) : "");
  return String(s).slice(0, 70);
};
function toolStep(callId, name, args) {
  const e = $("empty"); if (e) e.remove();
  if (callId && toolSteps.has(callId)) return toolSteps.get(callId);
  const g = toolGroup(); g.n++; g.firstChild.textContent = g.n + " step" + (g.n > 1 ? "s" : "");
  const d = el("details", { className: "tstep" });
  const sm = el("summary");
  sm.appendChild(el("span", { className: "lbl" }, name));
  const lab = argLabel(args); if (lab) sm.appendChild(document.createTextNode(" · " + lab));
  d.appendChild(sm);
  if (args != null && (typeof args === "string" || Object.keys(args).length)) {
    const io = el("details", { className: "tio" }); io.appendChild(el("summary", {}, "Input"));
    const pre = el("pre"); pre.appendChild(el("code", {}, typeof args === "string" ? args : JSON.stringify(args, null, 2)));
    io.appendChild(pre); d.appendChild(io);
  }
  g.appendChild(d);
  if (callId) toolSteps.set(callId, d);
  scroll();
  return d;
}
function toolOut(step, text, bad, ms) {
  if (!step || step.done) return;
  step.done = true;
  const dur = ms != null ? (ms >= 1000 ? (ms / 1000).toFixed(1) + "s" : ms + "ms") : null;
  const io = el("details", { className: "tio" + (bad ? " bad" : "") });
  io.appendChild(el("summary", {}, "Output" + (dur ? " · " + dur : "") + (bad ? " · failed" : "")));
  const pre = el("pre"); pre.appendChild(el("code", {}, text && text.trim() ? text : bad ? "(failed)" : "(no output)"));
  io.appendChild(pre);
  step.appendChild(io);
  if (bad) step.classList.add("bad");
}
function toolDone(m) {
  const e = $("empty"); if (e) e.remove();
  let step = m.callId ? toolSteps.get(m.callId) : null;
  if (!step) step = toolStep(m.callId, m.name, null);
  toolOut(step, m.output || "", !!m.isError, m.durationMs);
  scroll();
}
// Live thinking stream: shown in a sheet when the user taps the "working…" status.
let think = { text: "", el: null };
function thinkAppend(d) {
  if (!d) return;
  think.text = (think.text + d).slice(-12000);
  const u = $("sub"); if (u && u.classList.contains("run")) u.textContent = "thinking…";
  if (think.el) { think.el.textContent = think.text; const b = $("dbody"); if (b) b.scrollTop = b.scrollHeight; }
}
function showThink() {
  const pre = el("pre", { className: "think" }, think.text || "(nothing yet, the model is still working)");
  think.el = pre;
  showDlg([el("h3", {}, "Thinking"), pre, el("button", { className: "p", onclick: hideDlg }, "Close")]);
}
function note(c, t) { const e = $("empty"); if (e) e.remove(); log.appendChild(el("div", { className: "note " + c }, t)); scroll(); }
function add(m) {
  if (m.role === "user") { const x = bubble("u"); if (typeof m.content === "string") x.b.textContent = m.content; else m.content.forEach((b) => { if (b.type === "image" && b.data) { const im = el("img"); im.src = "data:" + (b.mimeType || "image/jpeg") + ";base64," + b.data; x.b.appendChild(im); } else if (b.text) x.b.appendChild(document.createTextNode(b.text)); }); }
  else if (m.role === "assistant") for (const b of m.content) {
    if (b.type === "text" && b.text.trim()) md(bubble("a").b, b.text);
    else if (b.type === "toolCall") toolStep(b.id, b.name, b.arguments);
  }
  else if (m.role === "toolResult") {
    const txt = (Array.isArray(m.content) ? m.content : []).map((b) => b && b.text ? b.text : "").join("\n");
    toolOut(toolSteps.get(m.toolCallId), txt, !!m.isError);
  }
  scroll();
}
function delta(t) { const u = $("sub"); if (u && u.classList.contains("run")) u.textContent = "working…"; if (!live) { live = bubble("a"); live.raw = ""; } live.raw += t; md(live.b, live.raw); scroll(); }

// ---- sheets
let dlgCancel = null;
// On a desktop (wide window + mouse) pickers open as a small popover under the button that was clicked; on a phone they stay bottom sheets.
const DESK = window.matchMedia("(min-width:900px) and (hover:hover) and (pointer:fine)");
let lastTrig = null;
document.addEventListener("click", (e) => { const t = e.target && e.target.closest ? e.target.closest("button,summary,[role=button],a,.chip") : null; lastTrig = t ? { el: t, at: Date.now() } : null; }, true);
const trigEl = (maxAge) => lastTrig && Date.now() - lastTrig.at < (maxAge || 1000) && document.contains(lastTrig.el) ? lastTrig.el : null;
function popPlace(box, anchor) {                       // under the anchor if it fits, else above; shifted left so it never leaves the window
  const r = anchor.getBoundingClientRect(), m = 8, gap = 6;
  box.style.visibility = "hidden"; box.style.left = "0px"; box.style.top = "0px"; box.style.maxHeight = (innerHeight - 2 * m) + "px"; box.style.minWidth = Math.min(Math.max(r.width, 220), innerWidth - 2 * m) + "px";
  const bw = box.offsetWidth, bh = box.offsetHeight, below = innerHeight - r.bottom - m - gap, above = r.top - m - gap;
  const up = bh > below && above > below, avail = Math.max(140, up ? above : below), h = Math.min(bh, avail);
  box.style.maxHeight = avail + "px";
  box.style.left = Math.max(m, r.left + bw > innerWidth - m ? r.right - bw : r.left) + "px";
  box.style.top = (up ? r.top - gap - h : r.bottom + gap) + "px"; box.style.visibility = "";
}
function showDlg(nodes, cancel, o) {
  const b = $("dbody"), d = $("dlg"); b.textContent = ""; nodes.forEach((n) => b.appendChild(n)); d.classList.remove("pop"); b.removeAttribute("style");
  d.style.display = "flex"; dlgCancel = cancel || null;
  const a = o && o.anchor && DESK.matches ? trigEl(o.age) : null;
  if (a) { d.classList.add("pop"); popPlace(b, a); const f = b.querySelector("button"); if (f) f.focus({ preventScroll: true }); }
}
function hideDlg() { const d = $("dlg"); d.style.display = "none"; d.classList.remove("pop"); dlgCancel = null; think.el = null; }
$("dlg").onclick = (e) => { if (e.target.id === "dlg") { const c = dlgCancel; hideDlg(); if (c) c(); } };
document.addEventListener("keydown", (e) => {
  const d = $("dlg"), sh = $("sheetWrap");
  if (e.key === "Escape") { if (d.style.display === "flex") { const c = dlgCancel; hideDlg(); if (c) c(); e.preventDefault(); } else if (sh.classList.contains("on")) { sh.classList.remove("on", "pop"); $("sheet").removeAttribute("style"); } }
  else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && d.style.display === "flex" && d.classList.contains("pop")) {
    const bs = [...$("dbody").querySelectorAll("button")], i = bs.indexOf(document.activeElement); if (!bs.length) return;
    bs[(i + (e.key === "ArrowDown" ? 1 : -1) + bs.length) % bs.length].focus(); e.preventDefault();
  }
});
window.addEventListener("resize", () => { const d = $("dlg"); if (d.classList.contains("pop")) hideDlg(); });
function choose(title, opts, cb) {
  showDlg([el("h3", {}, title), ...opts.map((o) => el("button", { onclick: () => { hideDlg(); cb(o); } }, o))], null, { anchor: true });
}
const CLAUDE_NAMES = { sonnet: "Sonnet 5.5", fable: "Fable 5.1", opus: "Opus 5.5", haiku: "Haiku" };
const PROVIDER_NAMES = { "pi-claude-code-provider": "Claude Code", zai: "Z.ai" };
const DEFAULT_THINK = { "pi-claude-code-provider/sonnet": "medium", "pi-claude-code-provider/fable": "medium", "pi-claude-code-provider/opus": "medium", "pi-claude-code-provider/haiku": "auto", "zai/glm-4.7": "thinking on", "zai/glm-5-turbo": "thinking on", "zai/glm-5.2": "thinking on", "zai/glm-5.2-highspeed": "thinking on", "zai/glm-5.3": "thinking on", "zai/glm-5.3-flash": "thinking on", "zai/glm-5.3-highspeed": "thinking on" };
function modelLabel(m) {
  const id = String(m.id || m.name || "");
  if (m.provider === "pi-claude-code-provider" && CLAUDE_NAMES[id]) return CLAUDE_NAMES[id];
  return id.split("-").map((w) => /^glm$/i.test(w) ? "GLM" : w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}
function shortModel(n) {
  const k = String(n).replace(/^Claude Code /i, "").toLowerCase();
  return CLAUDE_NAMES[k] || n;
}
function pickModel() {
  showDlg([el("h3", {}, "Model"), ...models.map((m) => {
    const b = el("button", { onclick: () => { hideDlg(); tx({ type: "set_model", id: cur, provider: m.provider, modelId: m.id }); } });
    const dt = DEFAULT_THINK[(m.provider||"")+"/"+m.id]; const t = el("b", {}, modelLabel(m) + (dt ? " (" + dt + ")" : "")); t.style.display = "block";
    const s = el("small", {}, PROVIDER_NAMES[m.provider] || m.provider || ""); s.style.cssText = "display:block;opacity:.6;font-size:12px;margin-top:2px";
    b.style.textAlign = "left"; b.appendChild(t); b.appendChild(s); return b;
  })], null, { anchor: true, age: 8000 });          // the model list arrives from the server after the click
}
function dialog(r) {
  const reply = (o) => { hideDlg(); tx({ type: "ui_response", id: cur, uiId: r.id, ...o }); };
  const cancel = () => reply({ cancelled: true });
  const title = el("h3", {}, r.title || "");
  if (r.method === "select") showDlg([title, ...r.options.map((o) => el("button", { onclick: () => reply({ value: o }) }, o))], cancel);
  else if (r.method === "confirm") showDlg([title, el("div", {}, r.message || ""), el("button", { className: "p", onclick: () => reply({ confirmed: true }) }, "Yes"), el("button", { onclick: () => reply({ confirmed: false }) }, "No")], cancel);
  else { const i = el(r.method === "editor" ? "textarea" : "input", { value: r.prefill || "", placeholder: r.placeholder || "" }); if (r.method === "editor") i.rows = 8;
    showDlg([title, i, el("button", { className: "p", onclick: () => reply({ value: i.value }) }, "OK")], cancel); }
}

// ---- drawer & menu
const fOrderG = new Map(); let fMinG = 0;
const order = new Map(); let minIdx = 0, seeded = false;
const TT = { recents: "Recents", projects: "Projects", settings: "Settings" };
function applyTheme() {
  const p = localStorage.getItem("theme") || "auto"; // a stored choice wins; a new visitor follows the OS (same logic as design/theme.js, which runs before first paint)
  const t = p === "auto" ? (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light") : p;
  document.documentElement.dataset.theme = t;
  const m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = getComputedStyle(document.documentElement).getPropertyValue("--bg-canvas").trim();
}
function pinsGet() { try { return JSON.parse(localStorage.getItem("pins") || "[]"); } catch (e) { return []; } }
function pinToggle(k) { const p = pinsGet(), n = p.indexOf(k); if (n >= 0) p.splice(n, 1); else p.unshift(k); localStorage.setItem("pins", JSON.stringify(p)); drawer(); }
function chatItems() {
  const liveFiles = new Set(sessions.filter((s) => s.file).map((s) => s.file));
  const items = [
    ...sessions.map((s) => ({ key: s.file || "live:" + s.id, live: s })),
    ...saved.filter((v) => !liveFiles.has(v.file)).map((v) => ({ key: v.file, saved: v })),
  ];
  if (!seeded && saved.length) { seeded = true; items.slice().sort((x, y) => ((y.saved ? y.saved.mtime : Infinity) - (x.saved ? x.saved.mtime : Infinity))).forEach((it) => order.set(it.key, order.size)); }
  items.forEach((it) => { if (!order.has(it.key)) order.set(it.key, --minIdx); });
  items.sort((x, y) => order.get(x.key) - order.get(y.key));
  return items;
}
const itemName = (it) => (it.live ? it.live.name : it.saved.name) || "Chat";
function rowMenu(it) {
  const pinned = pinsGet().includes(it.key);
  choose(itemName(it), [pinned ? "Unpin" : "Pin", "Move to folder…"], (o) => { if (o.indexOf("Move") < 0) pinToggle(it.key); else moveTo(it.key); });
}
function mkRow(it) {
  const w = el("div", { className: "rw2" }), s = it.live;
  const b = el("button", { className: "r2" + (s && s.id === cur ? " on" : "") + (s && !s.alive ? " dead" : ""), onclick: () => { if (s) open(s.id); else { wantOpen = true; tx({ type: "resume", file: it.saved.file }); } } }, "");
  const ic = el("span", { className: "ic2" + (s && s.running ? " run" : "") }, ""); ic.appendChild(ico(s && s.running ? "dot" : s && s.term ? "term" : "chat", 20)); b.appendChild(ic);
  const t = el("span", { className: "tx2" }); t.appendChild(el("span", { className: "nm" }, itemName(it)));
  if (it.saved) t.appendChild(el("small", {}, new Date(it.saved.mtime).toLocaleString([], { dateStyle: "short", timeStyle: "short" })));
  b.appendChild(t); w.appendChild(b);
  // Inline actions: kill (live only, two-tap confirm), archive, move.
  const acts = el("div", { className: "acts" });
  const actBtn = (iconName, title, fn) => {
    const a = el("button", { className: "abtn", title, onclick: (e) => { e.stopPropagation(); fn(e); } }); a.appendChild(ico(iconName, 17)); return a;
  };
  if (s && s.alive && !s.term) {
    const kb = actBtn("power", "Kill server", (e) => {
      const a = e.currentTarget; let armed = kb.armed;
      if (!armed) { kb.armed = true; a.className = "abtn arm"; a.title = "Confirm kill"; kb.t = setTimeout(() => { kb.armed = false; a.className = "abtn"; a.title = "Kill server"; }, 3000); }
      else { clearTimeout(kb.t); tx({ type: "close", id: s.id }); }
    });
    acts.appendChild(kb);
  }
  acts.appendChild(actBtn("archive", "Archive", () => tx({ type: "archive", key: it.key })));
  acts.appendChild(actBtn("mvfolder", "Move to folder", () => moveTo(it.key)));
  w.appendChild(acts);
  return w;
}
function drawer() {
  const q = $("dq").value.trim().toLowerCase(), all = chatItems(), pins = pinsGet();
  const fits = (it) => !q || itemName(it).toLowerCase().includes(q);
  const L = $("dlist"), keep = L.scrollTop; L.textContent = "";
  // Shortcuts, then PIDs (the running pi session processes), then Servers (SSH hosts), all on top of the session list
  if (window.wfHook) L.appendChild(wfHook.entry());
  if (window.libHook) L.appendChild(libHook.entry());
  { const a = el("a", { className: "wf-ent", href: "/2fa", title: "Two-step sign-in: QR code, reset" }); ICONS.shield = ICONS.shield || '<path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/>'; a.appendChild(ico("shield", 18));
    const g = el("div", { className: "g" }); g.appendChild(el("b", {}, "Security")); g.appendChild(el("small", {}, "Two-step sign-in, QR code, reset")); a.appendChild(g); L.appendChild(a); }
  serversPane(L, q);
  if (window.termHook) L.appendChild(termHook.section(q));
  if (window.srvHook) L.appendChild(srvHook.section(q));
  const pinned = pins.map((k) => all.find((it) => it.key === k)).filter(Boolean).filter(fits);
  if (pinned.length) { L.appendChild(el("h2", {}, "Pinned")); pinned.forEach((it) => L.appendChild(mkRow(it))); }
  // Recent: the 5 chats with the latest activity; everything else grouped by folder below.
  const pool = all.filter((it) => !pins.includes(it.key)).filter(fits);
  const lastAt = (it) => it.live ? (it.live.lastAt || 0) : (it.saved ? it.saved.mtime : 0);
  const recent = pool.slice().sort((a, b) => lastAt(b) - lastAt(a)).slice(0, 5);
  L.appendChild(el("h2", {}, "Recent")); recent.forEach((it) => L.appendChild(mkRow(it)));
  if (!recent.length) L.appendChild(el("div", { className: "none" }, "No chats"));
  const recentKeys = new Set(recent.map((it) => it.key));
  const rest = pool.filter((it) => !recentKeys.has(it.key));
  const closed = new Set(JSON.parse(localStorage.getItem("closedFolders") || "[]"));
  const base = (c) => c.split(/[\\/]/).filter(Boolean).pop() || c;
  const groups = new Map();
  rest.forEach((it) => {
    const fl = it.live ? (it.live.folder || folders[it.live.file]) : folders[it.saved.file];
    const g = fl || base((it.live ? it.live.cwd : it.saved.cwd) || "(unknown)");
    if (!groups.has(g)) groups.set(g, []); groups.get(g).push(it);
  });
  if (groups.size) {
    L.appendChild(el("h2", {}, "Folders"));
    for (const g of groups.keys()) if (!fOrderG.has(g)) fOrderG.set(g, --fMinG);
    [...groups.keys()].sort((x, y) => fOrderG.get(x) - fOrderG.get(y)).forEach((g) => {
      const list = groups.get(g), det = el("details", { className: "fold", open: !!q || !closed.has(g) });
      det.ontoggle = () => { if (det.open) closed.delete(g); else closed.add(g); localStorage.setItem("closedFolders", JSON.stringify([...closed])); };
      const sm = el("summary", {}, ""); const lab = el("span", { className: "fl" }, ""); lab.appendChild(ico("folder", 18)); lab.appendChild(document.createTextNode(g)); sm.appendChild(lab); sm.appendChild(el("span", {}, String(list.length))); det.appendChild(sm);
      list.forEach((it) => det.appendChild(mkRow(it))); L.appendChild(det);
    });
  }
  // Archived chats: collapsed by default, restore puts them back.
  if (archived.length) {
    const det = el("details", { className: "fold" });
    const sm = el("summary", {}, ""); const lab = el("span", { className: "fl" }, ""); lab.appendChild(ico("archive", 18)); lab.appendChild(document.createTextNode("Archived")); sm.appendChild(lab); sm.appendChild(el("span", {}, String(archived.length))); det.appendChild(sm);
    archived.forEach((v) => {
      const w = el("div", { className: "rw2" });
      const b = el("button", { className: "r2 dead" }, "");
      const ic = el("span", { className: "ic2" }); ic.appendChild(ico("archive", 20)); b.appendChild(ic);
      const t = el("span", { className: "tx2" }); t.appendChild(el("span", { className: "nm" }, v.name || "Chat"));
      t.appendChild(el("small", {}, new Date(v.mtime).toLocaleString([], { dateStyle: "short", timeStyle: "short" })));
      b.appendChild(t); w.appendChild(b);
      const rb = el("button", { className: "mv2", title: "Restore", onclick: () => tx({ type: "unarchive", file: v.file }) }); rb.appendChild(ico("refresh", 20)); w.appendChild(rb);
      det.appendChild(w);
    });
    L.appendChild(det);
  }
  L.scrollTop = keep;
  if (tab !== "chat") renderPane();
}
function renderPane() {
  const P = $("pane"), keep = P.scrollTop, L = $("plist"); L.textContent = "";
  $("pq").style.display = tab === "recents" ? "block" : "none";
  $("pq").placeholder = "Search chats";
  const all = chatItems();
  if (tab === "recents") {
    const q = $("pq").value.trim().toLowerCase();
    const r = all.filter((it) => !q || itemName(it).toLowerCase().includes(q));
    r.forEach((it) => L.appendChild(mkRow(it))); if (!r.length) L.appendChild(el("div", { className: "none" }, "No chats"));
  } else if (tab === "projects") {
    const closed = new Set(JSON.parse(localStorage.getItem("closedFolders") || "[]"));
    const base = (c) => c.split(/[\\/]/).filter(Boolean).pop() || c;
    const groups = new Map();
    all.forEach((it) => {
      const fl = it.live ? (it.live.folder || folders[it.live.file]) : folders[it.saved.file];
      const g = fl || base((it.live ? it.live.cwd : it.saved.cwd) || "(unknown)");
      if (!groups.has(g)) groups.set(g, []); groups.get(g).push(it);
    });
    PROJECTS.forEach((p) => { if (!groups.has(p.name)) groups.set(p.name, []); }); // repos with no chats yet still show up
    for (const g of groups.keys()) if (!fOrderG.has(g)) fOrderG.set(g, --fMinG);
    [...groups.keys()].sort((x, y) => fOrderG.get(x) - fOrderG.get(y)).forEach((g) => {
      const list = groups.get(g), det = el("details", { className: "fold", open: !closed.has(g) });
      const proj = PROJECTS.find((p) => p.name === g);
      det.ontoggle = () => { if (det.open) closed.delete(g); else closed.add(g); localStorage.setItem("closedFolders", JSON.stringify([...closed])); };
      const sm = el("summary", {}, ""); const lab = el("span", { className: "fl" }, ""); lab.appendChild(ico("folder", 18)); lab.appendChild(document.createTextNode(g)); sm.appendChild(lab); sm.appendChild(el("span", {}, String(list.length))); det.appendChild(sm);
      if (proj) { // one-tap new chat rooted in this repo
        const nb = el("button", { className: "wf-ent", onclick: () => { try { localStorage.setItem("draftProj", proj.path); } catch {} setTab("chat"); newChat(); } });
        nb.appendChild(ico("plus", 18)); const gg = el("div", { className: "g" }); gg.appendChild(el("b", {}, "New chat here"));
        gg.appendChild(el("small", {}, [proj.repo, proj.branch].filter(Boolean).join(" · ") || proj.path)); nb.appendChild(gg); det.appendChild(nb);
      }
      list.forEach((it) => det.appendChild(mkRow(it))); L.appendChild(det);
    });
    if (!groups.size) L.appendChild(el("div", { className: "none" }, "No chats yet"));
  } else settingsPane(L);
  P.scrollTop = keep;
}
function fmtUptime(ms) {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  return h ? h + "h " + m + "m" : m ? m + "m " + (s % 60) + "s" : s + "s";
}
function serversPane(L, q) {
  const rows = sessions.filter((s) => !s.term);
  const fits = (s) => !q || [s.name, s.cwd, s.model, s.pid && String(s.pid)].filter(Boolean).some((v) => String(v).toLowerCase().includes(q));
  const shown = rows.filter(fits);
  const det = el("details", { className: "fold", open: !!q || localStorage.getItem("serversOpen") === "1" });
  det.ontoggle = () => { try { localStorage.setItem("serversOpen", det.open ? "1" : "0"); } catch {} };
  const sm = el("summary", {}, "");
  const lab = el("span", { className: "fl" }, ""); lab.appendChild(ico("server", 18)); lab.appendChild(document.createTextNode("PIDs")); sm.appendChild(lab);
  sm.appendChild(el("span", {}, String(rows.filter((s) => s.alive).length + " / " + rows.length)));
  det.appendChild(sm);
  if (!rows.length) det.appendChild(el("div", { className: "none", style: "padding-left:6px" }, "No session processes are running"));
  else if (!shown.length) det.appendChild(el("div", { className: "none", style: "padding-left:6px" }, "No matches"));
  shown.forEach((s) => {
    const r = el("div", { className: "srv" + (s.alive ? "" : " dead") });
    const top = el("div", { className: "srv-top" });
    const st = el("span", { className: "dot3 " + (s.running ? "run" : s.alive ? "idle" : "off") });
    st.title = s.running ? "busy" : s.alive ? "idle" : "stopped";
    top.appendChild(st);
    const t = el("div", { className: "srv-tx" });
    t.appendChild(el("b", { className: "srv-nm" + (s.id === cur ? " on" : "") }, s.name || "Session"));
    const bits = [];
    if (s.pid) bits.push("PID " + s.pid);
    if (s.model) bits.push(shortModel(s.model));
    if (s.started) bits.push("up " + fmtUptime(Date.now() - s.started));
    t.appendChild(el("small", {}, bits.join(" \u00b7 ")));
    t.appendChild(el("small", { className: "dim2" }, s.cwd || ""));
    top.appendChild(t);
    top.onclick = () => open(s.id);
    if (s.alive) {
      const kb = el("button", { className: "kill", onclick: (e) => { e.stopPropagation(); } }, "Kill");
      let armed = false, t2 = null;
      kb.onclick = (e) => {
        e.stopPropagation();
        if (!armed) { armed = true; kb.className = "kill arm"; kb.textContent = "Confirm"; t2 = setTimeout(() => { armed = false; kb.className = "kill"; kb.textContent = "Kill"; }, 3000); }
        else { clearTimeout(t2); tx({ type: "close", id: s.id }); }
      };
      top.appendChild(kb);
    } else top.appendChild(el("span", { className: "stopped" }, "stopped"));
    r.appendChild(top);
    det.appendChild(r);
  });
  L.appendChild(det);
}
function settingsPane(L) {
  const card = (t) => { const c = el("div", { className: "card" }); c.appendChild(el("h4", {}, t)); L.appendChild(c); return c; };
  const c1 = card("Appearance"), seg = el("div", { className: "seg" }), pref = localStorage.getItem("theme") || "auto";
  [["light", "Light"], ["dark", "Dark"], ["auto", "Auto"]].forEach((x) => seg.appendChild(el("button", { className: pref === x[0] ? "on" : "", onclick: () => { localStorage.setItem("theme", x[0]); applyTheme(); renderPane(); } }, x[1])));
  c1.appendChild(seg);
  const items = usageItems(), c2 = card("Usage" + (usage && usage.section ? " · " + usage.section.title : ""));
  if (!items.length) c2.appendChild(el("div", { className: "none" }, "Open a chat to see usage"));
  items.forEach((i) => {
    const d = el("div", { className: "ur" }); d.appendChild(ring(i.pct, 34));
    const t = el("div"); t.appendChild(el("b", {}, i.label + " · " + fp(i.pct) + "%"));
    let sm = i.extra || ""; if (i.resetAt) { const hh = Math.max(0, (i.resetAt - Date.now()) / 36e5); sm = "resets in " + (hh >= 24 ? Math.round(hh / 24) + "d" : hh >= 1 ? Math.round(hh) + "h" : Math.round(hh * 60) + "m"); }
    if (sm) t.appendChild(el("small", {}, sm)); d.appendChild(t); c2.appendChild(d);
  });
  // Other accounts (/acc targets): collapsed, tap to expand.
  const others = ((usage && usage.sections) || []).filter((x) => !usage || x.id !== usage.kind);
  if (others.length) {
    const mo = { "5h": "Session (5h)", "7d": "Weekly (7d)", "1wk": "Weekly", "Copilot": "Copilot (30d)", "API": "GitHub API" };
    others.forEach((sec) => {
      const det = el("details", { className: "fold" });
      const sm = el("summary", {}, ""); sm.appendChild(el("span", {}, sec.title || sec.id));
      const ms = (sec.meters || []).filter((m) => m.label !== "MCP");
      sm.appendChild(el("span", {}, ms.length ? Math.round(Math.max(...ms.map((m) => m.percent))) + "%" : ""));
      det.appendChild(sm);
      if (sec.error) det.appendChild(el("div", { className: "none" }, sec.error));
      ms.forEach((m) => {
        const d = el("div", { className: "ur" }); d.appendChild(ring(m.percent, 34));
        const t = el("div"); t.appendChild(el("b", {}, (mo[m.label] || m.label) + " · " + Math.round(m.percent) + "%"));
        if (m.resetAt) { const h = Math.max(0, (m.resetAt - Date.now()) / 36e5); t.appendChild(el("small", {}, "resets in " + (h >= 24 ? Math.round(h / 24) + "d" : h >= 1 ? Math.round(h) + "h" : Math.round(h * 60) + "m"))); }
        d.appendChild(t); det.appendChild(d);
      });
      c2.appendChild(det);
    });
  }
  const c3 = card("App");
  c3.appendChild(el("button", { className: "lnk", onclick: () => hardReload() }, "Refresh app"));
  c3.appendChild(el("div", { className: "none" }, location.host + " · build " + (myVer || "?")));
}
function setTab(t) {
  tab = t; document.body.classList.toggle("pane", t !== "chat");
  document.querySelectorAll("#tabs button").forEach((b) => b.classList.toggle("on", b.dataset.t === t));
  closeDrawer(); head();
}
const wide = () => matchMedia("(min-width:900px)").matches;
function openDrawer() {
  tx({ type: "saved" });
  if (wide()) { const c = document.body.classList.toggle("sbc"); try { localStorage.setItem("sbc", c ? "1" : "0"); } catch {} return; }
  $("drawer").classList.add("on"); $("shade").style.display = "block";
}
function closeDrawer() { $("drawer").classList.remove("on"); $("shade").style.display = "none"; }
$("menu").onclick = openDrawer; $("shade").onclick = closeDrawer;
$("more").onclick = () => {
  if (!cur) return;
  const acts = {
    "Model": () => tx({ type: "models", id: cur }),
    "Thinking level": () => choose("Thinking", ["off", "minimal", "low", "medium", "high", "xhigh"], (v) => tx({ type: "set_thinking", id: cur, level: v })),
    "Commands": () => { $("t").value = "/"; $("t").focus(); suggest(); },
    "Compact context": () => tx({ type: "compact", id: cur }),
    "New conversation": () => confirm("Reset conversation?") && tx({ type: "new", id: cur }),
    "Reload app": () => hardReload(),
    "Close session": () => confirm("Close this session?") && tx({ type: "close", id: cur }),
  };
  choose("Actions", Object.keys(acts), (k) => acts[k]());
};

// ---- composer
function suggest() {
  const v = $("t").value, box = $("sug"); box.textContent = "";
  if (!v.startsWith("/") || v.includes(" ")) return;
  const q = v.slice(1).toLowerCase();
  const extra = ["compact:Condense context", "plan:Read-only plan mode", "agent:Full agent mode"].map((x) => ({ name: x.split(":")[0], description: x.split(":")[1] }));
  const list = (cmds[cur] && cmds[cur].length ? cmds[cur] : globalCmds) || [];
  const have = new Set(list.map((c) => c.name));
  [...extra.filter((c) => !have.has(c.name)), ...list].filter((c) => c.name.toLowerCase().includes(q)).slice(0, 30).forEach((c) => {
    const d = el("div", { onclick: () => { $("t").value = "/" + c.name + " "; box.textContent = ""; $("t").focus(); } });
    d.appendChild(el("b", {}, "/" + c.name)); if (c.description) d.appendChild(el("small", {}, c.description)); box.appendChild(d);
  });
}
const grow = () => { const t = $("t"); t.style.height = "auto"; t.style.height = Math.min(t.scrollHeight, 140) + "px"; };
$("t").oninput = () => { lastTyped = Date.now(); drafts[cur || "__new"] = $("t").value; const f = $("fup"); if (f) f.disabled = !$("t").value.trim(); suggest(); grow(); };
function doSend() {
  const v = $("t").value.trim(); if (!v && !pending.length) return;
  tx({ type: "send", id: cur, message: v, images: pending.map((p) => ({ data: p.data, mimeType: p.mimeType })) });
  pending = []; pv(); $("t").value = ""; drafts[cur || "__new"] = ""; saveDrafts(); $("sug").textContent = ""; grow();
}
// New-chat pills: pick account + model up front; applied when the chat is created
// (server runs /acc <account> then set_model before your first message).
const ACCS = ["spare", "work", "personal", "glm"];
const MODELS = {
  "pi-claude-code-provider": [["sonnet", "Sonnet 5.5"], ["fable", "Fable 5.1"], ["opus", "Opus 5.5"], ["haiku", "Haiku"]],
  "zai": [["glm-5.3", "GLM 5.3"], ["glm-5.3-flash", "GLM 5.3 Flash"], ["glm-5.3-highspeed", "GLM 5.3 Highspeed"], ["glm-5.2", "GLM 5.2"], ["glm-5.2-highspeed", "GLM 5.2 Highspeed"]],
};
const draftAcc = () => localStorage.getItem("draftAcc") || "spare";
const draftProv = () => draftAcc() === "glm" ? "zai" : "pi-claude-code-provider";
const draftModelId = () => {
  const d = draftProv();
  let want = null; try { want = (JSON.parse(localStorage.getItem("draftModel") || "{}"))[d]; } catch {}
  return MODELS[d].some((m) => m[0] === want) ? want : MODELS[d][0][0];
};
const draftProj = () => localStorage.getItem("draftProj") || "";
const baseName = (c) => c.split(/[\\/]/).filter(Boolean).pop() || c;
// Recent chats on the new-chat screen: a plain list, 6 at first, "Show more" adds 10 at a time, "Show less" folds it back.
let rcShown = 6;
function renderRC() {
  const box = $("rcl"); if (!box) return; box.textContent = "";
  const lastAt = (it) => it.live ? (it.live.lastAt || 0) : (it.saved ? it.saved.mtime : 0);
  const all = chatItems().slice().sort((a, b) => lastAt(b) - lastAt(a)), items = all.slice(0, rcShown);
  const day = (ms) => { const d = new Date(ms), n = new Date(), t0 = new Date(n.getFullYear(), n.getMonth(), n.getDate()).getTime();
    return ms >= t0 ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : ms >= t0 - 86400000 ? "Yesterday" : d.toLocaleDateString([], { day: "numeric", month: "short" }); };
  items.forEach((it) => {
    const s = it.live, running = !!(s && s.running);
    const b = el("button", { className: "rcr", onclick: () => { if (s) open(s.id); else { wantOpen = true; tx({ type: "resume", file: it.saved.file }); } } });
    b.appendChild(el("span", { className: "nm" }, itemName(it)));
    b.appendChild(el("small", { className: running ? "run" : "" }, running ? "Running" : lastAt(it) ? day(lastAt(it)) : "Live"));
    box.appendChild(b);
  });
  if (!items.length) box.appendChild(el("div", { className: "none" }, "No chats yet"));
  if (all.length > rcShown) box.appendChild(el("button", { className: "rcmore", onclick: () => { rcShown += 10; renderRC(); } }, "Show more (" + (all.length - rcShown) + " more)"));
  else if (rcShown > 6 && all.length > 6) box.appendChild(el("button", { className: "rcmore", onclick: () => { rcShown = 6; renderRC(); box.scrollTop = 0; } }, "Show less"));
}
function renderNP() {
  const a = $("nacc"), m = $("nmod"); if (!a || !m) return;
  a.textContent = ""; a.appendChild(el("b", {}, draftAcc()));
  const lab = (MODELS[draftProv()].find((x) => x[0] === draftModelId()) || [])[1] || draftModelId();
  m.textContent = ""; m.appendChild(el("b", {}, lab));
  const dt = DEFAULT_THINK[draftProv() + "/" + draftModelId()]; if (dt) m.appendChild(el("span", {}, " " + dt));
  const pj = $("nproj"); if (pj) { pj.textContent = ""; pj.appendChild(ico("folder", 16)); pj.appendChild(el("b", {}, draftProj() ? baseName(draftProj()) : "Project")); }
  const nr = $("nreal"); if (nr) { nr.textContent = ""; const on = realOn(); nr.className = on ? "" : "off"; if (draftAcc() !== "glm") nr.appendChild(el("b", {}, on ? "Claude Code" : "Pi wrapper")); nr.title = on ? "Starts a real Claude Code session (terminal) with this account. Tap to use the Pi wrapper instead." : "Uses the Pi wrapper (claude -p). Tap to use real Claude Code."; }
  const gs = document.querySelector(".greet span"); if (gs) gs.textContent = greetText();
}
// Git repos the server found under its projects root (~/Documents/github). Shown first in the picker and as groups in Projects.
async function loadProjects() {
  try { const r = await fetch("/api/projects", { credentials: "same-origin", cache: "no-store" }); if (r.ok) { const j = await r.json(); PROJECTS = j.projects || []; } } catch {}
}
$("nproj").onclick = async () => {
  await loadProjects();
  const byPath = new Set(PROJECTS.map((p) => p.path.toLowerCase()));
  const set = new Set(); sessions.forEach((x) => x.cwd && set.add(x.cwd)); saved.forEach((v) => v.cwd && set.add(v.cwd));
  const others = [...set].filter((c) => !byPath.has(String(c).toLowerCase())).slice(0, 8);
  const opts = ["Default folder", ...PROJECTS.map((p) => p.name), ...others, "Other…"];
  choose("Project folder", opts, (o) => {
    let v; const proj = PROJECTS.find((p) => p.name === o);
    if (proj) v = proj.path; else if (o === "Default folder") v = ""; else if (o === "Other…") { v = prompt("Folder path", draftProj()); if (v == null) return; } else v = o;
    try { localStorage.setItem("draftProj", v.trim()); } catch {} renderNP();
  });
};
$("rcall").onclick = () => setTab("recents");
$("nreal").onclick = () => { try { localStorage.setItem("draftReal", realOn() ? "0" : "1"); } catch {} renderNP(); };
$("nacc").onclick = () => choose("Account", ACCS, (o) => { if (o !== draftAcc()) { try { localStorage.setItem("draftAcc", o); } catch {} renderNP(); } });
$("nmod").onclick = () => {
  const d = draftProv();
  choose("Model", MODELS[d].map((x) => x[1]), (label) => {
    const pick = MODELS[d].find((x) => x[1] === label);
    if (pick) { let mm = {}; try { mm = JSON.parse(localStorage.getItem("draftModel") || "{}"); } catch {} mm[d] = pick[0]; try { localStorage.setItem("draftModel", JSON.stringify(mm)); } catch {} renderNP(); }
  });
};
renderNP();
$("go").onclick = () => {
  if (draft && !cs()) return startDraft();
  const s = cs(); if (!s) return;
  if (s.running) return tx({ type: "abort", id: cur });
  doSend();
};
// Follow-up: queue a message while the agent is mid-run; the server sends it with
// streamingBehavior "followUp", so it is delivered at the next pause.
$("fup").onclick = () => { const s = cs(); if (s && s.running) { doSend(); note("", "Queued · sends at the next pause"); } };
let pending = [];
// Alt+Enter: send (or queue as a follow-up while the agent is running)
$("t").addEventListener("keydown", (e) => {
  if (e.key !== "Enter" || !e.altKey) return; e.preventDefault();
  const s = cs();
  if (s && s.running) { if ($("t").value.trim() || pending.length) $("fup").onclick(); } else $("go").onclick();
});
function openSheet(anchor) { const w = $("sheetWrap"), s = $("sheet"); w.classList.add("on"); w.classList.remove("pop"); s.removeAttribute("style"); if (DESK.matches && anchor) { w.classList.add("pop"); popPlace(s, anchor); } }
$("att2").onclick = (e) => openSheet(e.currentTarget);
$("cmod").onclick = () => { if (cur) tx({ type: "models", id: cur }); };
$("cacc").onclick = () => {                     // switch the account for this chat; the server runs /acc, same as the new-chat pill
  const s = cs(), now = s && s.acc;
  choose("Account" + (now ? " · now " + now : ""), ACCS, (o) => { if (cur && o !== now) tx({ type: "send", id: cur, message: "/acc " + o }); });
};
if (localStorage.getItem("sbc") === "1") document.body.classList.add("sbc");
function greetText() {
  const h = new Date().getHours();
  return (h >= 5 && h < 12 ? "Good morning" : h >= 12 && h < 18 ? "Good afternoon" : "Good evening") + ", " + draftAcc();
}
function greeting() {
  const NS = "http://www.w3.org/2000/svg";
  const s = document.createElementNS(NS, "svg"); s.setAttribute("viewBox", "-20 -20 40 40"); s.setAttribute("width", 36); s.setAttribute("height", 36);
  for (let a = 0; a < 180; a += 30) { const l = document.createElementNS(NS, "line"); l.setAttribute("x1", 0); l.setAttribute("y1", -17); l.setAttribute("x2", 0); l.setAttribute("y2", 17); l.setAttribute("stroke", "currentColor"); l.setAttribute("stroke-width", 4.2); l.setAttribute("stroke-linecap", "round"); l.setAttribute("transform", "rotate(" + a + ")"); s.appendChild(l); }
  const d = el("div", { className: "greet" }); d.appendChild(s); d.appendChild(el("span", {}, greetText()));
  return d;
}
function newChat() {
  closeDrawer(); if (!draft) swapDraft("__new"); draft = true; setDraftFlag(true); document.body.classList.add("draft"); cur = null; usage = null; rings(); clear(); renderRC(); renderNP();
  const e = $("empty");
  if (e) { e.textContent = ""; e.appendChild(greeting()); e.appendChild(document.createTextNode("Type your first message. Start with @C:/some/folder to choose where it runs, or #name to file it in a folder.")); }
  head(); $("t").focus();
}
function startDraft() {
  let v = $("t").value.trim(); if (!v && !pending.length) return;
  let cwd = "", folder = "";
  for (;;) {
    const mm = /^(?:@"([^"]+)"|@(\S+)|#"([^"]+)"|#(\S+))\s*/.exec(v);
    if (!mm) break;
    if (mm[1] || mm[2]) cwd = mm[1] || mm[2]; else folder = mm[3] || mm[4];
    v = v.slice(mm[0].length);
  }
  let name = v.replace(/\s+/g, " ").trim();
  if (name.length > 40) name = name.slice(0, 40).replace(/\s\S*$/, "") + "…";
  if (!cwd && draftProj()) cwd = draftProj();
  const viaWrapper = () => {
    wantOpen = true; drafts["__new"] = ""; saveDrafts();
    tx({ type: "create", cwd, folder, name: name || folder || "New chat", message: v, acc: draftAcc(), provider: draftProv(), model: draftModelId(), images: pending.map((p) => ({ data: p.data, mimeType: p.mimeType })) });
    pending = []; pv(); $("t").value = ""; $("sug").textContent = ""; grow();
  };
  // Claude accounts start a real Claude Code session by default (images, @path outside the project list, or the toggle below use the Pi wrapper instead).
  if (realOn() && !pending.length && typeof window.piRealChat === "function") {
    const box = $("t"), keep = box.value; box.disabled = true;
    (async () => {
      await loadProjects();
      const pr = !cwd ? "~" : (PROJECTS.find((p) => String(p.path).toLowerCase() === cwd.toLowerCase()) || {}).name;
      if (!pr) { box.disabled = false; note("", "That folder isn't in the project list, so this chat uses the Pi wrapper."); return viaWrapper(); }
      const r = await window.piRealChat({ project: pr, account: draftAcc(), model: draftModelId(), name: name || folder || "Claude", message: v });
      box.disabled = false;
      if (!r.ok) { note("err", r.error || "Could not start Claude Code"); box.value = keep; return; }
      drafts["__new"] = ""; saveDrafts(); box.value = ""; $("sug").textContent = ""; grow(); closeDrawer();
    })();
    return;
  }
  viaWrapper();
}
function realOn() { return draftAcc() !== "glm" && localStorage.getItem("draftReal") !== "0"; }
function moveTo(key) {
  const names = [...new Set([...Object.values(folders), ...sessions.map((s) => s.folder).filter(Boolean)])].sort();
  const opts = [...names, "New folder…", "Remove from folder"];
  choose("Move chat to", opts, (o) => {
    const i = opts.indexOf(o); let f;
    if (i < names.length) f = names[i];
    else if (i === names.length) { f = prompt("Folder name", ""); if (!f) return; }
    else f = "";
    tx({ type: "setfolder", key, folder: f.trim() });
  });
}
let usage = null, lastUsageReq = 0;
const fp = (p) => (p > 0 && p < 10 ? (Math.round(p * 10) / 10).toString() : Math.round(p).toString());
function ring(pct, size) {
  const NS = "http://www.w3.org/2000/svg", r = (size - 4) / 2, c = 2 * Math.PI * r, p = Math.max(0, Math.min(100, pct || 0));
  const col = p < 70 ? "var(--status-online)" : p < 90 ? "var(--status-warning)" : "var(--status-error)";
  const s = document.createElementNS(NS, "svg"); s.setAttribute("width", size); s.setAttribute("height", size);
  const mk = (stroke, dash) => { const e = document.createElementNS(NS, "circle"); e.setAttribute("cx", size / 2); e.setAttribute("cy", size / 2); e.setAttribute("r", r); e.setAttribute("fill", "none"); e.style.stroke = stroke; e.setAttribute("stroke-width", 3);
    if (dash != null) { e.setAttribute("stroke-dasharray", dash + " " + c); e.setAttribute("stroke-linecap", "round"); e.setAttribute("transform", "rotate(-90 " + size / 2 + " " + size / 2 + ")"); } return e; };
  s.appendChild(mk("var(--border)")); s.appendChild(mk(col, c * p / 100)); return s;
}
function usageItems() {
  if (!usage) return [];
  const ms = ((usage.section && usage.section.meters) || []).filter((m) => m.label !== "MCP");
  const nice = { "5h": "Session (5h)", "7d": "Weekly (7d)", "1wk": "Weekly", "Copilot": "Copilot (30d)", "API": "GitHub API" };
  const mi = (m) => ({ label: nice[m.label] || m.label, pct: m.percent, resetAt: m.resetAt });
  const out = [];
  const five = ms[0] ? mi(ms[0]) : null;
  if (usage.ctx) out.push({ label: "Context", pct: usage.ctx.percent, extra: usage.ctx.tokens ? Math.round(usage.ctx.tokens / 1000) + "k / " + Math.round(usage.ctx.window / 1000) + "k tokens" : "" });
  if (five) out.push(five);
  if (usage.kind.startsWith("glm") || usage.kind.startsWith("claude")) { if (ms[1]) out.push(mi(ms[1])); }
  return out;
}
function rings() {
  const box = $("rings"); box.textContent = ""; const items = usageItems();
  items.forEach((i) => { const w = el("div"); w.title = i.label + " " + fp(i.pct) + "%"; w.appendChild(ring(i.pct, 28)); const mm = /\((.*)\)/.exec(i.label); w.appendChild(el("span", {}, (mm ? mm[1] : i.label.split(" ")[0].toLowerCase().replace("context", "ctx")) + " " + fp(i.pct) + "%")); box.appendChild(w); });
  box.onclick = () => {
    const rows = items.map((i) => { const d = el("div", { className: "ur" }); d.appendChild(ring(i.pct, 34)); const t = el("div"); t.appendChild(el("b", {}, i.label + " · " + Math.round(i.pct) + "%"));
      let sm = i.extra || ""; if (i.resetAt) { const h = Math.max(0, (i.resetAt - Date.now()) / 36e5); sm = "resets in " + (h >= 24 ? Math.round(h / 24) + "d" : h >= 1 ? Math.round(h) + "h" : Math.round(h * 60) + "m"); }
      if (sm) t.appendChild(el("small", {}, sm)); d.appendChild(t); return d; });
    const err = usage && usage.section && usage.section.error;
    showDlg([el("h3", {}, "Usage" + (usage && usage.section ? " · " + usage.section.title : "")), ...rows, ...(err ? [el("div", { className: "note err" }, err)] : []), el("button", { onclick: hideDlg }, "Close")]);
  };
}
setInterval(() => { if (cur) tx({ type: "usage", id: cur }); }, 15000);
function lightbox(src) {
  const o = el("div", { id: "lb" }), im = el("img"); im.src = src; o.appendChild(im);
  const close = () => { o.remove(); document.removeEventListener("keydown", onKey); };
  const onKey = (e) => { if (e.key === "Escape") close(); };
  o.onclick = close; document.addEventListener("keydown", onKey); document.body.appendChild(o);
}
function pv() {
  const box = $("pv"); box.textContent = ""; box.style.display = pending.length ? "flex" : "none";
  document.body.classList.toggle("haspv", pending.length > 0);
  pending.forEach((p, i) => { const d = el("div"); const im = el("img"); im.src = "data:" + p.mimeType + ";base64," + p.data; im.onclick = () => lightbox(im.src); const x = el("b", { onclick: () => { pending.splice(i, 1); pv(); } }, ""); x.appendChild(ico("x", 12)); d.appendChild(im); d.appendChild(x); box.appendChild(d); });
}
async function shrink(file) {
  const bmp = await createImageBitmap(file), k = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas"); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return { mimeType: "image/jpeg", data: c.toDataURL("image/jpeg", 0.82).split(",")[1] };
}
$("att").onclick = (e) => openSheet(e.currentTarget);
const hideSheet = () => { $("sheetWrap").classList.remove("on", "pop"); $("sheet").removeAttribute("style"); };
$("shx").onclick = hideSheet;
$("sheetWrap").onclick = (e) => { if (e.target.id === "sheetWrap") hideSheet(); };
const addFiles = async (e) => {
  for (const f of [...e.target.files].slice(0, 4 - pending.length)) { try { pending.push(await shrink(f)); } catch { note("err", "Could not read that image"); } }
  e.target.value = ""; pv();
};
async function addImages(files) {
  const imgs = [...files].filter((f) => f && f.type && f.type.startsWith("image/")).slice(0, 4 - pending.length);
  for (const f of imgs) { try { pending.push(await shrink(f)); } catch { note("err", "Could not read that image"); } }
  pv();
}
$("t").addEventListener("paste", (e) => {
  const fs = [...((e.clipboardData && e.clipboardData.items) || [])].filter((i) => i.kind === "file" && i.type.startsWith("image/")).map((i) => i.getAsFile());
  if (fs.length) { e.preventDefault(); addImages(fs); }
});
document.addEventListener("dragover", (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes("Files")) e.preventDefault(); });
document.addEventListener("drop", (e) => { if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); addImages(e.dataTransfer.files); } });
$("file").onchange = addFiles; $("cam").onchange = addFiles; $("any").onchange = addFiles;
const pickFrom = (id) => { $(id).click(); };
$("shph").onclick = () => pickFrom("file");
$("shlib").onclick = () => pickFrom("file");
$("shcam").onclick = () => pickFrom("cam");
$("shfiles").onclick = () => pickFrom("any");
// Idea intake: the text in the box (and any attached images) goes to the workflow inbox instead of being sent as a message.
$("shinbox").onclick = async () => {
  const text = $("t").value.trim(), imgs = pending.map((p) => ({ data: p.data, mimeType: p.mimeType }));
  hideSheet();
  if (!text && !imgs.length) { note("err", "Type the idea in the message box first, then use Add idea to workflow inbox."); return; }
  if (typeof window.piInboxAdd !== "function") { note("err", "Workflows are not loaded yet."); return; }
  const r = await window.piInboxAdd(text, imgs);
  if (!r.ok) { note("err", r.error || "Could not add to the inbox"); return; }
  pending = []; pv(); $("t").value = ""; drafts[cur || "__new"] = ""; saveDrafts(); grow();
  note("", "Added to the workflow inbox. Run it from Workflows → Inbox (or an inbox-triggered workflow).");
};
document.querySelectorAll("#tabs button").forEach((b) => { b.onclick = () => setTab(b.dataset.t); });
$("pq").oninput = renderPane; $("dq").oninput = drawer;
$("drf").onclick = () => hardReload();
$("dnew").onclick = () => { setTab("chat"); newChat(); };
const setI = (id, name, txt) => { const n = $(id); n.textContent = ""; n.appendChild(ico(name, id === "go" ? 22 : 20)); if (txt) n.appendChild(document.createTextNode(txt)); };
setI("menu", "menu"); setI("more", "more"); setI("att", "plus"); setI("go", "send"); setI("drf", "refresh", "Refresh app"); setI("dnew", "plus", "New session");
setI("shx", "x"); setI("shcam", "camera", "Camera"); setI("shlib", "image", "Photos"); setI("shfiles", "doc", "Add files"); setI("shinbox", "clock", "Add idea to workflow inbox");
const TI = { chat: "chat", recents: "clock", projects: "folder", settings: "sliders" };
document.querySelectorAll("#tabs button").forEach((b) => { const i = b.querySelector("i"); i.textContent = ""; i.appendChild(ico(TI[b.dataset.t], 22)); });
{ const d0 = drawer; drawer = function () { const r = d0.apply(this, arguments); try { renderRC(); } catch {} return r; }; }
clear(); if (localStorage.getItem("draftFlag") === "1") { newChat(); $("t").value = drafts["__new"] || ""; } conn();
loadProjects().then(() => { try { drawer(); } catch {} });
