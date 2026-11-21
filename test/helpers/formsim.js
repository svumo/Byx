// A simulated Claude Code AskUserQuestion form for tests (v2-formanswer, v2-termbridge). It follows what real runs of Claude Code 2.1.x did (header of v2/form-answer.js)
// and draws the same layout as the captured screens (test/fixtures/v2-term/screens), so the parser and the key sequence are tested together.
const RIGHT = "[C", LEFT = "[D", DOWN = "[B";
// plan: the screen of a chat in plan mode (Claude Code 2.1.330 draws "Planning: <plan file>" between the header and the tab bar, and its review page has no
// "Ready to submit your answers?" line; the real captures are in screens/*plan*.txt). stuckReview: "1" on the review page is not taken. afterPlan: once submitted, Claude presents its plan.
function sim(qs, { lie = false, deaf = false, plan = false, stuckReview = false, afterPlan = false } = {}) {
  const S = { page: 0, review: false, done: false, text: "", textMode: false, cursor: 1, answers: qs.map(() => ({ picks: new Set(), text: "" })), log: [] };
  const q = () => qs[S.page], multi = () => !!q().multiSelect, otherN = () => q().options.length + 1;
  const advance = () => { S.textMode = false; S.cursor = 1; if (S.page < qs.length - 1) S.page++; else if (qs.length === 1 && !multi()) S.done = true; else S.review = true; };
  const ansText = (i) => [...[...S.answers[i].picks].sort().map((j) => qs[i].options[j].label), ...(S.answers[i].text ? [S.answers[i].text] : [])].join(", ");
  function rows() {
    if (S.done) return afterPlan ? ["● Answered Claude's questions:", "", "  ────────────────────────────────────────────────────────────", "   Exit plan mode?", "", "    Claude wants to exit plan mode", "", "    ❯ 1. Yes, and switch to default (ask each time) for this session", "      2. No"] : ["● User answered Claude's questions:", "", "❯ "];
    const r = [], tabs = qs.map((x, i) => (S.answers[i].picks.size || S.answers[i].text ? "☒ " : "☐ ") + x.header).join("  ");
    if (qs.length > 1) r.push("▍ " + qs.map((x) => x.header).join("  ·  "));
    if (plan) r.push("─".repeat(100), "Planning: C:\\Users\\you\\.claude\\plans\\example-plan-of-aaaaaaaa-0000-4000-8000-", "000000000001.md");
    r.push("─".repeat(100), "←  " + tabs + "  ✔ Submit  →");
    if (S.review) {
      r.push("Review your answers");
      qs.forEach((x, i) => { r.push(" ● " + x.question, "   → " + (lie ? "Something else" : ansText(i))); });
      if (!plan) r.push("Ready to submit your answers?");
      r.push("❯ 1. Submit answers", "  2. Cancel"); return r;
    }
    const a = S.answers[S.page];
    r.push("", q().question, "");
    q().options.forEach((o, i) => { const n = i + 1; r.push((S.cursor === n ? "❯ " : "  ") + n + ". " + (multi() ? (a.picks.has(i) ? "[✔] " : "[ ] ") : "") + o.label, "     " + (o.description || "desc")); });
    const on = otherN(); r.push((S.cursor === on ? "❯ " : "  ") + on + ". " + (multi() ? (a.text ? "[✔] " : "[ ] ") : "") + (a.text || (multi() ? "Type something" : "Type something.")));
    if (multi()) r.push((S.cursor === "submit" ? "❯    " : "     ") + "Submit");
    r.push("─".repeat(100), "  " + (on + 1) + ". Chat about this", "", "Enter to select · Tab/Arrow keys to navigate · Esc to cancel");
    return r;
  }
  function key(k) {
    S.log.push(k); if (deaf) return;
    const a = S.answers[S.page];
    if (S.done) return;
    if (S.review) { if (k === "1" && !stuckReview) S.done = true; return; }
    if (S.textMode) {
      if (k === DOWN) { S.textMode = false; S.cursor = multi() ? "submit" : S.cursor; return; }
      if (k === "\r") { if (!multi()) { a.text = S.text; advance(); } return; }
      if (k === RIGHT) return;
      S.text += k; if (multi()) a.text = S.text; return;
    }
    if (/^[1-9]$/.test(k)) {
      const n = +k;
      if (n === otherN()) { S.cursor = n; S.textMode = true; S.text = ""; return; }
      if (n <= q().options.length) { if (multi()) { a.picks.has(n - 1) ? a.picks.delete(n - 1) : a.picks.add(n - 1); } else { a.picks.add(n - 1); advance(); } }
      return;
    }
    if (k === DOWN) { if (S.cursor === otherN() && multi()) S.cursor = "submit"; else if (typeof S.cursor === "number") { S.cursor++; if (S.cursor === otherN() && multi()) S.textMode = true; } return; }
    if (k === LEFT) { S.cursor = 1; if (S.page > 0) S.page--; return; }
    if (k === RIGHT) { if (multi() && S.cursor === "submit") return; advance(); return; }
    if (k === "\r" && multi() && S.cursor === "submit") advance();
  }
  return { S, rows, key };
}
const Q = {
  colour: { question: "Which colour?", header: "Colour", multiSelect: false, options: [{ label: "Red" }, { label: "Green" }, { label: "Blue" }] },
  size: { question: "Which size?", header: "Size", multiSelect: false, options: [{ label: "Small" }, { label: "Large" }] },
  top: { question: "Which toppings?", header: "Toppings", multiSelect: true, options: [{ label: "Cheese" }, { label: "Ham" }, { label: "Olives" }] },
};

module.exports = { sim, Q, RIGHT, LEFT, DOWN };
