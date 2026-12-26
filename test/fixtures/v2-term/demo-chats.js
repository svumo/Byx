"use strict";
// More chats for the README pictures (demo-data.js merges them): a fuller sidebar and Fleet page, over four projects and every account of the demo set. Each chat is written
// once, as turns of steps, and both its transcript (the Chat tab) and its terminal screen (the Terminal tab) are drawn from that, so the two always tell the same story.
//   build(now) -> { terminals, screens }

const HOME = "/home/you/projects/", WIDE = 72;
const E = "\x1b[", R = E + "0m", sgr = (code) => (s) => E + code + "m" + s + R;
const dim = sgr("2"), grn = sgr("32"), red = sgr("31"), cyn = sgr("36"), bold = sgr("1"), org = sgr("38;5;173");
const cut = (s, n) => ([...s].length > n ? [...s].slice(0, n - 1).join("") + "…" : s);
/** Text broken into lines of at most n characters, at spaces. */
function wrap(s, n) {
  const out = [];
  for (const para of s.split("\n")) { let line = ""; for (const w of para.split(" ")) { if (line && (line + " " + w).length > n) { out.push(line); line = w; } else line = line ? line + " " + w : w; } out.push(line); }
  return out;
}

// A step: [kind, what it was on, what came back, "running" when it has not ended]. kind: Read, Grep, Bash, Edit (back: [old, new]), Write (back: the text)
const LIST = [
  { id: "t7", name: "Import bank exports in OFX format", project: "ledgerline", account: "copilot-work", model: "claude-sonnet-5.5", status: "running", at: [26, 9.4, 0], turns: [
    { ask: "Which file formats can the import command read today?", steps: [["Grep", "enum Format", "src/import/mod.rs:6:pub enum Format { Csv, Qif }"]], say: "Two: CSV and QIF. The format is picked from the file's extension in \x60src/import/mod.rs\x60." },
    { ask: "Add OFX, the format my bank exports. Keep the same Row type.", steps: [["Read", "src/import/qif.rs", "61 lines"], ["Write", "src/import/ofx.rs", "use super::Row;\n\npub fn parse(text: &str) -> Result<Vec<Row>> {\n    transactions(text).map(row_from).collect()\n}"], ["Edit", "src/import/mod.rs", ["pub enum Format { Csv, Qif }", "pub enum Format { Csv, Qif, Ofx }"]], ["Bash", "cargo test import", "running", "running"]], say: "QIF already returns Row, so OFX can sit beside it with the same signature." }] },
  { id: "t8", name: "Paginate the item list", project: "pantry-api", account: "work", model: "claude-opus-5-6", status: "needs_you", at: [22, 6, 3], question: true, turns: [
    { ask: "How many rows does GET /items return at most?", steps: [["Read", "app/routes/items.py", "31 lines"]], say: "There is no limit: it returns every row in the table." },
    { ask: "Add pagination, 50 per page.", steps: [["Grep", "client.get('/items')", "tests/test_items.py:18\ntests/test_items.py:41"], ["Read", "tests/test_items.py", "64 lines"], ["AskUserQuestion", "Cursor or page numbers?", "running", "running"]], say: "Two tests read the plain list, so the shape of the answer matters. One question before I start." }] },
  { id: "t9", name: "Write the guide to budget files", project: "fieldnotes", account: "personal", model: "claude-sonnet-5-5", status: "idle", at: [140, 96, 88], turns: [
    { ask: "Outline a guide to the budget file format, for people who have never seen one.", steps: [["Read", "../ledgerline/README.md", "112 lines"], ["Grep", "title:", "content/guides/first-report.md:2:title: Your first report\ncontent/guides/install.md:2:title: Install"]], say: "Four parts: what the file is, a five-line example, the columns one by one, and three common mistakes." },
    { ask: "Good. Write it and link it from the start page.", steps: [["Write", "content/guides/budget-files.md", "---\ntitle: Budget files\n---\n\nA budget file is a plain CSV with one row per transaction."], ["Edit", "content/index.md", ["- [Your first report](guides/first-report.md)", "- [Your first report](guides/first-report.md)\n- [Budget files](guides/budget-files.md)"]], ["Bash", "npm run check-links", "checked 48 links, 0 broken"]], say: "The guide is in, linked from the start page, and all 48 links resolve." }] },
  { id: "t10", name: "Find the broken links in the docs", project: "fieldnotes", account: "deepseek", model: "deepseek-chat", status: "idle", at: [210, 180, 171], turns: [
    { ask: "List every broken link in content/.", steps: [["Bash", "npm run check-links", "checked 47 links, 3 broken\ncontent/guides/install.md:14\ncontent/guides/install.md:31\ncontent/faq.md:9"]], say: "Three are broken: two in the install guide and one in the FAQ." },
    { ask: "Fix them. The install page moved to guides/.", steps: [["Edit", "content/guides/install.md", ["](../setup.md)", "](first-report.md)"]], ["Edit", "content/faq.md", ["](install.md)", "](guides/install.md)"]], ["Bash", "npm run check-links", "checked 47 links, 0 broken"]], say: "All three are fixed and the checker passes." }] },
  { id: "t11", name: "Speed up the CSV import", project: "ledgerline", account: "codex", model: "auto", status: "idle", at: [330, 300, 288], turns: [
    { ask: "Importing a year of transactions takes 4 seconds. Where does the time go?", steps: [["Bash", "cargo bench import", "import/12k rows   4.08 s"], ["Read", "src/csv.rs", "74 lines"]], say: "Each row builds its own date parser. That is most of the 4 seconds." },
    { ask: "Fix that and show me the new number.", steps: [["Edit", "src/csv.rs", ["let fmt = DateFormat::parse(FMT)?;", "let fmt = DATE_FORMAT.get_or_init(parse_format);"]], ["Bash", "cargo bench import", "import/12k rows   0.31 s"]], say: "Down from 4.08 s to 0.31 s for the same 12,000 rows. The output is identical." }] },
  { id: "t12", name: "Plan the offline mode", project: "tidepool", account: "work", model: "claude-opus-5-6", status: "needs_you", at: [19, 14, 5], plan: true, turns: [
    { ask: "What happens today when tidepool loses its connection?", steps: [["Grep", "catch", "src/hooks/useForecast.ts:31:  .catch(() => setData(null))"]], say: "The forecast is cleared and the page shows an empty chart." },
    { ask: "Plan an offline mode that keeps the last forecast.", steps: [["Read", "src/hooks/useForecast.ts", "44 lines"], ["Read", "vite.config.ts", "7 lines"], ["ExitPlanMode", "", "running", "running"]], say: "I have what I need. The plan is ready for you." }] },
  { id: "t13", name: "Add rate limits to the public routes", project: "pantry-api", account: "copilot", model: "claude-sonnet-5.5", status: "running", at: [12, 7.7, 0], turns: [
    { ask: "Which routes work without a login?", steps: [["Grep", "public=True", "app/routes/items.py:9\napp/routes/health.py:5"]], say: "Two: the item list and the health check." },
    { ask: "Limit the item list to 60 requests a minute per address.", steps: [["Read", "app/main.py", "38 lines"], ["Write", "app/limits.py", "from time import monotonic\n\nWINDOW, LIMIT = 60, 60"], ["Edit", "app/routes/items.py", ["@router.get('', public=True)", "@router.get('', public=True, limit=per_minute(60))"]], ["Bash", "pytest -q tests/test_limits.py", "running", "running"]], say: "The health check stays open, so monitoring keeps working." }] },
  { id: "t14", name: "Add a dark style to the radar map", project: "tidepool", account: "personal", model: "claude-sonnet-5-5", status: "idle", at: [400, 380, 371], turns: [
    { ask: "The radar map stays white in dark mode. Where is its style set?", steps: [["Grep", "mapStyle", "src/components/RadarMap.tsx:12:  const mapStyle = 'light';"]], say: "In \x60RadarMap.tsx\x60, as a fixed value." },
    { ask: "Follow the theme.", steps: [["Edit", "src/components/RadarMap.tsx", ["const mapStyle = 'light';", "const mapStyle = useTheme();"]], ["Bash", "npx vitest run", "24 passed"], ["Bash", "git commit -am \"feat(map): follow the theme\"", "[main a71b3c0] feat(map): follow the theme"]], say: "The map follows the theme now, and all 24 tests pass. Committed as \x60a71b3c0\x60." }] },
];

