// The permission card's content (ui/termNeeds.js), pure: the question, the action it is about, and what each answer is called.
// The action is taken from the held request, or from the one unfinished call that certainly matches; with any doubt there is none. Never a guess.
import { stepDiff } from "./diff.js";

const COMMAND = new Set(["bash", "powershell", "shell", "exec", "exec_command", "shell_command", "local_shell", "container.exec", "unified_exec"]);
const EDIT = new Set(["edit", "multiedit", "notebookedit", "str_replace", "str_replace_editor", "replace", "edit_file"]);
const WRITE = new Set(["write", "create", "write_file"]);
const READ = new Set(["read", "view", "read_file"]);
const WEB = new Set(["webfetch", "web_fetch", "fetch"]);
const SEARCH = new Set(["websearch", "web_search"]);
const WRAPS = new Set(["Task", "Agent", "task", "REPL"]);      // calls that run other tools: what they hold is not what a prompt asks about
const SERVERS = { github: "GitHub" };

const plain = (v) => !!v && typeof v === "object" && !Array.isArray(v);
const str = (v) => (typeof v === "string" ? v : "");
const parse = (s) => { try { const v = JSON.parse(s); return plain(v) ? v : null; } catch { return null; } };

function unfinished(items) {
  const out = [];
  for (const it of items || []) if (it.type === "message" && it.role === "assistant" && !it.sidechain) for (const b of it.blocks || []) if (b.type === "tool_use" && b.status === "running") out.push(b);
  return out;
}

/** -> { tool, input, cut } | { tool, raw } | null */
function source(needs, items) {
  const running = unfinished(items);
  if (needs.via !== "hook" && plain(needs.input)) return { tool: str(needs.tool), input: needs.input, cut: needs.inputCut === true };      // the request the server still knows
  if (needs.via === "hook") {
    const tool = str(needs.tool);
    if (plain(needs.input)) return { tool, input: needs.input, cut: needs.inputCut === true };
    const parsed = parse(str(needs.preview));
    if (parsed) return { tool, input: parsed, cut: false };
    const same = running.filter((b) => b.name === tool);
    if (same.length === 1 && plain(same[0].input)) return { tool, input: same[0].input, cut: !!same[0].truncated };
    return { tool, raw: str(needs.preview) };
  }
  const dialog = str(needs.dialog), only = running.length === 1 && !WRAPS.has(running[0].name) ? running[0] : null;
  if (only && (!dialog || named(only.input, dialog))) return { tool: str(only.name), input: only.input, cut: !!only.truncated };
  return dialog ? { tool: "", raw: dialog, asked: true } : null;      // nothing certain from the chat: the terminal's own words
}

// whether the dialog names what the call is about (the command, the file or the address); a call with none of those is taken as it is
function named(input, dialog) {
  const squash = (s) => String(s).replace(/[\s│┃|]+/g, ""), i = plain(input) ? input : {};
  const what = commandText(i.command ?? i.cmd).split("\n")[0] || str(i.file_path || i.path).split(/[\\/]/).pop() || str(i.url).replace(/^\w+:\/\//, "").split("/")[0];
  return !what || squash(dialog).includes(squash(what).slice(0, 200));
}

// ["bash", "-lc", "ls"] shows "ls"; any other list is its words, quoted where they hold a space
function commandText(c) {
  if (!Array.isArray(c)) return str(c);
  if (c.length === 3 && /(?:^|[\\/])(?:bash|sh|zsh|powershell|pwsh|cmd)(?:\.exe)?$/i.test(str(c[0])) && /^[-/]\w*c(?:ommand)?$/i.test(str(c[1]))) return str(c[2]);      // with more after the script, every word is shown
  return c.map((x) => (/\s/.test(String(x)) ? JSON.stringify(String(x)) : String(x))).join(" ");
}

function patchText(tool, input) {
  if (typeof input === "string") return input;
  if (tool === "apply_patch") return str(input.input) || str(input.patch);
  const c = input.command;
  if (Array.isArray(c) && c[0] === "apply_patch") return str(c[1]);
  const s = commandText(c);
  return /^\s*(\*\*\* Begin Patch|apply_patch\b)/.test(s) ? s : "";
}

function patchBody(text) {
  const files = [], lines = [];
  let added = 0, removed = 0;
  for (const l of text.split("\n")) {
    const m = /^\*\*\* (Update|Add|Delete) File: (.+)$/.exec(l.trim());
    if (m) { files.push(m[2]); lines.push({ t: " ", s: m[1] + " " + m[2] }); continue; }
    const to = /^\*\*\* Move to: (.+)$/.exec(l.trim());
    if (to && files.length) { files[files.length - 1] += " → " + to[1]; lines.push({ t: " ", s: "Move to " + to[1] }); continue; }
    if (!files.length || l.startsWith("***")) continue;
    if (l.startsWith("+")) { added++; lines.push({ t: "+", s: l.slice(1) }); }
    else if (l.startsWith("-")) { removed++; lines.push({ t: "-", s: l.slice(1) }); }
    else lines.push({ t: " ", s: l.replace(/^ /, "") });
  }
  return files.length ? { type: "diff", file: files.join(", "), files: files.length, lines, more: 0, added, removed } : null;
}

const rows = (input) => {
  const list = Object.entries(plain(input) ? input : {}).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]);
  return list.length ? { type: "rows", rows: list } : null;
};

