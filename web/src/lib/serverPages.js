// A Linked Server's own pages in Byx Desktop (spec 4 and 7). A Server can offer pages beyond Byx's own; which ones, and their names, come from that Server only:
// GET PAGES_PATH with the paired device's access token answers { pages: [...], actions: [...] }. This app draws them only when featureOn() allows each one for that
// Server (its hello names the capability, it is linked, and its own switch in Settings › Servers is on), so with the switch off, or for a Server that offers
// none (public Byx answers 404 here), nothing of them shows and nothing is asked.
// A page opens as that Server's own console page in a frame (ui/serverPage.js): FRAMED_PATH on the Server's origin, cross-origin to this app, so the page holds no
// handle to this app's shell or its other Servers. The page asks this window for the device's access token by postMessage (FRAME_MSG; checked on both sides by origin
// and window) and every request it makes carries that token, so the Server checks the device and its scope (Full control or Read only) on each one.
//   readPages(json)                  a Server's answer, checked: pages [{ id, label, hash, gate, icon, badge }] (icon: a name in lib/icons.js, or "") and chat actions [{ id, label, hash, gate }]
//   serverNav(machines, got, storage) the sidebar's entries for every Linked Server whose pages may show (dest "srv/<machine>/<page>")
//   pageOf(st, storage)              the page the route names, when it may show: { machine, page } or null
//   chatActions(m, got, storage)     a chat's actions on that Server ("{term}" in the hash is the chat's terminal id)
//   framedUrl(origin, hash)          the address of a Server page in the frame, or "" for anything that is not a Linked Server's page
//   createServerPages(o)             asks each switched-on, connected Server for its pages, again every POLL_MS and when a page says it changed something
import { featureOn, serverGate, serverSwitchOn, offersPrivate, serverOrigin, serverLinked } from "./features.js";
import { isServerOrigin } from "./transport.js";

export const PAGES_PATH = "/api/v2/server-pages";
export const FRAMED_PATH = "/framed";
export const FRAME_MSG = "byx:framed";
export const POLL_MS = 30000;
export const ROUTE = "srv";
const ID_RE = /^[a-z][a-z0-9-]{0,30}$/;
const HASH_RE = /^#\/[A-Za-z0-9._~/?=&%{}-]{0,200}$/;
const TERM_RE = /^t\d{1,8}$/;
const ICON_RE = /^[a-z][a-zA-Z0-9]{0,20}$/;
const text = (/** @type {unknown} */ v, /** @type {number} */ max) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max) : "");

/** @typedef {{ text: string, kind: "need" | "live" | "", hash: string }} Badge */
/** @typedef {{ id: string, label: string, hash: string, gate: string, icon: string, badge: Badge | null }} Page */
/** @typedef {{ id: string, label: string, hash: string, gate: string }} Action */
/** @typedef {{ pages: Page[], actions: Action[] }} Pages */

/** @param {any} b @returns {Badge | null} */
function badgeOf(b) {
  if (!b || typeof b !== "object") return null;
  const t = text(b.text, 40); if (!t) return null;
  return { text: t, kind: b.kind === "need" || b.kind === "live" ? b.kind : "", hash: typeof b.hash === "string" && HASH_RE.test(b.hash) && !b.hash.includes("{") ? b.hash : "" };
}
/** A Server's answer, checked (nothing from it is trusted to be well formed): at most 8 pages and 4 chat actions, ids unique. @param {any} j @returns {Pages} */
export function readPages(j) {
  const out = /** @type {Pages} */ ({ pages: [], actions: [] }), ids = new Set(), aids = new Set();
  for (const p of j && Array.isArray(j.pages) ? j.pages : []) {
    if (!p || typeof p !== "object" || typeof p.id !== "string" || !ID_RE.test(p.id) || ids.has(p.id)) continue;
    const label = text(p.label, 40), hash = typeof p.hash === "string" && HASH_RE.test(p.hash) && !p.hash.includes("{") ? p.hash : "";
    if (!label || !hash || typeof p.gate !== "string") continue;
    ids.add(p.id); out.pages.push({ id: p.id, label, hash, gate: p.gate, icon: typeof p.icon === "string" && ICON_RE.test(p.icon) ? p.icon : "", badge: badgeOf(p.badge) });
    if (out.pages.length >= 8) break;
  }
  for (const a of j && Array.isArray(j.actions) ? j.actions : []) {
    if (!a || typeof a !== "object" || typeof a.id !== "string" || !ID_RE.test(a.id) || aids.has(a.id)) continue;
    const label = text(a.label, 60), hash = typeof a.hash === "string" && HASH_RE.test(a.hash) && a.hash.includes("{term}") ? a.hash : "";
    if (!label || !hash || typeof a.gate !== "string") continue;
    aids.add(a.id); out.actions.push({ id: a.id, label, hash, gate: a.gate });
    if (out.actions.length >= 4) break;
  }
  return out;
}

/** The route of one Server page. @param {string} machine @param {string} page */
export const pageHash = (machine, page) => "#/" + ROUTE + "/" + encodeURIComponent(machine) + "/" + encodeURIComponent(page);

/** The address of a Server page in the frame: that Server's origin, FRAMED_PATH and the page's own route. "" for anything else. @param {string} origin @param {string} hash */
export function framedUrl(origin, hash) {
  if (!isServerOrigin(origin) || typeof hash !== "string" || !HASH_RE.test(hash) || hash.includes("{")) return "";
  return origin + FRAMED_PATH + hash;
}
/** A chat action's route for one chat (its terminal id on that Server), or "". @param {Action} a @param {string} term */
export const actionHash = (a, term) => (a && TERM_RE.test(String(term)) ? a.hash.split("{term}").join(String(term)) : "");