const KIND = { personal: "claude", work: "claude", deepseek: "claude", copilot: "copilot", "copilot-work": "copilot", codex: "codex" };
const PLAN = "# Offline mode\n\n1. Keep the last forecast per city in IndexedDB, with the time it was fetched\n2. Show it at once, then refresh it when the network answers\n3. Say \"From 14:20, offline\" above the chart while there is no connection\n4. Tests: a reload without a network, and a forecast older than a day";

/** One step as the chat's transcript has it. */
function block(id, [kind, what, back, state]) {
  const running = state === "running", use = (name, label, input, out) => ({ type: "tool_use", id, name, label, input, status: running ? "running" : "done", result: running ? null : { text: out, isError: false, decision: "once" } });
  if (kind === "Read") return use("Read", what, { file_path: what }, back);
  if (kind === "Grep") return use("Grep", what, { pattern: what }, back);
  if (kind === "Edit") return use("Edit", what, { file_path: what, old_string: back[0], new_string: back[1] }, "The file " + what + " has been updated.");
  if (kind === "Write") return use("Write", what, { file_path: what, content: back }, "File created successfully at: " + what);
  if (kind === "Bash") return use("Bash", what, { command: what }, back);
  return use(kind, what, kind === "ExitPlanMode" ? { plan: PLAN } : {}, "");
}

