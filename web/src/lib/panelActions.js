// What the details panel's buttons do beyond drawing (the Overview's Compact now / Carry on in a new chat, the Chats tab's New chat in this folder, Copy path),
// over the page's own socket: the same messages the rest of Byx sends. Made once in app.js and handed to the panel and each split window; tested in node
// (test/v2-details-view.test.js) with a fake socket and bus.
//   compact(id)        sends /compact to the chat, as typing it in the composer would (v2_term_send)
//   carryOn(session)   "Carry on in a new chat" on the chat's own account (v2_term_carry_on: a new chat with a note of the last turns, the header's account menu does the same)
//   newChat(session)   a new chat in the same folder, on the same account and the default of that account's model list (v2_term_create with cwd; lib/newChatModels.js newChatMessage)
//   copy(text)         the clipboard
// Each resolves { ok, error? }; carryOn and newChat open the new chat when the server answers with its id, and settle with an error when no answer comes
// within waitMs (a lost reply must not leave the button on "Starting...").
import { carryOnMessage } from "./termControls.js";
import { newChatMessage } from "./newChatModels.js";
import { modelKind } from "./accounts.js";
import { listFor } from "./modelList.js";

const rid = (p) => p + "-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);

/** deps: { ws: { send(m) -> bool, call(m, ms) -> Promise }, bus: { on(type, fn) }, nav(hash), clipboard?, waitMs? } */
export function createPanelActions({ ws, bus, nav, clipboard = (typeof navigator !== "undefined" && navigator.clipboard) || null, waitMs = 20000 }) {
  const waiting = new Map();      // rid -> resolve: a carry-on or new chat waiting for the server's answer
  const settle = (m, ok) => {
    const done = m && waiting.get(m.rid); if (!done) return;
    waiting.delete(m.rid);
    if (ok && m.terminal && m.terminal.id) { nav("#/sessions/" + encodeURIComponent(m.terminal.id)); done({ ok: true, id: m.terminal.id }); }
    else done({ ok: false, error: (m && m.error) || (ok ? "The server did not say which chat it started." : "Could not start the new chat.") });
  };
  if (bus) { bus.on("v2_term_created", (m) => settle(m, true)); bus.on("v2_term_error", (m) => settle(m, false)); }
  const start = (msg) => new Promise((resolve) => {
    const timer = setTimeout(() => { if (waiting.get(msg.rid) !== done) return; waiting.delete(msg.rid); resolve({ ok: false, error: "The server did not answer. The chat may still start: look for it in the chat list." }); }, waitMs);
    const done = (r) => { clearTimeout(timer); resolve(r); };
    waiting.set(msg.rid, done);
    if (!ws.send(msg)) { waiting.delete(msg.rid); done({ ok: false, error: "Not connected to the server. Try again in a moment." }); }
  });
  return {
    async compact(id) {
      if (!id) return { ok: false, error: "No chat." };
      const r = await ws.call({ type: "v2_term_send", id, text: "/compact" }, 20000);
      if (r && r.type === "v2_term_ack" && r.ok !== false) return { ok: true };
      return { ok: false, error: (r && r.code === "busy") ? "The chat is busy. Try again when the turn is over." : (r && r.error) || "Could not send /compact." };
    },
    carryOn(session) {
      if (!session || !session.id) return Promise.resolve({ ok: false, error: "No chat." });
      return start(carryOnMessage(session.id, session.account || "", rid("carry")));
    },
    newChat(session) {
      if (!session || !session.cwd) return Promise.resolve({ ok: false, error: "This chat has no folder." });
      let msg; try { msg = newChatMessage({ account: session.account || "", kind: modelKind(session.account || ""), list: listFor("", session.account || ""), project: session.cwd, model: "", name: "New chat", rid: rid("here") }); }
      catch (e) { return Promise.resolve({ ok: false, error: String(e.message || e) }); }
      return start(msg);
    },
    async copy(text) {
      try { if (!clipboard) throw new Error("none"); await clipboard.writeText(String(text || "")); return { ok: true }; } catch { return { ok: false, error: "Could not copy." }; }
    },
  };
}
