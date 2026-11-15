// Markdown subset used by the chat. Ported from public/app.js (md/inline) so v2 renders messages exactly like the
// current console: fenced code, paragraphs, **bold**, `code` and pipe tables. The parser is pure (testable in node);
// render() turns the blocks into DOM and never uses innerHTML, so message text can never inject markup.

export function parseInline(text) {
  return String(text).split(/(`[^`\n]+`|\*\*[^*\n]+\*\*)/).filter((t) => t !== "").map((t) => {
    if (t.startsWith("`") && t.endsWith("`") && t.length > 2) return { t: "code", v: t.slice(1, -1) };
    if (t.startsWith("**") && t.endsWith("**") && t.length > 4) return { t: "b", v: t.slice(2, -2) };
    return { t: "text", v: t };
  });
}

const isRow = (l) => /^\s*\|.*\|\s*$/.test(l);
const isSep = (l) => /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/.test(l);
const cells = (l) => l.trim().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

export function parseMarkdown(text) {
  const blocks = [];
  String(text).split(/```/).forEach((part, i) => {
    if (i % 2) {                                   // inside a fence: drop the language line
      const nl = part.indexOf("\n");
      blocks.push({ type: "code", text: (nl >= 0 ? part.slice(nl + 1) : part).replace(/\n$/, "") });
      return;
    }
    part.split(/\n{2,}/).forEach((para) => {
      if (!para.trim()) return;
      const lines = para.trim().split("\n");
      let buf = [];
      const flush = () => { if (buf.length) { blocks.push({ type: "p", inlines: parseInline(buf.join("\n")) }); buf = []; } };
      for (let k = 0; k < lines.length;) {
        if (isRow(lines[k]) && k + 1 < lines.length && isSep(lines[k + 1])) {
          flush();
          let e = k + 2; while (e < lines.length && isRow(lines[e])) e++;
          blocks.push({ type: "table", head: cells(lines[k]).map(parseInline), rows: lines.slice(k + 2, e).map((r) => cells(r).map(parseInline)) });
          k = e;
        } else buf.push(lines[k++]);
      }
      flush();
    });
  });
  return blocks;
}

function inlineNodes(h, inlines) {
  return inlines.map((x) => (x.t === "code" ? h("code", null, x.v) : x.t === "b" ? h("b", null, x.v) : x.v));
}

/** Renders parsed blocks into `box` (replacing its content). `h` is the DOM helper from lib/dom.js. */
export function renderMarkdown(h, box, text) {
  box.textContent = "";
  for (const b of parseMarkdown(text)) {
    if (b.type === "code") box.append(h("pre", null, h("code", null, b.text)));
    else if (b.type === "p") box.append(h("p", null, ...inlineNodes(h, b.inlines)));
    else box.append(h("div", { class: "tw" }, h("table", null,
      h("thead", null, h("tr", null, ...b.head.map((c) => h("th", null, ...inlineNodes(h, c))))),
      h("tbody", null, ...b.rows.map((r) => h("tr", null, ...r.map((c) => h("td", null, ...inlineNodes(h, c)))))))));
  }
  return box;
}
