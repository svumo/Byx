"use strict";
// A small DOM for tests that build web/src screens and components in node (no browser): elements with attributes, classList, dataset, children,
// text, events that bubble, focus, and querySelector(All) for simple selectors (tag, .class, #id, [attr], [attr="v"], descendant spaces, commas).
// install() puts a document on globalThis (and CustomEvent, innerWidth, innerHeight) and returns a restore function.

class Text {
  constructor(s) { this.nodeType = 3; this.data = String(s); this.parentNode = null; }
  get textContent() { return this.data; }
  set textContent(v) { this.data = String(v); }
  remove() { if (this.parentNode) this.parentNode._drop(this); }
}

class Elem {
  constructor(doc, tag) {
    this.ownerDocument = doc; this.nodeType = 1; this.tagName = String(tag).toUpperCase(); this.localName = String(tag).toLowerCase();
    this.attributes = new Map(); this.childNodes = []; this.parentNode = null; this._ls = {}; this.style = {}; this.disabled = false;
    const self = this;
    this.dataset = new Proxy({}, {
      get: (_t, k) => (typeof k === "string" ? self.getAttribute("data-" + k.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase())) ?? undefined : undefined),
      set: (_t, k, v) => { self.setAttribute("data-" + String(k).replace(/[A-Z]/g, (c) => "-" + c.toLowerCase()), String(v)); return true; },
      ownKeys: () => [...self.attributes.keys()].filter((a) => a.startsWith("data-")).map((a) => a.slice(5).replace(/-([a-z])/g, (_m, c) => c.toUpperCase())),
      getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
    });
    this.classList = {
      contains: (c) => self.className.split(/\s+/).includes(c),
      add: (...cs) => { const s = new Set(self.className.split(/\s+/).filter(Boolean)); cs.forEach((c) => s.add(c)); self.className = [...s].join(" "); },
      remove: (...cs) => { self.className = self.className.split(/\s+/).filter((c) => c && !cs.includes(c)).join(" "); },
      toggle: (c, on) => { const has = self.classList.contains(c), want = on === undefined ? !has : !!on; if (want && !has) self.classList.add(c); if (!want && has) self.classList.remove(c); return want; },
    };
    if (this.localName === "template") { const frag = new Elem(doc, "#fragment"); this.content = frag; }
  }
  get className() { return this.attributes.get("class") || ""; }
  set className(v) { this.attributes.set("class", String(v)); }
  get id() { return this.attributes.get("id") || ""; }
  get children() { return this.childNodes.filter((n) => n.nodeType === 1); }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get hidden() { return this.attributes.has("hidden"); }
  set hidden(v) { if (v) this.attributes.set("hidden", ""); else this.attributes.delete("hidden"); }
  setAttribute(k, v) { if (k === "disabled") this.disabled = true; this.attributes.set(String(k), String(v)); }
  getAttribute(k) { return this.attributes.has(k) ? this.attributes.get(k) : null; }
  hasAttribute(k) { return this.attributes.has(k); }
  removeAttribute(k) { if (k === "disabled") this.disabled = false; this.attributes.delete(k); }
  set innerHTML(s) {      // only for svgEl(): the icon markup becomes one <svg> element with its class and aria-hidden
    const t = this.localName === "template" ? this.content : this; t.childNodes = [];
    const m = /^<([a-z]+)([^>]*)>/i.exec(String(s));
    if (m) { const e = new Elem(this.ownerDocument, m[1]); for (const a of m[2].matchAll(/([a-z-]+)="([^"]*)"/gi)) e.setAttribute(a[1], a[2]); t._add(e); }
  }
  _add(n) { if (n.parentNode) n.parentNode._drop(n); n.parentNode = this; this.childNodes.push(n); }
  _blurIn(n) { const d = this.ownerDocument; if (d && d.activeElement && n.contains && n.contains(d.activeElement)) d.activeElement = d.body; }      // a browser drops the focus of an element that leaves the page
  _drop(n) { const i = this.childNodes.indexOf(n); if (i >= 0) this.childNodes.splice(i, 1); this._blurIn(n); n.parentNode = null; }
  append(...kids) { for (const k of kids) this._add(k && k.nodeType ? k : new Text(k)); }
  appendChild(k) { this._add(k); return k; }
  replaceChildren(...kids) { for (const c of this.childNodes) { this._blurIn(c); c.parentNode = null; } this.childNodes = []; this.append(...kids); }
  insertBefore(k, ref) { if (!ref) return this.appendChild(k); if (k.parentNode) k.parentNode._drop(k); const i = this.childNodes.indexOf(ref); k.parentNode = this; if (i < 0) this.childNodes.push(k); else this.childNodes.splice(i, 0, k); return k; }
  get nextSibling() { const p = this.parentNode; if (!p) return null; const i = p.childNodes.indexOf(this); return p.childNodes[i + 1] || null; }
  prepend(...kids) { const cur = this.childNodes.slice(); this.childNodes = []; this.append(...kids); for (const c of cur) this.childNodes.push(c); }
  remove() { if (this.parentNode) this.parentNode._drop(this); }
  replaceWith(n) { const p = this.parentNode; if (!p) return; p.insertBefore(n, this); p._drop(this); }
  contains(n) { for (let x = n; x; x = x.parentNode) if (x === this) return true; return false; }
  get textContent() { return this.childNodes.map((c) => c.textContent).join(""); }
  set textContent(v) { for (const c of this.childNodes) { this._blurIn(c); c.parentNode = null; } this.childNodes = []; if (v !== "" && v != null) this._add(new Text(v)); }
  addEventListener(t, f, o) { const m = o === true || (o && o.capture) ? (this._cl = this._cl || {}) : this._ls; (m[t] = m[t] || []).push(f); }
  removeEventListener(t, f) { this._ls[t] = (this._ls[t] || []).filter((x) => x !== f); }
  dispatchEvent(e) {
    if (!e.stopPropagation) e = makeEvent(e.type, e);      // a plain { type, ... } gets an event's methods, as in a browser
    e.target = e.target || this;
    const chain = []; for (let n = this; n; n = n.parentNode) chain.unshift(n);      // capture listeners first, from the top down
    for (const n of chain) { if (e._stop) break; e.currentTarget = n; for (const f of ((n._cl || {})[e.type] || []).slice()) f(e); }
    for (let n = this; n && !e._stop; n = n.parentNode) { e.currentTarget = n; for (const f of (n._ls[e.type] || []).slice()) f(e); }
    if (!e._stop && this.ownerDocument) { for (const f of (this.ownerDocument._ls[e.type] || []).slice()) f(e); }
    return !e.defaultPrevented;
  }
  click() { if (!this.disabled) this.dispatchEvent(makeEvent("click")); }
  focus() { this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  get offsetHeight() { return 0; } get offsetWidth() { return 0; }
  matches(sel) { return sel.split(",").some((s) => matchChain(this, s.trim().split(/\s+/))); }
  closest(sel) { for (let n = this; n && n.nodeType === 1; n = n.parentNode) if (n.matches(sel)) return n; return null; }
  querySelectorAll(sel) { const out = []; walk(this, (n) => { if (n !== this && n.matches(sel)) out.push(n); }); return out; }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

function walk(n, f) { f(n); for (const c of n.childNodes) if (c.nodeType === 1) walk(c, f); }
function matchOne(el, s) {
  const parts = s.match(/(^[a-z0-9-]+|\*)|\.[\w-]+|#[\w-]+|\[[^\]]+\]/gi) || [];
  if (parts.join("") !== s) throw new Error("mini-dom: selector not supported: " + s);
  return parts.every((p) => {
    if (p === "*") return true;
    if (p[0] === ".") return el.classList.contains(p.slice(1));
    if (p[0] === "#") return el.id === p.slice(1);
    if (p[0] === "[") { const m = /^\[([\w-]+)(?:="?([^"\]]*)"?)?\]$/.exec(p); if (!m) throw new Error("mini-dom: " + p); return m[2] === undefined ? el.hasAttribute(m[1]) : el.getAttribute(m[1]) === m[2]; }
    return el.localName === p.toLowerCase();
  });
}
function matchChain(el, chain) {
  if (!matchOne(el, chain[chain.length - 1])) return false;
  let rest = chain.slice(0, -1), n = el.parentNode;
  while (rest.length && n && n.nodeType === 1) { if (matchOne(n, rest[rest.length - 1])) rest = rest.slice(0, -1); n = n.parentNode; }
  return rest.length === 0;
}
function makeEvent(type, init = {}) {
  return { type, bubbles: true, defaultPrevented: false, _stop: false, ...init, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this._stop = true; } };
}

function createDocument() {
  const doc = { _ls: {}, activeElement: null };
  doc.createElement = (t) => new Elem(doc, t);
  doc.createTextNode = (s) => new Text(s);
  doc.addEventListener = (t, f) => { (doc._ls[t] = doc._ls[t] || []).push(f); };
  doc.removeEventListener = (t, f) => { doc._ls[t] = (doc._ls[t] || []).filter((x) => x !== f); };
  doc.dispatchEvent = (e) => { for (const f of (doc._ls[e.type] || []).slice()) f(e); return true; };
  doc.body = doc.createElement("body"); doc.activeElement = doc.body;
  doc.documentElement = doc.createElement("html");
  return doc;
}

/** Put a fresh document on globalThis; returns restore(). */
function install() {
  const keys = ["document", "CustomEvent", "innerWidth", "innerHeight"];
  const prev = Object.fromEntries(keys.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const doc = createDocument();
  Object.assign(globalThis, { document: doc, innerWidth: 1280, innerHeight: 800 });
  globalThis.CustomEvent = class { constructor(type, o = {}) { Object.assign(this, makeEvent(type), { detail: o.detail }); } };
  return () => { for (const k of keys) { if (prev[k]) Object.defineProperty(globalThis, k, prev[k]); else delete globalThis[k]; } };
}

/** A key press on el (bubbles, can be prevented). */
const key = (el, k, init = {}) => el.dispatchEvent(makeEvent("keydown", { key: k, ...init }));

module.exports = { install, createDocument, makeEvent, key };