const plain = (s) => s.replace(/\x60/g, "");
const added = (s) => "     " + E + "48;5;22m" + " + " + cut(s, WIDE - 9) + E + "K" + R, gone = (s) => "     " + E + "48;5;52m" + " - " + cut(s, WIDE - 9) + E + "K" + R;
const diffOf = (kind, back) => (kind === "Edit" ? [...back[0].split("\n").filter((l) => !back[1].split("\n").includes(l)).map(gone), ...back[1].split("\n").filter((l) => !back[0].split("\n").includes(l)).map(added)] : back.split("\n").filter(Boolean).slice(0, 4).map(added));

function claudeScreen(c, cwd) {
  const model = { "claude-opus-5-6": "Opus 5.6", "claude-sonnet-5-5": "Sonnet 5.5" }[c.model] || c.model;
  const out = [" " + org("▐▛███▛█") + "   " + bold("Claude Code") + " " + dim("v2.1.325"), org("▝▜██████▀") + "  " + model + dim(" · " + (c.account === "work" ? "Claude Team" : c.account === "personal" ? "Claude Pro" : "API key")), " " + org("▝▝   ▝▝") + "   " + dim(cwd), ""];
  const rule = dim("─".repeat(WIDE)), last = c.turns.length - 1;
  c.turns.forEach((t, n) => {
    out.push(...wrap(t.ask, WIDE - 6).map((l, i) => E + "48;5;237m" + (i ? "   " : " ❯ ") + l + E + "K" + R), "");
    const said = wrap(plain(t.say), WIDE - 4).map((l, i) => (i ? "  " : "● ") + l).concat([""]), open = n === last && c.status !== "idle";
    if (open) out.push(...said);
    for (const [kind, what, back, state] of t.steps) {
      if (kind === "ExitPlanMode" || kind === "AskUserQuestion") continue;
      const name = { Grep: "Search", Edit: "Update" }[kind] || kind;
      out.push((state ? dim("●") : grn("●")) + " " + bold(name) + "(" + cut(kind === "Grep" ? "pattern: \"" + what + "\"" : what, WIDE - 14) + ")");
      if (state) out.push(dim("  ⎿  ") + dim("Running…"));
      else if (kind === "Edit" || kind === "Write") out.push(dim("  ⎿  ") + dim((kind === "Edit" ? "Updated " : "Wrote ") + what), ...diffOf(kind, back));
      else out.push(...back.split("\n").map((l, i) => (i ? "     " : dim("  ⎿  ")) + dim(cut(kind === "Read" ? "Read " + l : l, WIDE - 6))));
      out.push("");
    }
    if (!open) out.push(...said);
  });
  if (c.plan) out.push(rule, " " + bold("Ready to code?"), "", " Here is Claude's plan:", ...PLAN.split("\n").filter((l) => l && !l.startsWith("#")).flatMap((l) => wrap(l, WIDE - 6)).map((l) => "   " + l), "", " Would you like to proceed?", " " + cyn("❯ 1. Yes, and auto-accept edits"), "   2. Yes, and manually approve edits", "   3. No, keep planning");
  else if (c.question) out.push(rule, " " + bold("Cursor or page numbers?"), "", " " + cyn("❯ 1. Cursor"), "      " + dim("Stays right while rows are added"), "   2. Page numbers", "      " + dim("Simpler to link to"), "", dim(" Enter to select · Esc to cancel"));
  else out.push(...(c.status === "running" ? [org("✻ Thinking…") + dim(" (21s · esc to interrupt)"), ""] : []), rule, "❯ " + E + "7m " + R, rule, dim("  ? for shortcuts"));
  return out;
}
function copilotScreen(c) {
  const box = (s, w) => [" " + dim("╭" + "─".repeat(w) + "╮"), ...s.map(([t, n]) => " " + dim("│") + " " + t + " ".repeat(w - 1 - n) + dim("│")), " " + dim("╰" + "─".repeat(w) + "╯")];
  const out = ["", ...box([[bold("GitHub Copilot") + dim(" v0.0.354"), 23], [dim("Describe a task to get started."), 31]], 46), ""];
  c.turns.forEach((t, n) => {
    const open = n === c.turns.length - 1 && c.status !== "idle", said = wrap(plain(t.say), WIDE - 4).map((l, i) => (i ? "  " : grn("●") + " ") + l).concat([""]);
    out.push(...wrap(t.ask, WIDE - 6).map((l, i) => (i ? "   " : " > ") + l), ""); if (open) out.push(...said);
    for (const [kind, what, back, state] of t.steps) {
      out.push((state ? dim("●") : grn("●")) + " " + ({ Bash: "Run", Grep: "Search", Write: "Create" }[kind] || kind) + " " + cut(what, WIDE - 14));
      if (state) out.push("  " + dim("└ Running…")); else if (kind === "Edit" || kind === "Write") out.push(...diffOf(kind, back)); else out.push(...back.split("\n").map((l, i) => "  " + dim((i ? "  " : "└ ") + cut(l, WIDE - 6))));
      out.push("");
    }
    if (!open) out.push(...said);
  });
  return [...out, ...box([["> " + E + "7m " + R + dim(" Enter @ to mention files or / for commands"), 46]], 68), dim("  Ctrl+c Exit · Ctrl+r Expand recent") + "           " + dim("Claude Sonnet 5.5 (1x)")];
}
function codexScreen(c, cwd) {
  const row = (s, n) => dim("│") + " " + s + " ".repeat(51 - n) + dim("│");
  const out = [dim("╭" + "─".repeat(52) + "╮"), row(bold(">_ OpenAI Codex") + dim(" (v0.46.0)"), 25), row("", 0), row(dim("model:     ") + "gpt-5-codex medium", 29), row(dim("directory: ") + cwd, 11 + cwd.length), dim("╰" + "─".repeat(52) + "╯"), ""];
  for (const t of c.turns) {
    out.push(...wrap(t.ask, WIDE - 6).map((l, i) => E + "48;5;237m" + (i ? "  " : "› ") + l + E + "K" + R), "");
    for (const [kind, what, back] of t.steps) {
      out.push("• " + bold(kind === "Edit" ? "Edited" : kind === "Bash" ? "Ran" : "Explored") + " " + cut(what, WIDE - 14));
      if (kind === "Edit") out.push(...diffOf(kind, back)); else out.push(...back.split("\n").map((l, i) => "  " + dim((i ? "  " : "└ ") + cut(l, WIDE - 6))));
      out.push("");
    }
    out.push(...wrap(plain(t.say), WIDE - 4).map((l, i) => (i ? "  " : "• ") + l), "");
  }
  return [...out, E + "48;5;237m" + "▌ Ask Codex to do anything" + E + "K" + R, "", dim("  ⏎ send   ⌃J newline   ⌃T transcript   ⌃C quit        88% context left")];
}

