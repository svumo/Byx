// A Linked Server's own page in Byx Desktop (lib/serverPages.js): the Server's console page for it, in a frame on that Server's origin.
// The header says what it is and where it runs (the Server's own name for the page, and its location tag), with Reload. The frame is cross-origin to this app:
// it cannot reach this window, the shell or another Server, and sandbox keeps it from moving this window or opening one of its own.
// The hand-off (frameLink): the page says "ready" (or "need-token" when its token is about to run out or was refused), and only a message from that very frame and
// that Server's origin gets an answer: the device's access token for that Server, posted to that origin only. The page may also say "changed" (ask the Server for its
// pages again: a badge moved), "open-chat" (a chat on that Server: it opens here, in the app's own chat view) and "done" (a chat action's sheet is finished).
// Nothing from the Server is markup: names go in as text, the frame's address is checked (framedUrl).
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { sidebarToggle, modal } from "../components.js";
import { framedUrl, FRAME_MSG, pageOf, actionHash } from "../lib/serverPages.js";
import { remoteId } from "../lib/machines.js";
import { serverOrigin } from "../lib/features.js";
import { locTag } from "./remoteChat.js";

const TERM_RE = /^t\d{1,8}$/;
const SANDBOX = "allow-scripts allow-same-origin allow-forms allow-modals allow-downloads";      // no allow-top-navigation, no allow-popups: it never moves or opens a window

/**
 * Answer one frame's messages. tokenFor(origin, fresh) -> { token, expiresAt } (the shell's access token for that Server). on(d): every other message of that frame.
 * @param {{ frame: HTMLIFrameElement, origin: string, tokenFor: (origin: string, fresh: boolean) => Promise<{ token: string, expiresAt?: number }>, on?: (d: any) => void, theme?: () => string, accent?: () => string, win?: any }} o
 */
export function frameLink({ frame, origin, tokenFor, on = () => {}, theme = () => "", accent = () => "", win = globalThis }) {
  const listener = (/** @type {MessageEvent} */ e) => {
    if (!e || e.source !== frame.contentWindow || e.origin !== origin) return;      // only that frame, only that Server
    const d = e.data;
    if (!d || typeof d !== "object" || d.channel !== FRAME_MSG || typeof d.type !== "string") return;
    if (d.type === "ready" || d.type === "need-token") {
      tokenFor(origin, d.type === "need-token" && d.fresh === true).then(
        (t) => { const w = frame.contentWindow; if (w && t && typeof t.token === "string") w.postMessage({ channel: FRAME_MSG, type: "token", token: t.token, expiresAt: Number(t.expiresAt) || 0, theme: theme(), accent: accent() }, origin); },
        () => { const w = frame.contentWindow; if (w) w.postMessage({ channel: FRAME_MSG, type: "no-token" }, origin); });
      return;
    }
    on(d);
  };
  win.addEventListener("message", listener);
  return { stop: () => win.removeEventListener("message", listener) };
}

/** The frame for a Server page. Not shown until its page has loaded with its styles: until then the browser paints an empty frame white. @param {string} title @param {string} src */
const frameEl = (title, src) => {
  const f = h("iframe", { class: "srvpage-frame srvpage-frame--loading", title, src, sandbox: SANDBOX, referrerpolicy: "no-referrer", allow: "clipboard-write" });
  f.addEventListener("load", () => f.classList.remove("srvpage-frame--loading"));
  return f;
};

/**
 * getState: the app's state (route, machines, serverPages). tokenFor: as frameLink. storage: where the per-Server switches are (localStorage).
 * onChanged(origin): ask that Server for its pages again. nav(hash). theme(), accent(): the look this app shows ("dark" | "light", "#rrggbb"), passed to the page. win: where messages arrive (the window).
 * @param {{ getState: () => any, tokenFor: (origin: string, fresh: boolean) => Promise<any>, storage: any, onChanged?: (origin: string) => void, nav?: (hash: string) => void, theme?: () => string, accent?: () => string, win?: any }} o
 */
