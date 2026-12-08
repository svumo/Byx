"use strict";
// Code that runs INSIDE the page (sent to the browser with Runtime.evaluate). Written as real functions and turned into text with toString(), so it is
// linted and testable like the rest. Each one takes plain JSON arguments and returns plain JSON. Nothing here may use variables from this file.

/** Numbers every visible control with data-byx-ref and lists them, plus the page text. Refs last until the next snapshot. */
function snapshot(limit) {
  const SEL = 'a[href],button,input,select,textarea,summary,[role=button],[role=link],[role=checkbox],[role=radio],[role=tab],[role=menuitem],[role=option],[role=switch],[contenteditable=""],[contenteditable=true],[onclick],[tabindex]:not([tabindex="-1"])';
  document.querySelectorAll("[data-byx-ref]").forEach((e) => e.removeAttribute("data-byx-ref"));
  const clean = (t, n) => String(t || "").replace(/\s+/g, " ").trim().slice(0, n);
  const out = []; let n = 0, skipped = 0;
  for (const el of document.querySelectorAll(SEL)) {
    const r = el.getBoundingClientRect(), cs = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || cs.visibility === "hidden" || cs.display === "none" || cs.opacity === "0") continue;
    if (el.disabled) continue;
    if (n >= limit) { skipped++; continue; }
    const tag = el.tagName.toLowerCase(), type = (el.getAttribute("type") || "").toLowerCase();
    let name = el.getAttribute("aria-label") || "";
    if (!name && el.labels && el.labels[0]) name = el.labels[0].innerText;
    if (!name) name = (tag === "input" || tag === "textarea") ? (el.placeholder || el.name || "") : (el.innerText || el.value || "");
    if (!name) name = el.title || el.alt || (el.querySelector("img[alt]") && el.querySelector("img[alt]").alt) || "";
    const role = el.getAttribute("role") || (tag === "a" ? "link" : tag === "input" ? (type === "checkbox" || type === "radio" ? type : type === "submit" || type === "button" ? "button" : "textbox") : tag === "textarea" ? "textbox" : tag);
    const o = { ref: ++n, role, name: clean(name, 80) };
    if (tag === "input" && type && type !== "text") o.type = type;
    if (type === "password") o.secret = true;
    else if ((tag === "input" || tag === "textarea") && el.value) o.value = clean(el.value, 60);
    if (tag === "select") { const s = el.options[el.selectedIndex]; o.value = s ? clean(s.text, 60) : ""; }
    if (el.checked === true) o.checked = true;
    if (tag === "a") { const h = el.getAttribute("href") || ""; o.href = clean(h, 100); }
    if (r.bottom < 0 || r.top > innerHeight) o.offscreen = true;
    el.setAttribute("data-byx-ref", String(n));
    out.push(o);
  }
  const text = clean(document.body ? document.body.innerText : "", 6000);
  return { url: location.href, title: document.title, elements: out, more: skipped, text, scroll: { y: Math.round(scrollY), height: document.documentElement.scrollHeight, view: innerHeight } };
}

/** Scrolls control `ref` into view and says where it is (viewport pixels). null when the ref is gone. */
function locate(ref) {
  const el = document.querySelector('[data-byx-ref="' + String(ref).replace(/[^0-9]/g, "") + '"]');
  if (!el) return null;
  el.scrollIntoView({ block: "center", inline: "center" });
  const r = el.getBoundingClientRect(), tag = el.tagName.toLowerCase();
  const type = (el.getAttribute("type") || "").toLowerCase();
  return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, tag, type, editable: tag === "input" || tag === "textarea" || el.isContentEditable === true, password: type === "password", name: String(el.getAttribute("aria-label") || el.innerText || el.value || el.placeholder || "").replace(/\s+/g, " ").trim().slice(0, 60) };
}

/** Is the focused control a password field? (typing without a ref goes to whatever has focus) */
function focusInfo() {
  const a = document.activeElement;
  if (!a || a === document.body) return { none: true };
  return { password: (a.getAttribute("type") || "").toLowerCase() === "password", editable: a.tagName === "INPUT" || a.tagName === "TEXTAREA" || a.isContentEditable === true };
}

/** Selects everything in the focused or given control, so the next typing replaces it. */
function selectAll(ref) {
  const el = ref ? document.querySelector('[data-byx-ref="' + String(ref).replace(/[^0-9]/g, "") + '"]') : document.activeElement;
  if (el && typeof el.select === "function") el.select();
  else if (el && el.isContentEditable) { const r = document.createRange(); r.selectNodeContents(el); const s = getSelection(); s.removeAllRanges(); s.addRange(r); }
  return !!el;
}

/** A box that shows where the agent is acting. It removes itself. */
function highlight(x, y, w, h, label) {
  let d = document.getElementById("__pi_hl");
  if (d) d.remove();
  d = document.createElement("div"); d.id = "__pi_hl";
  d.style.cssText = "position:fixed;z-index:2147483647;pointer-events:none;border:3px solid #7c5cff;border-radius:6px;background:rgba(124,92,255,.14);box-shadow:0 0 0 2px rgba(255,255,255,.7);transition:opacity .3s;left:" + Math.max(0, x - w / 2 - 3) + "px;top:" + Math.max(0, y - h / 2 - 3) + "px;width:" + (w + 6) + "px;height:" + (h + 6) + "px";
  if (label) { const t = document.createElement("span"); t.textContent = label; t.style.cssText = "position:absolute;left:-3px;top:-24px;background:#7c5cff;color:#fff;font:600 12px system-ui,sans-serif;padding:2px 8px;border-radius:5px;white-space:nowrap"; d.appendChild(t); }
  (document.documentElement || document.body).appendChild(d);
  setTimeout(() => { d.style.opacity = "0"; setTimeout(() => d.remove(), 350); }, 900);
  return true;
}

/** Does the page text contain `text`? */
function hasText(text) { return (document.body ? document.body.innerText : "").toLowerCase().includes(String(text).toLowerCase()); }

const call = (fn, ...args) => "(" + fn.toString() + ")(" + args.map((a) => JSON.stringify(a)).join(",") + ")";

module.exports = { snapshot, locate, focusInfo, selectAll, highlight, hasText, call };