function diffBody(kind, input) {
  const file = str(input.file_path) || str(input.path) || str(input.notebook_path);
  let d = null;
  if (kind === "write") { d = stepDiff("Write", { file_path: file, content: typeof input.content === "string" ? input.content : input.file_text }, Infinity); if (d) d = { ...d, whole: true }; }
  else if (Array.isArray(input.edits)) d = stepDiff("MultiEdit", { file_path: file, edits: input.edits }, Infinity);      // the whole change: the card has no other place that shows the rest
  else d = stepDiff("Edit", { file_path: file, old_string: input.old_string ?? input.old_str, new_string: input.new_string ?? input.new_str }, Infinity);
  return d && file ? { type: "diff", ...d, everywhere: input.replace_all === true || (Array.isArray(input.edits) && input.edits.some((e) => e && e.replace_all === true)) } : null;
}

// A web search or a page: its one line (the query, the address), or the rows when the request holds more than that. A row that only holds a default says nothing.
const DEFAULTS = { mode: ["standard", "default"] };
const says = ([k, v]) => !(v == null || v === "" || v === false || (Array.isArray(v) && !v.length) || (DEFAULTS[k] || []).includes(v));
function oneLine(input, key, known = []) {
  const list = Object.entries(input).filter(says), line = str(input[key]).trim();
  return line && list.every(([k]) => k === key || known.includes(k)) ? { type: "text", text: line } : rows(Object.fromEntries(list));
}

// What the request asks for besides what the body shows, so nothing is approved unseen. A command's description and time limit are left out: they change nothing it may do.
const WORDS = { dangerouslyDisableSandbox: "Runs outside the sandbox.", run_in_background: "Runs in the background." };
const warns = (input, shown) => Object.entries(input).filter((e) => says(e) && !shown.includes(e[0]))
  .map(([k, v]) => (v === true && Object.hasOwn(WORDS, k) ? WORDS[k] : k + ": " + (typeof v === "string" ? v : JSON.stringify(v))));

/** The title, the icon and the body for one tool call. */
function action({ tool, input, raw, asked }, cwd) {
  if (asked) return { title: "", icon: "act-other", body: { type: "text", text: raw } };
  const name = tool.toLowerCase(), text = raw ? { type: "text", text: raw } : null;
  const mcp = /^mcp__(.+?)__(.+)$/.exec(tool);
  const out = (title, icon, body) => ({ title, icon, body: raw != null ? text : body });
  const i = plain(input) ? input : {};
  // Byx's own tool that opens the person's Chrome (v2/chrome-tool.js) takes no input: its card says what it does
  if (tool === "mcp__byx-browser__open_my_chrome") return { title: "Open your own Chrome?", icon: "act-web", body: { also: ["Opens the Chrome profile you set up for this chat's account."] } };
  if (mcp) return out("Use " + (SERVERS[mcp[1].toLowerCase()] || mcp[1].charAt(0).toUpperCase() + mcp[1].slice(1)) + ": " + mcp[2] + "?", "act-mcp", rows(i));
  const patch = raw == null && (name === "apply_patch" || COMMAND.has(name)) ? patchText(name, input) : "";
  if (name === "apply_patch" || patch) { const body = patch ? patchBody(patch) : null; return out(body && body.files > 1 ? "Edit these files?" : "Edit this file?", "act-edit", body || (patch ? { type: "text", text: patch } : rows(i))); }
  if (COMMAND.has(name)) {
    const command = commandText(i.command ?? i.cmd);
    return out("Run this command?", "act-run", command ? { type: "command", command, folder: str(i.workdir) || cwd, also: warns(i, ["command", "cmd", "workdir", "description", "timeout"]) } : rows(i));
  }
  if (EDIT.has(name)) return out("Edit this file?", "act-edit", diffBody("edit", i) || rows(i));
  if (WRITE.has(name)) return out("Write this file?", "act-edit", diffBody("write", i) || rows(i));
  if (READ.has(name)) { const file = str(i.file_path) || str(i.path); return out("Read this file?", "act-read", file ? { type: "file", file, also: warns(i, ["file_path", "path"]) } : rows(i)); }
  if (WEB.has(name)) return out("Open this page?", "act-web", oneLine(i, "url"));
  if (SEARCH.has(name)) return out("Search the web?", "act-web", oneLine(i, "query"));
  return out(tool ? "Use " + tool + "?" : "", "act-other", rows(i));
}

