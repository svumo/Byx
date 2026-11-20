// The /btw side card above the composer: questions about this chat's session, answered by a forked, tool-less Claude (v2/btw.js). It never goes into the chat
// or the terminal, and it works while Claude is busy. Answers are plain text through the chat's markdown renderer (no innerHTML). Per terminal, last 20 kept on
// the server, so a reload or a second device sees them too.
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { renderMarkdown } from "../lib/markdown.js";
import { costText, upsertExchange, btwErrorText } from "../lib/btw.js";

const ASK_MS = 6 * 60 * 1000;                       // a little over the server's own 5 minute limit

/** ws: { call }, flash(kind, text). */
export function createSideChat({ ws, flash = () => {} }) {
  const lists = new Map(), spents = new Map(), promoting = new Set();   // terminal id -> exchanges, oldest first / what its side questions cost so far / exchanges being turned into a chat
  let id = null, openCard = true;
  const el = h("section", { class: "side", "aria-label": "Side questions", hidden: true });

  const mine = () => lists.get(id) || [];
  const set = (tid, list) => { lists.set(tid, list); if (tid === id) draw(); };
  const noteSpent = (tid, r) => { if (r && typeof r.spent === "number") spents.set(tid, r.spent); };

  async function load(tid) {
    const r = await ws.call({ type: "v2_btw_list", id: tid }, 8000);
    if (r && r.type === "v2_btw_list" && Array.isArray(r.exchanges)) { noteSpent(tid, r); const have = lists.get(tid) || [], keep = have.filter((x) => x.state === "working" && !r.exchanges.some((y) => y.id === x.id)); set(tid, [...r.exchanges, ...keep].slice(-20)); }
  }
  /** Ask a side question for the terminal on screen. Returns false when it was not started. */
  function ask(question) {
    const tid = id; if (!tid) return false;
    const tmp = { id: "local-" + Date.now(), q: question, state: "working", at: Date.now() };
    set(tid, [...(lists.get(tid) || []), tmp].slice(-20)); openCard = true;
    ws.call({ type: "v2_btw_ask", id: tid, text: question }, ASK_MS).then((r) => {
      const without = (lists.get(tid) || []).filter((x) => x.id !== tmp.id);
      if (r && r.type === "v2_btw_done" && r.exchange) { noteSpent(tid, r); set(tid, upsertExchange(without, r.exchange)); return; }
      const why = btwErrorText(r);
      if (r && r.code === "busy") { set(tid, without); if (tid === id) flash("err", why); return; }                     // refused: nothing was recorded server-side
      set(tid, [...without, { ...tmp, state: "error", error: why }].slice(-20));
    });
    return true;
  }
  const cancel = () => { ws.call({ type: "v2_btw_cancel", id }, 8000); };
  const dismiss = () => { const tid = id; set(tid, []); ws.call({ type: "v2_btw_clear", id: tid }, 8000); };
  // "New chat from this": the server starts a chat in the same folder and account that begins with this question and answer, and the page opens it.
  function promote(x) {
    const tid = id; if (!tid || promoting.has(x.id)) return;
    promoting.add(x.id); draw();
    ws.call({ type: "v2_btw_promote", id: tid, exchange: x.id }, 60000).then((r) => {
      promoting.delete(x.id); draw();
      if (r && r.type === "v2_btw_promoted" && r.terminal && r.terminal.id) { location.hash = "#/sessions/" + encodeURIComponent(r.terminal.id); return; }
      flash("err", btwErrorText(r));
    });
  }
  const copy = (text) => { try { navigator.clipboard.writeText(text).then(() => flash("", "Copied."), () => flash("err", "Could not copy.")); } catch { flash("err", "Could not copy."); } };

  function row(x) {
    const body = x.state === "working" ? h("div", { class: "side-w" }, h("span", { class: "dot dot--running" }), h("span", null, "Reading the session…"), h("span", { class: "grow" }), h("button", { type: "button", class: "btn", onClick: cancel }, "Cancel"))
      : x.state === "error" ? h("div", { class: "side-e", role: "alert" }, x.error || "The side question failed.")
        : (() => { const a = h("div", { class: "side-a" }); renderMarkdown(h, a, x.a || ""); return a; })();
    const foot = x.state === "done" ? h("div", { class: "side-f" }, costText(x.cost) ? h("span", null, costText(x.cost)) : null, h("span", { class: "grow" }), h("button", { type: "button", class: "btn", disabled: promoting.has(x.id), title: "Starts a new chat in this folder from this question and answer (it does not carry this chat's history)", onClick: () => promote(x) }, promoting.has(x.id) ? "Starting…" : "New chat from this"), h("button", { type: "button", class: "iconbtn", "aria-label": "Copy the answer", title: "Copy", onClick: () => copy(x.a || "") }, icon("copy", 14))) : null;
    return h("div", { class: "side-x" }, h("div", { class: "side-q" }, h("b", null, "/btw "), x.q), body, foot);
  }
  function draw() {
    clear(el);
    const list = mine(); el.hidden = !id || !list.length; if (el.hidden) return;
    const working = list.some((x) => x.state === "working");
    el.append(h("div", { class: "side-h" }, h("b", null, "Side questions"), h("span", { class: "side-n" }, "not added to the chat" + (costText(spents.get(id)) ? " · " + costText(spents.get(id)) + " spent" : "")), h("span", { class: "grow" }),
      h("button", { type: "button", class: "iconbtn", "aria-label": openCard ? "Fold the side questions" : "Show the side questions", title: openCard ? "Fold" : "Show", onClick: () => { openCard = !openCard; draw(); } }, icon(openCard ? "minus" : "plus", 14)),
      h("button", { type: "button", class: "iconbtn", "aria-label": "Clear the side questions", title: working ? "Cancel and clear" : "Clear", onClick: dismiss }, icon("x", 14))));
    if (openCard) el.append(h("div", { class: "side-l" }, ...list.map(row)));
  }

  return {
    el, ask,
    /** The terminal on screen changed (or the socket came back): show its list and fetch the server's. */
    show(tid) { if (tid !== id) { id = tid; draw(); if (tid) load(tid); } },
    reload() { if (id) load(id); },
  };
}
