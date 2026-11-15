// Tiny DOM helper: h("div", { class: "x", onClick: fn }, child, [more children]) -> element.
// Text is always added as text nodes (never innerHTML), so nothing from a chat message can inject markup.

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
      else if (k === "style" && typeof v === "object") Object.assign(el.style, v);
      else if (k === "dataset") Object.assign(el.dataset, v);
      else if (k.length > 2 && k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v);
      else el.setAttribute(k, v === true ? "" : String(v));
    }
  }
  return append(el, kids);
}

/** put(el, a, b, null, [c]) = append that skips null/false (the native el.append would print "null"). */
export const put = (el, ...kids) => append(el, kids);

export const clear =(el) => { el.textContent = ""; return el; };
