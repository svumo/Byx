// Markdown used by the chat: fenced code (with a copy button), headings, bullet / numbered / task lists, quotes, rules, pipe tables,
// paragraphs, and inline **bold**, *italic*, ~~strike~~, `code` and links. The parser is pure (testable in node);
// renderMarkdown() turns the blocks into DOM and never uses innerHTML, so message text can never inject markup.

// One token at a time: code first (nothing inside it is parsed), then links, bare URLs, bold, strike, italic.
const INLINE = /(`[^`\n]+`|\[[^\]\n]+\]\([^)\s]+\)|https?:\/\/[^\s<>()\[\]]*[^\s<>()\[\].,;:!?'"]|\*\*[^*\n]+\*\*|__[^_\n]+__|~~[^~\n]+~~|(?<![\w*])\*(?![\s*])[^*\n]*?[^\s*]\*(?![\w*])|(?<![\w_])_(?![\s_])[^_\n]*?[^\s_]_(?![\w_]))/;
const SAFE_HREF = /^(https?:\/\/|mailto:)/i;

// A link to another note in the same folder ([x](other.md), nothing else in the address: no path, no scheme, no "..") when the caller asks for them
// (opts.noteLinks): the Memory preview opens those itself. Anywhere else such a link stays plain text.
const NOTE_HREF = /^[A-Za-z0-9][\w.-]*\.md$/i;

export function parseInline(text, opts) {
  const notes = !!(opts && opts.noteLinks);
  return String(text).split(INLINE).filter((t) => t !== "" && t !== undefined).map((t) => {
    if (t.length > 2 && t.startsWith("`") && t.endsWith("`")) return { t: "code", v: t.slice(1, -1) };
    if (t.length > 4 && ((t.startsWith("**") && t.endsWith("**")) || (t.startsWith("__") && t.endsWith("__")))) return { t: "b", v: t.slice(2, -2) };
    if (t.length > 4 && t.startsWith("~~") && t.endsWith("~~")) return { t: "s", v: t.slice(2, -2) };
    const link = /^\[([^\]\n]+)\]\(([^)\s]+)\)$/.exec(t);
    if (link) return SAFE_HREF.test(link[2]) || (notes && NOTE_HREF.test(link[2]) && !link[2].includes("..")) ? { t: "a", v: link[1], href: link[2] } : { t: "text", v: link[1] };
    if (/^https?:\/\//i.test(t)) return { t: "a", v: t, href: t };
    if (t.length > 2 && ((t[0] === "*" && t.endsWith("*")) || (t[0] === "_" && t.endsWith("_")))) return { t: "i", v: t.slice(1, -1) };
    return { t: "text", v: t };
  });
}

const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
const isSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());
const FENCE = /^\s*(`{3,}|~{3,})\s*([\w+#.-]*)/;
const HEAD = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const ITEM = /^(\s*)([-*+]|\d{1,4}[.)])\s+(.*)$/;

export function parseMarkdown(text, opts) {
  const lines = String(text).replace(/\r\n?/g, "\n").split("\n"), blocks = [];
  let buf = [];
  const flush = () => { if (buf.length) { blocks.push({ type: "p", inlines: parseInline(buf.join("\n"), opts) }); buf = []; } };
  for (let k = 0; k < lines.length;) {
    const l = lines[k], f = FENCE.exec(l);
    if (f) {                                       // a fence runs to its closing fence (or the end: an unclosed fence still renders as code)
      flush();
      const close = new RegExp("^\\s*" + f[1][0] + "{" + f[1].length + ",}\\s*$"), body = [];
      k++; while (k < lines.length && !close.test(lines[k])) body.push(lines[k++]);
      k++;
      blocks.push(f[2] ? { type: "code", text: body.join("\n"), lang: f[2] } : { type: "code", text: body.join("\n") });
      continue;
    }
    if (!l.trim()) { flush(); k++; continue; }
    let m;
    if ((m = HEAD.exec(l))) { flush(); blocks.push({ type: "h", level: m[1].length, inlines: parseInline(m[2], opts) }); k++; continue; }
    if (RULE.test(l) && !buf.length) { blocks.push({ type: "hr" }); k++; continue; }
    if (isRow(l) && k + 1 < lines.length && isSep(lines[k + 1])) {
      flush();
      let e = k + 2; while (e < lines.length && isRow(lines[e])) e++;
      blocks.push({ type: "table", head: cells(l).map((c) => parseInline(c, opts)), rows: lines.slice(k + 2, e).map((r) => cells(r).map((c) => parseInline(c, opts))) });
      k = e; continue;
    }
    if (QUOTE.test(l)) {
      flush(); const inner = [];
      while (k < lines.length && QUOTE.test(lines[k])) inner.push(QUOTE.exec(lines[k++])[1]);
      blocks.push({ type: "quote", blocks: parseMarkdown(inner.join("\n"), opts) });
      continue;
    }
    if ((m = ITEM.exec(l))) {
      flush();
      const ordered = /\d/.test(m[2]), items = [], base = m[1].length;
      while (k < lines.length) {
        const it = ITEM.exec(lines[k]);
        if (it && /\d/.test(it[2]) === ordered || it && it[1].length > base) {
          let body = it[3], task = null; const tm = /^\[([ xX])\]\s+(.*)$/.exec(body);
          if (tm) { task = tm[1] !== " "; body = tm[2]; }
          items.push({ depth: Math.min(3, Math.floor(Math.max(0, it[1].length - base) / 2)), text: body, task });
          k++;
        } else if (lines[k].trim() && /^\s{2,}\S/.test(lines[k]) && items.length) { items[items.length - 1].text += "\n" + lines[k].trim(); k++; }      // a continuation line of the item above
        else break;
      }
      blocks.push({ type: ordered ? "ol" : "ul", start: ordered ? parseInt(m[2], 10) || 1 : undefined, items: items.map((i) => ({ depth: i.depth, task: i.task, inlines: parseInline(i.text, opts) })) });
      continue;
    }
    buf.push(l); k++;
  }
  flush();
  return blocks;
}

function inlineNodes(h, inlines) {
  return inlines.map((x) => x.t === "code" ? h("code", null, x.v) : x.t === "b" ? h("b", null, x.v) : x.t === "i" ? h("em", null, x.v) : x.t === "s" ? h("s", null, x.v)
    : x.t === "a" ? (SAFE_HREF.test(x.href) ? h("a", { href: x.href, target: "_blank", rel: "noopener noreferrer" }, x.v) : h("a", { href: x.href, class: "md-note" }, x.v)) : x.v);      // a note link stays in the page
}

function copyBtn(h, text) {
  const b = h("button", { type: "button", class: "md-copy", "aria-label": "Copy code", title: "Copy" }, "Copy");
  b.addEventListener("click", () => {
    const done = (ok) => { b.textContent = ok ? "Copied" : "Copy failed"; setTimeout(() => { b.textContent = "Copy"; }, 1400); };
    try { navigator.clipboard.writeText(text).then(() => done(true), () => done(false)); } catch { done(false); }
  });
  return b;
}

function renderBlocks(h, box, blocks) {
  for (const b of blocks) {
    if (b.type === "code") box.append(h("div", { class: "md-code" }, h("div", { class: "md-code-h" }, h("span", null, b.lang || "code"), copyBtn(h, b.text)), h("pre", null, h("code", null, b.text))));
    else if (b.type === "p") box.append(h("p", null, ...inlineNodes(h, b.inlines)));
    else if (b.type === "h") box.append(h("h" + Math.min(6, b.level + 1), { class: "md-h md-h" + b.level }, ...inlineNodes(h, b.inlines)));      // h2..h6: the chat title owns the page's h1
    else if (b.type === "hr") box.append(h("hr", null));
    else if (b.type === "quote") { const q = h("blockquote", null); renderBlocks(h, q, b.blocks); box.append(q); }
    else if (b.type === "ul" || b.type === "ol") box.append(h(b.type, b.type === "ol" && b.start !== 1 ? { start: String(b.start) } : null, ...b.items.map((i) =>
      h("li", { class: (i.depth ? "md-d" + i.depth : "") + (i.task != null ? " md-task" : "") || null }, i.task != null ? h("span", { class: "md-box" + (i.task ? " on" : ""), "aria-label": i.task ? "done" : "not done" }, i.task ? "✓" : "") : null, ...inlineNodes(h, i.inlines)))));
    else if (b.type === "table") box.append(h("div", { class: "tw" }, h("table", null,
      h("thead", null, h("tr", null, ...b.head.map((c) => h("th", null, ...inlineNodes(h, c))))),
      h("tbody", null, ...b.rows.map((r) => h("tr", null, ...r.map((c) => h("td", null, ...inlineNodes(h, c)))))))));
  }
}

/** Renders `text` into `box` (replacing its content). `h` is the DOM helper from lib/dom.js. */
export function renderMarkdown(h, box, text, opts) {
  box.textContent = "";
  renderBlocks(h, box, parseMarkdown(text, opts));
  return box;
}
