// Tiny DOM helper: h("div", { class: "x", onClick: fn }, child, [more children]) -> element.
// Text is always added as text nodes (never innerHTML), so nothing from a chat message can inject markup.
// The page's ONLY markup parser is svgEl() below (icons and the Byx mark); everything it is given is escaped, a number, or checked against a short list of drawing tags.
// h() also refuses what could run script from an attribute: string "on..." handlers, srcdoc, and a link or source whose address is a javascript: / vbscript: / data:text one.

/** Text made safe to put inside markup or an attribute value. */
export const escapeHtml = (s) => String(s).replace(/[&<>"'`]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;", "`": "&#96;" }[c]));

/** Is this address one an attribute may hold? Relative and #/ paths, http(s), mailto, and a picture as data: (png, jpeg, gif, webp). Control characters and spaces are removed before the check, as a browser does. */
export function safeUrl(v) {
  const s = String(v).replace(/[\u0000-\u0020\u007f-\u009f]/g, "");
  if (/^(javascript|vbscript|data|file|blob|filesystem|view-source|chrome|chrome-extension|devtools):/i.test(s)) return /^data:image\/(png|jpe?g|gif|webp);base64,[a-z0-9+/=]*$/i.test(s);
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(s);
  return !scheme || /^(https?|mailto|tel)$/i.test(scheme[1]);
}
const URL_ATTRS = new Set(["href", "src", "action", "formaction", "xlink:href", "poster", "data", "cite", "background", "ping"]);
const SVG_TAGS = new Set(["svg", "path", "circle", "rect", "g", "line", "polyline", "polygon", "ellipse"]);

/** The one place that parses markup: an <svg> built from a class, a size, a view box and drawing shapes. cls and box are escaped, size must be a number, and the shapes may only use drawing tags
 *  with no event, link or style-sheet attribute (they are constants in the code, and this stops a mistake from becoming script). */
export function svgEl(cls, size, box, inner, attrs = "") {
  const shapes = String(inner || "");
  for (const m of shapes.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9:-]*)/g)) if (!SVG_TAGS.has(m[1].toLowerCase())) throw new Error("svgEl: tag not allowed: " + m[1]);
  if (/\son[a-z]+\s*=|href\s*=|javascript:|<\s*script|<!/i.test(shapes)) throw new Error("svgEl: attribute not allowed");
  const t = document.createElement("template");
  t.innerHTML = '<svg class="' + escapeHtml(cls) + '" viewBox="' + escapeHtml(box) + '" width="' + Number(size) + '" height="' + Number(size) + '"' + attrs + ' aria-hidden="true" focusable="false">' + shapes + "</svg>";
  return t.content.firstChild;
}

export function append(el, kids) {
  for (const k of kids.flat(Infinity)) {
    if (k == null || k === false) continue;
    el.append(k.nodeType ? k : document.createTextNode(String(k)));
  }
  return el;
}

export function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  if (props) {
    for (const [k, v] of Object.entries(props)) {
      if (v == null || v === false) continue;
      if (k === "class") el.className = v;
      else if (k === "style" && typeof v === "object") { for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith("--") && el.style.setProperty) el.style.setProperty(sk, String(sv)); else el.style[sk] = sv; } }      // a custom property (--d) needs setProperty
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k.length > 2 && k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
      else if (/^on/i.test(k) || /^srcdoc$/i.test(k)) continue;                                    // an event handler written as text, or a page inside the page: never from data
      else if (URL_ATTRS.has(k.toLowerCase()) && v !== true && !safeUrl(v)) continue;                // a link or source that would run script
      else el.setAttribute(k, v === true ? "" : String(v));
    }
  }
  return append(el, kids);
}

/** put(el, a, b, null, [c]) = append that skips null/false (the native el.append would print "null"). */
export const put = (el, ...kids) => append(el, kids);

export const clear =(el) => { el.textContent = ""; return el; };