function build(now) {
  const t0 = (m) => now - m * 60000, terminals = {}, screens = {};
  LIST.forEach((c, i) => {
    let n = 0; const id = (p) => p + (++n), items = [];
    c.turns.forEach((t, k) => {
      const from = c.at[k], to = c.at[k + 1], open = k === c.turns.length - 1 && c.status !== "idle", mid = (f) => t0(from + (Math.max(to, from - 6) - from) * f), blocks = t.steps.map((s) => block(id("k"), s));
      const asst = (at, b) => ({ type: "message", id: id("a"), role: "assistant", at, model: c.model, sidechain: false, blocks: b, usage: { input: 2, output: 90, cacheWrite: 800, cacheRead: 38000 } }), say = { type: "text", text: t.say };
      items.push({ type: "message", id: id("u"), role: "user", at: t0(from), sidechain: false, blocks: [{ type: "text", text: t.ask }] });
      if (open) items.push(asst(mid(0.3), [say, ...blocks]));
      else { items.push(asst(mid(0.3), blocks), asst(mid(0.8), [say]), { type: "turn_end", id: id("e"), at: mid(0.85), durationMs: Math.round((mid(0.85) - t0(from)) / 1000) * 1000 }); }
    });
    const cwd = HOME + c.project, since = t0(c.at[2]);
    const needs = c.plan ? { kind: "plan", message: "Claude Code needs your approval for the plan", at: since, question: "Would you like to proceed?", plan: PLAN, options: [{ n: 1, label: "Yes, and auto-accept edits", choice: "allow_task" }, { n: 2, label: "Yes, and manually approve edits", choice: "allow_once" }, { n: 3, label: "No, keep planning", choice: "deny" }], choices: ["allow_task", "allow_once", "deny"] }
      : c.question ? { kind: "question", message: "Claude has a question", at: since, question: "Cursor or page numbers?", form: { questions: [{ question: "Cursor or page numbers?", header: "Pagination", multiSelect: false, options: [{ label: "Cursor", description: "Stays right while rows are added" }, { label: "Page numbers", description: "Simpler to link to" }] }] } } : null;
    terminals[c.id] = { id: c.id, name: c.name, title: c.name, sid: "a" + c.id.slice(1), cwd, project: c.project, account: c.account, model: c.model, permissionMode: c.plan ? "plan" : "default", source: "ui", status: c.status, needs, failure: null, live: true, pid: 4107 + i, turns: c.turns.length, createdAt: t0(c.at[0] + 1), lastActiveAt: since, items };
    const home = "~/projects/" + c.project, kind = KIND[c.account];
    screens[c.id] = (kind === "copilot" ? copilotScreen(c) : kind === "codex" ? codexScreen(c, home) : claudeScreen(c, home)).join("\r\n") + "\r\n";
  });
  return { terminals, screens };
}
module.exports = { build };
