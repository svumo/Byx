// The raw terminal tab: the same Claude Code process as the chat, drawn by xterm.js over /term-ws?id=<terminal id>
// (the protocol the current console uses: out / hello / state / exit / gone from the server, in / resize to it).
// xterm.js is loaded the first time the tab is opened, from /vendor/xterm (served by the same gated static handler).
import { h } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { localNet } from "../lib/net.js";
import { perFrame, layoutDrag } from "../lib/frame.js";
import { createSwipe, wheelSeq } from "../lib/termTouch.js";
import { keyHandler, keyTap, miniWrites, TERM_KEYS } from "../lib/termKeys.js";
import { zoomKeyHandler } from "../lib/chatZoom.js";
import { MAX_IMAGES, shrink } from "../lib/imageShrink.js";
import { createVoiceButton } from "./voiceButton.js";
import { insertAt } from "../lib/voice.js";

let loading = null;
const BASE_FONT = 13;      // xterm's font size at 100% (chat zoom multiplies it)
// On a phone or tablet, focusing xterm raises the on-screen keyboard. The key buttons and tab switches must not do that: the keyboard opens only when the person taps the screen themselves.
const touchOnly = () => { try { return !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches && !window.matchMedia("(any-pointer: fine)").matches); } catch { return false; } };

function loadXterm() {
  if (loading) return loading;
  const script = (src) => new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("could not load " + src)); document.head.appendChild(s); });
  if (!document.querySelector('link[data-xterm]')) { const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/vendor/xterm/xterm.css"; l.dataset.xterm = "1"; document.head.appendChild(l); }
  loading = (window.Terminal ? Promise.resolve() : script("/vendor/xterm/xterm.js")).then(() => (window.FitAddon ? null : script("/vendor/xterm/addon-fit.js"))).catch((e) => { loading = null; throw e; });
  return loading;
}

// xterm measures a character when it opens: with the font still loading it measured the fallback, and the rows stayed too tight. fontReady waits for the font, 1.5 s at most;
// fontIn says whether it came. One that comes later makes the open terminal measure again (show below).
let fontIn = false, fontLoad = null;
function loadFont() {
  const f = document.fonts;
  if (!f || typeof f.load !== "function") return Promise.resolve();
  return (fontLoad ||= f.load(BASE_FONT + 'px "JetBrains Mono"').then(() => { fontIn = true; }, () => { fontLoad = null; }));
}
const fontReady = () => Promise.race([loadFont(), new Promise((res) => setTimeout(res, 1500))]);

/** opts.attach(id, images) -> Promise<paths>: the page's way to have the server save pasted pictures (v2_term_attach_image). Without it, paste is text only. */
/** opts.net: where the terminal's socket goes (lib/net.js: this computer's engine, or a Linked Server for a chat there). opts.readOnly() -> "" or why typing is off here
 * (a device the Server made Read only: the stream shows, keystrokes and resizes are not sent; the Server refuses them anyway).
 * onZoom(action): Ctrl + - 0 on this tab ("in", "out", "reset"); they are not sent to the CLI. setScale(level) draws the text at that zoom (lib/chatZoom.js). */
