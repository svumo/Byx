// The Web tab's pure parts: state from the server's v2_web_* messages, what to say about it, and turning the person's mouse and keys into the messages the
// server expects. No DOM, so it is tested in node (test/v2-webview.test.js). The server (v2/livebrowser.js) re-checks every number it is sent.
export const VIEW = { w: 1280, h: 800 };
const LOG_MAX = 40;

/** One chat's browser as the page knows it. */
export const blank = () => ({ w: VIEW.w, h: VIEW.h, open: false, starting: false, url: "", title: "", loading: false, paused: false, busy: false, error: "", reason: "", log: [] });

/** Folds one server message into the state of its chat. Unknown messages and other chats' messages change nothing (the same object comes back). */
export function reduceWeb(prev, m) {
  if (!m || typeof m.type !== "string") return prev;
  if (m.type === "v2_web_state") {
    if (m.open === false) return { ...blank(), error: m.error || "", reason: m.reason || "" };
    if (m.starting) return { ...(prev.open ? prev : blank()), open: true, starting: true, error: "" };
    return { ...prev, w: m.w > 0 ? m.w : prev.w, h: m.h > 0 ? m.h : prev.h, open: true, starting: false, error: "", reason: "", url: m.url || "", title: m.title || "", loading: !!m.loading, paused: !!m.paused, busy: !!m.busy, log: Array.isArray(m.log) ? m.log.slice(-LOG_MAX) : prev.log };
  }
  if (m.type === "v2_web_log" && m.entry) return { ...prev, log: [...prev.log, m.entry].slice(-LOG_MAX) };
  if (m.type === "v2_web_error") return { ...prev, error: String(m.error || "") };
  return prev;
}

/** The one line above the screen: who is driving and what is going on. */
export function statusOf(st) {
  if (!st.open) return { kind: "closed", text: st.error || st.reason || "No browser is open for this chat." };
  if (st.starting) return { kind: "busy", text: "Starting the browser…" };
  if (st.paused) return { kind: "you", text: "You are driving. The agent waits until you hand back." };
  if (st.busy) return { kind: "agent", text: "The agent is working…" };
  if (st.loading) return { kind: "busy", text: "Loading…" };
  return { kind: "idle", text: "Watching. The agent can use this browser." };
}

/** The line under the live view: who drives now (only "The agent is driving" while it is), and what Take over / Hand back does. */
export function explainOf(st) {
  if (st.paused) return "You are driving. The agent waits until you hand back.";
  if (st.busy) return "The agent is driving. Take over to sign in or click yourself.";
  return "The agent uses this browser when it needs it. Take over to sign in or click yourself.";
}

/** The point on the page (`view`: its size in CSS pixels, which the server reports and can change) that a pointer over the picture means. `rect` is the picture's box on screen. Clamped to the page. */
export function mapPoint(rect, clientX, clientY, view = VIEW) {
  if (!rect || !(rect.width > 0) || !(rect.height > 0)) return { x: 0, y: 0 };
  const cl = (v, hi) => Math.min(hi, Math.max(0, v));
  return { x: Math.round(cl((clientX - rect.left) / rect.width * view.w, view.w)), y: Math.round(cl((clientY - rect.top) / rect.height * view.h, view.h)) };
}

/** A key event (or anything shaped like one) as the server's key message. `text` is set only for a plain printable key, so Ctrl+A and friends stay shortcuts. */
export function keyMsg(e, down) {
  const plain = typeof e.key === "string" && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey;
  return { t: "key", down: !!down, key: String(e.key || ""), code: String(e.code || ""), text: plain ? e.key : "", vk: Number.isInteger(e.keyCode) ? e.keyCode : 0, mods: { Alt: !!e.altKey, Control: !!e.ctrlKey, Meta: !!e.metaKey, Shift: !!e.shiftKey } };
}
export const BUTTONS = ["left", "middle", "right"];
export const mouseMsg = (type, p, button, clicks) => ({ t: "mouse", type, x: p.x, y: p.y, button: BUTTONS[button] || "left", clicks: clicks || 1 });
export const wheelMsg = (p, dx, dy) => ({ t: "mouse", type: "wheel", x: p.x, y: p.y, dx: Math.max(-3000, Math.min(3000, Math.round(dx || 0))), dy: Math.max(-3000, Math.min(3000, Math.round(dy || 0))) });

/** Small, steady labels for the address bar: the host of a page, or what is there instead. */
export function hostOf(url) {
  try { const u = new URL(url); return u.protocol === "about:" ? "" : u.host; } catch { return ""; }
}