/**
 * The sidebar's entries: every page each Linked Server offers that featureOn allows for it (its capability, linked, its switch on). A badge shows only while it is connected.
 * Each entry also says which Server it is on (sub: build choice, so a Server's page never reads as this computer's).
 * @param {any[]} machines @param {Record<string, Pages>} got  by origin @param {any} storage
 */
export function serverNav(machines, got, storage) {
  const shown = [];
  for (const m of machines || []) {
    if (!serverLinked(m) || !got || !got[serverOrigin(m)]) continue;
    const g = serverGate(m, storage), pages = got[serverOrigin(m)].pages.filter((p) => featureOn(p.gate, g));
    if (pages.length) shown.push({ m, pages });
  }
  return shown.flatMap(({ m, pages }) => pages.map((p) => ({ dest: ROUTE + "/" + m.id + "/" + p.id, href: pageHash(m.id, p.id), label: p.label, icon: p.icon, sub: m.name, title: p.label + " on " + m.name,
    badge: m.status === "connected" ? p.badge : null, badgeHref: p.badge && p.badge.hash ? pageHash(m.id, p.id) + "?to=" + encodeURIComponent(p.badge.hash) : "", machine: m.id, page: p.id })));
}

/** The page the route names, when it may show (else null): { machine, page, hash } (hash: the page's own route, or the badge's when the route asks for it). @param {any} st @param {any} storage */
export function pageOf(st, storage) {
  const r = st && st.route;
  if (!r || r.dest !== ROUTE || !r.id || !r.sub) return null;
  const m = (st.machines || []).find((x) => x && x.id === r.id);
  if (!serverLinked(m)) return null;
  const got = st.serverPages && st.serverPages[serverOrigin(m)], page = got ? got.pages.find((p) => p.id === r.sub) : null;
  if (!page || !featureOn(page.gate, serverGate(m, storage))) return null;
  const to = typeof r.to === "string" && page.badge && page.badge.hash === r.to ? r.to : page.hash;
  return { machine: m, page, hash: to };
}

/** A chat's actions on its Server, when they may show. @param {any} m @param {Record<string, Pages>} got @param {any} storage @returns {Action[]} */
export function chatActions(m, got, storage) {
  if (!serverLinked(m) || !got || !got[serverOrigin(m)]) return [];
  const g = serverGate(m, storage);
  return got[serverOrigin(m)].actions.filter((a) => featureOn(a.gate, g));
}

/**
 * The pages of every Linked Server whose switch is on: asked when it is connected (and its hello names a private capability), again every POLL_MS and on refresh(origin).
 * Switched off, unlinked or gone: its pages are dropped at once. onChange(got) with the pages by origin.
 * @param {{ sessionOf: (id: string) => any, storage: any, onChange: (got: Record<string, Pages>) => void, everyMs?: number,
 *   setTimer?: (fn: () => void, ms: number) => any, clearTimer?: (t: any) => void }} o
 */
export function createServerPages({ sessionOf, storage, onChange, everyMs = POLL_MS, setTimer = (fn, ms) => setInterval(fn, ms), clearTimer = (t) => clearInterval(t) }) {
  /** @type {Map<string, Pages>} */ const got = new Map();
  /** @type {Map<string, any>} */ let byOrigin = new Map();
  const asking = new Set();
  let timer = null, sig = "";
  const keep = (/** @type {any} */ m) => serverLinked(m) && offersPrivate(m.features) && serverSwitchOn(storage, serverOrigin(m));
  const emit = () => { const o = Object.fromEntries(got); const s = JSON.stringify(o); if (s !== sig) { sig = s; onChange(o); } };
  async function ask(/** @type {any} */ m) {
    const o = serverOrigin(m);
    if (asking.has(o)) return;
    const s = sessionOf(m.id); if (!s || !s.net) return;
    asking.add(o);
    let j = null; try { j = await s.net.getJson(PAGES_PATH); } catch { j = null; }
    asking.delete(o);
    if (!keep(byOrigin.get(o))) { got.delete(o); emit(); return; }      // switched off (or unlinked) while it asked
    if (j) got.set(o, readPages(j)); else if (!got.has(o)) got.set(o, { pages: [], actions: [] });
    emit();
  }
  function tickAll() { for (const m of byOrigin.values()) if (keep(m) && m.status === "connected") ask(m); }
  return {
    /** The machines changed (lib/machines.js list), or a switch did. @param {any[]} machines */
    update(machines) {
      const before = byOrigin; byOrigin = new Map((machines || []).filter((m) => m && serverOrigin(m)).map((m) => [serverOrigin(m), m]));
      for (const o of [...got.keys()]) if (!keep(byOrigin.get(o))) got.delete(o);
      for (const [o, m] of byOrigin) if (keep(m) && m.status === "connected" && (!got.has(o) || (before.get(o) || {}).status !== "connected")) ask(m);
      if (!timer && [...byOrigin.values()].some(keep)) timer = setTimer(tickAll, everyMs);
      if (timer && ![...byOrigin.values()].some(keep)) { clearTimer(timer); timer = null; }
      emit();
    },
    /** Ask one Server again now (a page said it changed something). @param {string} origin */
    refresh(origin) { const m = byOrigin.get(origin); if (keep(m) && m.status === "connected") ask(m); },
    pages: () => Object.fromEntries(got),
    stop() { if (timer) clearTimer(timer); timer = null; got.clear(); byOrigin = new Map(); emit(); },
  };
}
