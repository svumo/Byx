// The Web tab of the details panel: the live browser of this chat (v2/livebrowser.js). The agents of the chat drive it through the byx-browser MCP server and you
// watch the page here, live. "Take over" hands the mouse and keyboard to you (the agent waits); "Hand back" returns them. Nothing is drawn from the page's own markup:
// the picture is a JPEG, the rest of this tab is Byx's own elements and text.
// One persistent element (like the Files tab): the panel redraws on every store change, so this keeps its address field, focus and picture across those.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { blank, reduceWeb, statusOf, mapPoint, keyMsg, mouseMsg, wheelMsg, hostOf } from "../lib/webView.js";

/** opts: send(msg) over the /ws, on(type, fn) -> off (the message bus), onChange() when the open/busy/driving state changes (the tab's dot). */
export function createWebView({ send, on, onChange } = {}) {
  let id = null, subbed = false, st = blank(), hasFrame = false, hint = "", hintTimer = 0, big = false, lastMove = 0;
  const states = new Map();

  // ---- pieces that stay put
  const img = h("img", { class: "web-img", alt: "The live browser", draggable: "false" });
  const stage = h("div", { class: "web-stage", tabindex: "0", role: "application", "aria-label": "The live browser" }, img);
  const fit = h("div", { class: "web-fit" }, stage);          // the room left for the picture: it is drawn as large as fits there, at the page's own shape
  const url = h("input", { class: "field web-url", type: "text", name: "web-address", placeholder: "Address, e.g. example.com", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false", "aria-label": "Address" });
  const navBtn = (cls, label, action, glyph) => h("button", { type: "button", class: "iconbtn web-nav " + cls, "aria-label": label, title: label, onClick: () => send({ type: "v2_web_nav", id, action }) }, glyph);
  const back = navBtn("web-nav--back", "Back", "back", icon("chevron", 14)), fwd = navBtn("web-nav--fwd", "Forward", "forward", icon("chevron", 14)), reload = navBtn("", "Reload", "reload", icon("refresh", 14));
  const closeX = h("button", { type: "button", class: "iconbtn web-x", "aria-label": "Close the browser", title: "Close this chat's browser", onClick: () => send({ type: "v2_web_close", id }) }, icon("x", 16));
  const bar = h("form", { class: "web-bar", onSubmit: (e) => { e.preventDefault(); go(); } }, back, fwd, reload, url, closeX);
  const dot = h("span", { class: "dot web-dot" }), statusText = h("span", { class: "web-st-t" });
  const status = h("div", { class: "web-status", role: "status" }, dot, statusText);
  const takeBtn = h("button", { type: "button", class: "btn", onClick: () => { send({ type: "v2_web_pause", id, paused: !st.paused }); if (!st.paused) setTimeout(() => stage.focus(), 60); } });
  const bigBtn = h("button", { type: "button", class: "btn btn--ghost", onClick: () => setBig(!big) });
  const actions = h("div", { class: "web-actions" }, takeBtn, bigBtn);
  const hintEl = h("div", { class: "web-hint", role: "status", hidden: true });
  // the line under the live view: who drives now, and what Take over / Hand back does
  const explain = h("p", { class: "empty-note web-explain" });
  const logEl = h("ul", { class: "web-log", "aria-label": "What has happened in the browser" });
  const empty = h("div", { class: "web-empty" });
  const el = h("div", { class: "web" }, empty, bar, status, actions, fit, hintEl, logEl);
  el.insertBefore(explain, logEl);
  let outside = null;                                          // the pointerdown listener that closes the large view from outside

  function go() {
    const v = url.value.trim(); if (!v) return;
    send(st.open ? { type: "v2_web_nav", id, url: v } : { type: "v2_web_open", id, url: v });
    if (!st.open) { st = { ...blank(), open: true, starting: true }; states.set(id, st); draw(); }
  }
  function say(t) { hint = t; hintEl.textContent = t; hintEl.hidden = !t; clearTimeout(hintTimer); if (t) hintTimer = setTimeout(() => say(""), 4000); }
  function setBig(v) {
    big = v; el.classList.toggle("web--big", big); bigBtn.textContent = big ? "Smaller" : "Large view";
    // The dimmed backdrop is the large view's own box-shadow (web.css), not a page-level layer: on a phone the details panel is a slide-over with its own stacking order, and a layer on the
    // page sat ABOVE the large view inside it (tapping the picture only closed it). A tap outside the large view closes it.
    if (big && !outside) { outside = (e) => { if (!el.contains(e.target)) setBig(false); }; setTimeout(() => big && document.addEventListener("pointerdown", outside, true), 0); }
    if (!big && outside) { document.removeEventListener("pointerdown", outside, true); outside = null; }
  }

  // ---- the person's hands on the page (only while "Take over" is on; the server ignores input otherwise as well)
  const pt = (e) => mapPoint(img.getBoundingClientRect(), e.clientX, e.clientY, { w: st.w, h: st.h });
  const input = (ev) => send({ type: "v2_web_input", id, ev });
  stage.addEventListener("pointerdown", (e) => {
    if (!st.open) return;
    if (!st.paused) { say("The agent is driving. Press Take over to use the browser yourself."); return; }
    e.preventDefault(); stage.focus(); try { stage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    input(mouseMsg("down", pt(e), e.button, e.detail));
  });
  stage.addEventListener("pointerup", (e) => { if (st.paused) { e.preventDefault(); input(mouseMsg("up", pt(e), e.button, e.detail)); } });
  stage.addEventListener("pointermove", (e) => { if (!st.paused || Date.now() - lastMove < 40) return; lastMove = Date.now(); input(mouseMsg("move", pt(e), 0, 1)); });
  stage.addEventListener("wheel", (e) => { if (!st.paused) return; e.preventDefault(); input(wheelMsg(pt(e), e.deltaX, e.deltaY)); }, { passive: false });
  stage.addEventListener("contextmenu", (e) => { if (st.paused) e.preventDefault(); });
  stage.addEventListener("keydown", (e) => { if (!st.paused) return; if (e.key === "v" && (e.ctrlKey || e.metaKey)) return; e.preventDefault(); input(keyMsg(e, true)); });   // Ctrl+V falls through to the paste event
  stage.addEventListener("keyup", (e) => { if (!st.paused) return; e.preventDefault(); input(keyMsg(e, false)); });
  stage.addEventListener("paste", (e) => { if (!st.paused) return; const t = e.clipboardData && e.clipboardData.getData("text"); if (t) { e.preventDefault(); input({ t: "text", text: t.slice(0, 10000) }); } });

  // ---- the page takes the size of the picture: the server lays the page out as wide as the picture is in real screen pixels (width x this screen's density), so the frame maps one to one onto the
  // screen and stays sharp, instead of a fixed 1280-wide page shrunk to a small panel. Only the width and density are sent, and only when the width moved (the server rounds it into steps).
  let sentW = 0, viewTimer = 0;
  function sendView() {
    clearTimeout(viewTimer);
    viewTimer = setTimeout(() => {
      if (!id || !subbed || !st.open || st.starting) return;
      const w = Math.round(stage.getBoundingClientRect().width); if (w < 120 || Math.abs(w - sentW) < 32) return;
      sentW = w; send({ type: "v2_web_view", id, width: w, dpr: window.devicePixelRatio || 1 });
    }, 300);
  }
  if (typeof ResizeObserver === "function") new ResizeObserver(sendView).observe(stage);

  // ---- what the server tells us
  const mine = (m) => m && m.id === id;
  on("v2_web_state", (m) => {
    const was = states.get(m.id) || blank(), next = reduceWeb(was, m); states.set(m.id, next);
    if (!mine(m)) return;
    const flip = was.open !== next.open || was.starting !== next.starting || was.busy !== next.busy || was.paused !== next.paused;
    st = next; if (st.open && !st.starting) sendView(); if (!st.open) { sentW = 0; hasFrame = false; img.removeAttribute("src"); if (big) setBig(false); }
    draw(); if (flip && onChange) onChange();
  });
  on("v2_web_frame", (m) => { if (!mine(m) || typeof m.data !== "string") return; img.src = "data:image/jpeg;base64," + m.data; if (!hasFrame) { hasFrame = true; draw(); } });
  on("v2_web_log", (m) => { if (!mine(m)) return; st = reduceWeb(st, m); states.set(id, st); drawLog(); });
  on("v2_web_error", (m) => { if (!mine(m)) return; st = reduceWeb(st, m); states.set(id, st); say(st.error); });

  function drawLog() {
    clear(logEl);
    for (const e of st.log.slice(-6).reverse()) logEl.append(h("li", { class: "web-log-i web-log-i--" + (e.who === "you" ? "you" : "agent") }, h("span", { class: "web-log-w" }, e.who === "you" ? "You" : "Agent"), h("span", { class: "web-log-t" }, e.text)));
    logEl.hidden = !st.log.length;
  }
  function draw() {
    const s = statusOf(st), open = st.open && !st.starting;
    el.classList.toggle("web--open", st.open); el.classList.toggle("web--you", !!st.paused); el.classList.toggle("web--agent", !!st.busy);
    bar.hidden = !st.open; status.hidden = !st.open; fit.hidden = !st.open; actions.hidden = !st.open; explain.hidden = !st.open; logEl.hidden = !st.open || !st.log.length; empty.hidden = st.open;
    dot.className = "dot web-dot web-dot--" + s.kind; statusText.textContent = s.text;
    takeBtn.textContent = st.paused ? "Hand back" : "Take over"; takeBtn.className = "btn btn--primary"; closeX.disabled = !st.open;
    explain.textContent = st.paused ? "You are driving. The agent waits until you hand back." : "The agent is driving. Take over to sign in or click yourself."; takeBtn.disabled = !open;
    bigBtn.textContent = big ? "Smaller" : "Large view";
    back.disabled = fwd.disabled = reload.disabled = !open;
    stage.classList.toggle("web-stage--you", !!st.paused); stage.classList.toggle("web-stage--wait", !hasFrame);
    if (document.activeElement !== url && st.url && hostOf(st.url)) url.value = st.url.startsWith("about:") ? "" : st.url;
    if (!st.open) drawEmpty();
    drawLog();
  }
  // The start form is built once: the panel calls draw() on every store change (about once a second), and rebuilding the input would wipe what is being typed and its focus.
  const start = h("input", { class: "field", type: "text", name: "web-start-address", placeholder: "Address to open, e.g. example.com", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false", "aria-label": "Address to open" });
  const startForm = h("form", { class: "web-start", onSubmit: (e) => { e.preventDefault(); const v = start.value.trim(); url.value = v; go(); } }, start, h("button", { type: "submit", class: "btn btn--primary" }, "Open"));
  const note = h("div", { class: "web-empty-note" });
  // No page open (the DetailsTry mockup): one card with the address box and Open, then the sign-in rule on one line. Byx keeps no list of pages a chat opened, so there is no "Recent" section.
  empty.append(h("div", { class: "web-card" }, h("div", { class: "web-card-h" }, h("span", { class: "web-empty-i" }, icon("desktop", 18)), h("div", null, h("b", null, "No browser open"), h("small", null, "Agents here can open pages you watch live"))), startForm),
    h("p", { class: "web-signin" }, h("span", { class: "web-signin-i" }, icon("lock", 15)), h("span", null, "Starts signed out. For a sign-in, use Take over and sign in yourself. Agents never type passwords.")), note);
  let noteKey = null;
  function drawEmpty() {
    const key = (st.error || "") + "|" + (st.reason || ""); if (key === noteKey) return; noteKey = key;      // only the line under the form changes
    clear(note); if (st.error) note.append(h("p", { class: "web-err", role: "alert" }, st.error)); else if (st.reason) note.append(h("p", { class: "empty-note" }, st.reason));
  }

  // ---- the panel's calls
  /** The Web tab is on screen for chat `tid`; `conn` is the socket state (a new connection asks again). */
  function show(tid, conn) {
    if (id !== tid) {
      if (id && subbed) send({ type: "v2_web_unsub", id });
      id = tid; subbed = false; sentW = 0; st = states.get(tid) || blank(); hasFrame = false; img.removeAttribute("src"); if (big) setBig(false);
    }
    if (conn !== "open") subbed = false;
    else if (!subbed) { subbed = true; send({ type: "v2_web_sub", id }); }
    draw();
  }
  /** Another tab is on screen: stop the picture stream (the browser itself keeps running). */
  function hide() { if (id && subbed) { send({ type: "v2_web_unsub", id }); subbed = false; } if (big) setBig(false); }
  draw();
  return { el, show, hide, live: () => ({ open: st.open && !st.starting, busy: !!st.busy, paused: !!st.paused }), liveFor: (tid) => { const s = states.get(tid); return { open: !!(s && s.open && !s.starting), busy: !!(s && s.busy), paused: !!(s && s.paused) }; } };
}