export function createRawTerm({ attach, net = localNet, readOnly = () => "", onZoom = () => {} } = {}) {
  let sockCsrf = "";      // the CSRF token this socket was given (a Linked Server gives each device socket its own)
  let sock = null, term = null, fit = null, ro = null, retry = 0, curId = null, gen = 0, cancelOpen = () => {}, misses = 0, scale = 1;
  let sizes = 0, offs = [];      // sizes: resizes told to the server so far; offs: removers of the page listeners that live while a terminal is open
  const msg = h("div", { class: "raw-msg" }, "Opens when you choose this tab.");
  let noteT = 0;          // a short status line in the strip at the top (the chat's flash line is not visible on this tab)
  const note = (t, ms) => { clearTimeout(noteT); if (!t) { msg.hidden = true; return; } msg.hidden = false; msg.textContent = t; if (ms) noteT = setTimeout(() => { msg.hidden = true; }, ms); };
  const screen = h("div", { class: "raw-screen" });
  const send = (o) => {
    if ((o.type === "in" || o.type === "resize") && readOnly()) { if (o.type === "in") note(readOnly(), 4000); return; }
    if (sock && sock.readyState === 1) sock.send(JSON.stringify(o.type === "in" ? { ...o, csrf: sockCsrf || net.getCsrf() } : o));      // keystrokes carry the CSRF token
  };
  // The 12 terminal keys (spec 6.14, the table in lib/termKeys.js): one write per tap, and the focus stays where it was (the terminal on a desktop; no keyboard pop-up on a phone).
  const keepFocus = () => { if (term && !touchOnly() && !(mini && mini.contains(document.activeElement))) term.focus(); };
  const keys = h("div", { class: "pkeys", role: "group", "aria-label": "Terminal keys" },
    ...TERM_KEYS.map((k) => h("button", { type: "button", class: "pkey", "aria-label": k.aria, title: k.aria, ...keyTap(k.seq, (d) => send({ type: "in", data: d }), keepFocus) }, k.label)));
  // The mini composer (phone): what is typed (or spoken, the mic) here goes into the terminal, then Enter. It keeps its focus, so the next line can be typed at once.
  const miniIn = h("input", { class: "raw-mini-in", type: "text", placeholder: "Type into the terminal", "aria-label": "Type into the terminal", autocomplete: "off", autocapitalize: "off", spellcheck: "false", enterkeyhint: "send" });
  let miniT = 0;
  const miniSend = async () => {
    if (voice.active()) await voice.flush();      // a recording ends, and its words go, before Enter
    const w = miniWrites(miniIn.value); miniIn.value = "";
    clearTimeout(miniT); send({ type: "in", data: w[0] });
    if (w.length > 1) miniT = setTimeout(() => send({ type: "in", data: w[1] }), 60);      // Enter as its own write, a moment later
  };
  const voice = createVoiceButton({ insert: (t) => insertAt(miniIn, t), field: () => miniIn, flash: (_k, t) => note(t, 5000), net });      // voice input into the mini line (ui/voiceButton.js): never sent by itself
  const mini = h("form", { class: "raw-mini", onSubmit: (e) => { e.preventDefault(); miniSend(); } }, miniIn, voice.el,
    h("button", { type: "submit", class: "send sendbtn", "aria-label": "Send to the terminal", title: "Send to the terminal", onMousedown: (e) => e.preventDefault() }, icon("send", 16)));
  const el = h("div", { class: "raw" }, msg, screen, h("div", { class: "raw-dock" }, keys, mini));
  touchScroll();

  // A swipe scrolls. Claude's own screen (alternate buffer + mouse tracking): send it wheel events, as a mouse wheel does. Otherwise scroll xterm's scrollback.
  function touchScroll() {      // attached once: `screen` outlives each xterm instance, so the live `term` is read on every event
    const cell = () => ({ w: screen.clientWidth / (term ? term.cols : 120) || 8, h: screen.clientHeight / (term ? term.rows : 36) || 16 });
    let swipe = null, at = { col: 1, row: 1 };
    const cellAt = (e) => { const r = screen.getBoundingClientRect(), c = cell(); return { col: Math.floor((e.clientX - r.left) / c.w) + 1, row: Math.floor((e.clientY - r.top) / c.h) + 1 }; };
    const tracking = () => !!term && ((term.modes && term.modes.mouseTrackingMode && term.modes.mouseTrackingMode !== "none") || term.buffer.active.type === "alternate");
    screen.addEventListener("touchstart", (e) => { if (e.touches.length !== 1) { swipe = null; return; } swipe = createSwipe(cell().h); swipe.start(e.touches[0].clientY); at = cellAt(e.touches[0]); }, { passive: true });
    screen.addEventListener("touchmove", (e) => {
      if (!swipe || !term || e.touches.length !== 1) return;
      const n = swipe.move(e.touches[0].clientY); e.preventDefault();      // not passive: the page must not scroll or pull-to-refresh under the finger
      if (!n) return;
      if (tracking()) { for (let i = 0, k = Math.min(Math.abs(n), 12); i < k; i++) send({ type: "in", data: wheelSeq(n > 0, at.col, at.row) }); }
      else term.scrollLines(-n);
    }, { passive: false });
    const done = () => { if (swipe) swipe.end(); swipe = null; };
    screen.addEventListener("touchend", done, { passive: true }); screen.addEventListener("touchcancel", done, { passive: true });
  }

  const atBottom = () => !!term && term.buffer.active.viewportY >= term.buffer.active.baseY;
  /** Refit and tell the server the size again, even when it did not change: another viewer of this terminal (a wide desktop window) may have changed it, and then only
   * this re-send brings the last row back. The view goes to the bottom when asked to, or when it was there already. */
  function resync(toBottom) {
    if (!term) return;
    const stick = toBottom || atBottom(), before = sizes;
    try { if (fit) fit.fit(); } catch { /* ignore */ }
    if (sizes === before) sendSize();      // fit() already told the server when the size changed: one resize either way
    if (stick) term.scrollToBottom();
  }
  function sendSize() { sizes++; send({ type: "resize", cols: term.cols, rows: term.rows }); }
  function listen(target, type, fn) { if (!target || !target.addEventListener) return; target.addEventListener(type, fn); offs.push(() => target.removeEventListener(type, fn)); }

  function stop() {
    gen++;
    for (const off of offs) off();
    offs = []; clearTimeout(retry); cancelOpen();
    if (sock) { sock.onclose = null; try { sock.close(); } catch { /* ignore */ } sock = null; }
    if (ro) { ro.disconnect(); ro = null; }
    if (term) { try { term.dispose(); } catch { /* ignore */ } term = null; }
    fit = null; screen.textContent = "";
  }
  function connect(id, g) {
    if (g !== gen || !term) return;
    // lib/transport.js: at once on a Server; after a one-time ticket in Byx Desktop, so a socket that arrives after the tab moved on is closed unused.
    cancelOpen = net.openSocket("/term-ws?id=" + encodeURIComponent(id), (s) => { if (g !== gen || !term) { try { s.close(); } catch { /* ignore */ } return; } misses = 0; wire(s, id, g); },
      () => { if (g === gen && term) { note(net.remote ? "Cannot reach the Server. Trying again..." : "Cannot reach the engine. Trying again..."); retry = setTimeout(() => connect(id, g), Math.min(2000 + misses++ * 1000, 8000)); } });
  }
  function wire(s, id, g) {
    sock = s;
    sock.onopen = () => { msg.hidden = true; sendSize(); };
    sock.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === "csrf") { sockCsrf = typeof m.token === "string" ? m.token : ""; net.setCsrf(m.token); }
      else if (m.type === "hello") { term.reset(); sendSize(); }
      else if (m.type === "out") { const t = term; t.write(m.data, atBottom() ? () => t.scrollToBottom() : undefined); }      // at the bottom, the last row stays in view; scrolled up, the view stays put
      else if (m.type === "exit") term.write("\r\n\x1b[2m[terminal ended]\x1b[0m\r\n");
      else if (m.type === "gone") { msg.hidden = false; msg.textContent = "This terminal no longer exists."; }
    };
    sock.onclose = () => { sock = null; if (g === gen && term) { term.write("\r\n\x1b[2m[disconnected, reconnecting...]\x1b[0m\r\n"); retry = setTimeout(() => connect(id, g), 2000); } };
  }
  return {
    el,
    /** The zoom of this tab (lib/chatZoom.js): the font is 13 px times the level and the terminal refits, so the columns and rows change and the onResize above tells the CLI. Kept for a terminal opened later. */
    setScale(level) {
      scale = level > 0 ? level : 1;
      if (!term) return;
      term.options.fontSize = Math.round(BASE_FONT * scale);
      try { if (fit) fit.fit(); } catch { /* ignore */ }
    },
    show(id) {
      if (curId === id && term) { resync(true); if (!touchOnly()) term.focus(); return; }
      stop(); voice.cancel(); curId = id; const g = gen; msg.hidden = false; msg.textContent = "Loading the terminal viewer...";
      loadXterm().then(fontReady).then(() => {
        if (g !== gen) return;
        const css = getComputedStyle(document.documentElement);
        term = new window.Terminal({ cursorBlink: true, fontSize: Math.round(BASE_FONT * scale), scrollback: 5000, fontFamily: css.getPropertyValue("--mono").trim() || "monospace", theme: { background: css.getPropertyValue("--term-bg").trim() || "#121317", foreground: css.getPropertyValue("--term-tx").trim() || "#e8e9ee" } });
        fit = new window.FitAddon.FitAddon(); term.loadAddon(fit); term.open(screen);
        const refit = () => { try { fit.fit(); } catch { /* ignore */ } };
        // A picture on the clipboard: shrink it, have the server save it, and type "[image: <path>] " into the terminal (no Enter: it stays a draft, like a path in the chat).
        // Captured on the container so it runs before xterm's own text paste; the picture goes over the main socket because /term-ws only takes small frames.
        if (attach) screen.addEventListener("paste", (e) => {
          const files = [...(e.clipboardData ? e.clipboardData.files : [])].filter((f) => f.type && f.type.startsWith("image/"));
          if (!files.length) return;
          e.preventDefault(); e.stopPropagation();
          const id = curId, g2 = gen; note("Attaching the picture...");
          Promise.all(files.slice(0, MAX_IMAGES).map(shrink)).then((imgs) => attach(id, imgs)).then((paths) => {
            if (g2 !== gen || id !== curId) return;
            send({ type: "in", data: paths.map((p) => "[image: " + p + "] ").join("") }); note("");
          }).catch((err) => note("Could not attach the picture: " + String((err && err.message) || err).slice(0, 120), 5000));
        }, true);
        term.attachCustomKeyEventHandler(zoomKeyHandler(keyHandler((d) => send({ type: "in", data: d })), (a) => onZoom(a)));      // Shift/Ctrl/Alt+Enter: a newline (ESC CR), not xterm's plain CR; Ctrl + - 0: zoom, nothing sent
        if (!fontIn) loadFont().then(() => { if (g !== gen || !term || !fontIn) return; term.options.fontFamily += " "; refit(); });      // xterm measures again only when the option changes: a space does that
        refit(); term.onData((d) => send({ type: "in", data: d })); term.onResize((s) => { sizes++; send({ type: "resize", cols: s.cols, rows: s.rows }); });
        // a size change refits once a frame, and not at all while a layout drag lasts (lib/frame.js): one refit when it ends, so the server and claude redraw once
        const onSize = perFrame(() => layoutDrag.after(() => resync(false))); ro = new ResizeObserver(() => onSize.push()); ro.observe(screen);
        // Looking at this terminal again (the tab is shown, the phone wakes, the window gets the focus) tells the server our size again; showing the tab or waking the page also shows the last row
        listen(document, "visibilitychange", () => { if (document.visibilityState === "visible") resync(true); });
        listen(window, "pageshow", () => resync(true)); listen(window, "focus", () => resync(false));      // the window back in focus: the size again, but a view scrolled up stays where it is
        msg.textContent = "Connecting..."; connect(id, g);
      }).catch((e) => { if (g === gen) { msg.hidden = false; msg.textContent = "Could not load the terminal viewer: " + e.message; } });
    },
    hide() { voice.cancel(); stop(); curId = null; msg.hidden = false; msg.textContent = "Opens when you choose this tab."; },
  };
}