export function createServerPage({ getState, tokenFor, storage, onChanged = () => {}, nav = (hash) => { location.hash = hash; }, theme = () => "", accent = () => "", win = globalThis }) {
  const head = h("header", { class: "chat-head srvpage-head" }), body = h("div", { class: "srvpage-body" });
  const el = h("section", { class: "srvpage", "aria-label": "Server page" }, head, body);
  let cur = "", headSig = "", link = null, frame = null, machineId = "";
  const drop = () => { if (link) link.stop(); link = null; frame = null; cur = ""; clear(body); };
  const onMsg = (/** @type {any} */ d) => {
    if (d.type === "changed") { const m = (getState().machines || []).find((x) => x.id === machineId); if (m) onChanged(serverOrigin(m)); }
    else if (d.type === "open-chat" && TERM_RE.test(String(d.term))) nav("#/sessions/" + encodeURIComponent(remoteId(machineId, String(d.term))));
  };
  function update(st) {
    const p = pageOf(st, storage);
    if (!p) {
      drop(); headSig = "";
      put(clear(head), sidebarToggle(), h("div", { class: "chat-title" }, h("b", null, "Not available")));
      body.append(h("div", { class: "empty-note srvpage-none" }, "This page is not available here. It shows when its Server is linked and connected."));
      return;
    }
    const m = p.machine, origin = serverOrigin(m), src = framedUrl(origin, p.hash);
    const hs = [m.id, m.name, m.status, p.page.label].join("|");
    if (hs !== headSig) {
      headSig = hs;
      put(clear(head), sidebarToggle(), h("div", { class: "chat-title" }, h("b", null, p.page.label), h("div", { class: "chat-sub" }, locTag({ name: m.name, status: m.status, reach: m.status === "connected" }, true))),
        h("span", { class: "grow" }),
        h("button", { class: "iconbtn", type: "button", "aria-label": "Reload this page", title: "Reload this page", onClick: () => { drop(); update(getState()); } }, icon("refresh", 16)));
    }
    if (!src) { drop(); body.append(h("div", { class: "empty-note srvpage-none" }, "This page's address is not one this app opens.")); return; }
    if (src === cur && frame) return;
    if (frame && m.id === machineId && cur.split("#")[0] === src.split("#")[0]) { cur = src; frame.src = src; return; }      // the same Server: only the page's route changes
    drop(); machineId = m.id; cur = src;
    frame = /** @type {HTMLIFrameElement} */ (frameEl(p.page.label + " on " + m.name, src));
    link = frameLink({ frame, origin, tokenFor, on: onMsg, theme, accent, win });
    body.append(frame);
  }
  return { el, update, hide() { drop(); headSig = ""; } };
}

/**
 * A chat action (lib/serverPages.js chatActions: its label and route come from the Server) in a sheet over the chat: that Server's page for this chat, in a frame.
 * "done" closes it; "open-chat" closes it and opens that chat here (a chat that moved). Returns { close }.
 * @param {{ machine: any, action: import("../lib/serverPages.js").Action, term: string, tokenFor: (origin: string, fresh: boolean) => Promise<any>, nav?: (hash: string) => void, onChanged?: (origin: string) => void, theme?: () => string, accent?: () => string, win?: any }} o
 */
export function openServerSheet({ machine, action, term, tokenFor, nav = (hash) => { location.hash = hash; }, onChanged = () => {}, theme = () => "", accent = () => "", win = globalThis }) {
  const origin = serverOrigin(machine), src = framedUrl(origin, actionHash(action, term));
  if (!src) return { close() {} };
  const frame = /** @type {HTMLIFrameElement} */ (frameEl(action.label + " on " + machine.name, src));
  let link = null;
  const box = modal({ title: action.label, body: h("div", { class: "srvsheet" }, frame), onClose: () => { if (link) link.stop(); link = null; onChanged(origin); } });
  box.box.classList.add("modal--srvsheet");
  link = frameLink({ frame, origin, tokenFor, theme, accent, win, on: (d) => {
    if (d.type === "done") box.close();
    else if (d.type === "open-chat" && TERM_RE.test(String(d.term))) { box.close(); nav("#/sessions/" + encodeURIComponent(remoteId(machine.id, String(d.term)))); }
    else if (d.type === "changed") onChanged(origin);
  } });
  return { close: () => box.close() };
}