const PLAIN_YES = /^yes(,\s*proceed)?(\s*\([^)]*\))?$/i;
// "Yes, and don't ask again for ..." in few words, so the answers fit one line: "Always allow node *". The rule itself is always in it, except a long one that is the very command the
// card shows ("this exact command"). "X commands in <folder>" is "Always allow X here", only when the card shows that folder. Anything else stays as the terminal words it.
// A long rule with a * is wider than the command, "similar commands" is no rule to name, and hidden characters can redraw a label: those keep the terminal's words too.
// The answer goes back in the terminal's own words (raw) either way, and the button's tooltip has them.
const LONG_RULE = 40;
function ruleLabel(raw, command, folder) {
  if (/[\p{Cc}\p{Cf}]/u.test(raw.replace(/\s/g, ""))) return raw;
  const sq = (s) => s.replace(/\s+/g, ""), end = (s) => s.trim().replace(/(.)[\\/]+$/, "$1");
  const rule = /^Yes, and don.t ask again for: ([\s\S]+)$/i.exec(raw);
  if (rule) return rule[1].length <= LONG_RULE ? "Always allow " + rule[1] : !rule[1].includes("*") && sq(rule[1]) === sq(command) ? "Always allow this exact command" : raw;
  const inFolder = /^Yes, and don.t ask again for (\S[\s\S]*?) commands in ([\s\S]+)$/i.exec(raw);
  return inFolder && folder && !/^(similar|any|all|these|those|this|such|other)$/i.test(inFolder[1]) && inFolder[1].length <= LONG_RULE && end(inFolder[2]) === end(folder) ? "Always allow " + inFolder[1] + " here" : raw;
}

/** The answers, in the dialog's order, words and numbers: whatever the terminal offers is a button. Colour is only a hint (the first plain yes is primary, a no is red).
 *  Before a held request's dialog has been read, the hook's own two safe answers are "Allow once" and "Deny", and its hand-back is the link, not a button. */
function answers(needs, command = "", folder = "") {
  const safe = needs.via === "hook" && !needs.screen;
  const buttons = [];
  let link = null, yes = false, deny = null;
  for (const o of Array.isArray(needs.options) ? needs.options : []) {
    const raw = str(o.label).trim(), isNo = o.choice === "deny" || /^no\b/i.test(raw);
    if (safe && !o.choice && /^answer in the terminal/i.test(raw)) { link = o.n; continue; }
    const b = { n: o.n, label: ruleLabel(raw, command, folder), raw, primary: false, danger: isNo, outcome: isNo ? "denied" : /^yes\b/i.test(raw) || o.choice ? "allowed" : "sent" };
    if (!yes && PLAIN_YES.test(raw)) { yes = true; Object.assign(b, { primary: true, outcome: "once" }, safe ? { label: "Allow once" } : null); }
    else if (isNo && !deny) { deny = b; if (safe) b.label = "Deny"; }
    buttons.push(b);
  }
  return { buttons, link, denyN: deny ? deny.n : null };
}

/**
 * needs (kind "permission") + the chat -> what the card draws. body: { type: "command" | "diff" | "file" | "rows" | "text", ... } or null;
 * cut: not all of the request is here (no counts then).
 */
export function permView({ needs, items = [], who = "Claude", cwd = "" }) {
  const src = source(needs, items);
  const a = src ? action(src, str(needs.cwd) || cwd) : { title: "", icon: "act-other", body: null };
  const title = a.title || str(needs.question).trim() || str(needs.message).trim() || who + " needs your permission";
  return { title, icon: a.icon, body: a.body, cut: !!src && !src.asked && (src.raw != null ? !!src.raw : src.cut), held: needs.via === "hook", screen: needs.screen === true, sig: str(needs.sig), note: str(needs.note), ...(a.body && a.body.type === "command" ? answers(needs, a.body.command, a.body.folder) : answers(needs)) };
}

/** The one line the card folds into after an accepted answer. */
export function doneLine(outcome, held, who) {
  const on = " " + who + " is carrying on.";
  if (outcome === "denied") return "Denied." + (held ? on : "");
  return (outcome === "once" ? "Allowed once." : outcome === "allowed" ? "Allowed." : "Sent.") + on;
}
