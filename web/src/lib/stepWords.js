// The words of one step of a job (pure, unit-tested in node). With Learning on: Claude's own description, else a built-in sentence that says what the call does (never
// why), else the short label. A command that is chained, piped, substituted or not known gets the short label.
import { kindOf, isScript, mcpOf, nameOf, nowText, line } from "./activityRows.js";

const inputOf = (s) => (s && s.input && typeof s.input === "object" ? s.input : {});

/** The short label: what the call was, with the file, command or words it was about. */
export function shortLabel(s) {
  const about = line(inputOf(s).description);
  if (isScript(s)) return about || "Ran a script";
  if (s.name === "AskUserQuestion" || s.name === "ask_user") return "Asked you a question";
  if (s.name === "ExitPlanMode") return "Proposed a plan";
  const kind = kindOf(s), name = () => nameOf(s, kind);
  if (kind === "mcp") return mcpOf(s).server + ": " + name();
  if (kind === "run") return about || "Ran " + name();
  if (kind === "read") return "Read " + name();
  if (kind === "edit") return "Edited " + name();
  if (kind === "find") return "Searched for " + name();
  if (kind === "web") return "Web: " + name();
  if (kind === "agent") return "Agent: " + name();
  return (s.name || "Tool") + (s.label ? " " + s.label : "");
}

/** One line about a tool, shown the first time it appears in a job. */
const EXPLAIN = {
  git: "git keeps the history of a project's files.",
  grep: "grep finds the lines that contain some words.",
  rg: "rg searches the files of a folder for some words.",
  cat: "cat prints what is in a file.",
  gh: "gh is GitHub's command line tool.",
  sed: "sed changes or picks out text, line by line.",
  tail: "tail shows the last lines of a file.",
  head: "head shows the first lines of a file.",
  node: "Node runs programs written in JavaScript.",
  ls: "ls lists what is in a folder.",
  npm: "npm manages a JavaScript project's packages and scripts.",
  ssh: "ssh runs commands on another computer over a secure connection.",
  python3: "Python runs programs written in the Python language.",
  curl: "curl talks to web addresses.",
  read: "Reading opens a file without changing it.",
  write: "Writing creates a file, or replaces all of it.",
  edit: "Editing swaps some lines of a file and leaves the rest.",
  search: "Searching looks through files without changing them.",
  web: "This goes out to the internet.",
  agent: "An agent is a helper that does part of the work by itself.",
};

const base = (p) => String(p || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || String(p || "");

/** Nothing chained, piped, redirected or substituted: one command whose words can be read. */
function isClear(cmd) {
  if (/[\r\n`]/.test(cmd)) return false;
  const noSingle = cmd.replace(/'[^']*'/g, "_");
  if (/\$\(/.test(noSingle)) return false;
  const bare = noSingle.replace(/"[^"]*"/g, "_");
  return !/[;|&<>()"']/.test(bare);
}
/** Its words, quotes taken off. A backslash is a letter here: Windows paths are full of them. */
const split = (cmd) => [...cmd.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((m) => m[1] ?? m[2] ?? m[3]);
/** The words that are not options, leaving out the value of the options in takes. */
function plain(args, takes = []) {
  const out = [];
  for (let i = 0; i < args.length; i++) { if (takes.includes(args[i])) i++; else if (!args[i].startsWith("-")) out.push(args[i]); }
  return out;
}
const fileWords = (files) => (files.length > 1 ? files.length + " files" : base(files[0]));
const hostOf = (url) => (/^(?:[a-z]+:\/\/)?(?:[^/@\s]*@)?([^/:?#\s]+)/i.exec(url) || [])[1] || "";

const GIT = {
  status: "Shows which files have changed", diff: "Shows the lines that changed", log: "Lists earlier saved changes", show: "Shows one saved change",
  add: "Marks files to go into the next save", commit: "Saves the marked changes in the project's history", push: "Sends saved changes to the online copy",
  pull: "Brings in changes from the online copy", fetch: "Downloads what is new online without changing your files", clone: "Copies a project to this computer",
  checkout: "Switches version, or puts files back", switch: "Switches to another line of work", restore: "Puts files back to an earlier state",
  reset: "Moves back to an earlier save, or unmarks files", branch: "Lists or changes lines of work (branches)", merge: "Joins another line of work into this one",
  rebase: "Moves saved changes on top of another line of work", stash: "Puts unsaved changes aside, or brings them back", rm: "Removes files", mv: "Moves or renames files",
};
const GH = {
  "pr view": "Shows a pull request on GitHub", "pr list": "Lists pull requests on GitHub", "pr create": "Opens a pull request on GitHub", "pr diff": "Shows a pull request's changes",
  "pr checks": "Shows a pull request's test results", "pr merge": "Merges a pull request on GitHub", "pr comment": "Writes a comment on a pull request",
  "issue view": "Shows an issue on GitHub", "issue list": "Lists issues on GitHub", "issue create": "Opens an issue on GitHub", "issue comment": "Writes a comment on an issue", "issue close": "Closes an issue",
  "run view": "Shows a test run on GitHub", "run list": "Lists test runs on GitHub", "run watch": "Waits for a test run on GitHub",
};

// program -> (its arguments) -> the sentence, or null
const COMMANDS = {
  git(a) {
    let i = 0; while (a[i] === "-C" || a[i] === "-c") i += 2;
    const sub = a[i], rest = a.slice(i + 1);
    if (sub === "push" && rest.some((x) => x === "-f" || x.startsWith("--force"))) return "Replaces the online copy's history with this one";
    return Object.hasOwn(GIT, sub) ? GIT[sub] : null;
  },
  grep(a) { return searches(a); },
  rg(a) { return a.includes("--files") ? "Lists the files of the project" : searches(a); },
  cat(a) { const f = plain(a); return f.length ? "Shows what is in " + fileWords(f) : null; },
  head(a) { const f = plain(a, ["-n", "-c"]); return f.length ? "Shows the start of " + fileWords(f) : null; },
  tail(a) { const f = plain(a, ["-n", "-c"]); return f.length ? "Shows the end of " + fileWords(f) : null; },
  sed(a) {
    const f = plain(a, ["-e"]).slice(a.includes("-e") ? 0 : 1);
    if (!f.length) return null;
    if (a.some((x) => x.startsWith("-i") || x.startsWith("--in-place"))) return "Changes text inside " + fileWords(f);
    return a.includes("-n") ? "Shows part of " + fileWords(f) : null;
  },
  ls(a) { const f = plain(a); return f.length > 1 ? null : "Lists the files in " + (f.length ? base(f[0]) : "this folder"); },      // several paths can be files or folders
  "get-content"(a) {
    const p = powershell(a); if (!p || !p.files.length || p.files.length > 1) return null;
    const has = (...names) => names.some((n) => p.params.has(n));
    return (has("-tail", "-last") ? "Shows the end of " : has("-totalcount", "-head", "-first") ? "Shows the start of " : "Shows what is in ") + base(p.files[0]);
  },
  "get-childitem"(a) {
    const p = powershell(a); if (!p || p.files.length > 1) return null;      // a second plain word is a filter, not another folder
    return "Lists the " + (p.params.has("-directory") ? "folders" : "files") + " in " + (p.files.length ? base(p.files[0]) : "this folder");
  },
  gh(a) { const k = a[0] + " " + a[1]; return Object.hasOwn(GH, k) ? GH[k] : null; },
  node(a) {
    if (a.includes("--test")) return "Runs the tests";
    if (a[0] === "-e" || a[0] === "-p") return "Runs a short piece of JavaScript";
    if (a[0] === "-v" || a[0] === "--version") return "Shows which version of Node is installed";
    if (a[0] === "--check" && a[1]) return "Checks " + base(a[1]) + " for mistakes in how it is written";
    return a[0] && !a[0].startsWith("-") ? "Runs the program " + base(a[0]) : null;
  },
  npm(a) {
    const w = plain(a, ["--prefix"]), sub = w[0];
    if (sub === "test" || sub === "t") return "Runs the project's tests";
    if (sub === "run") return w[1] ? "Runs the project's “" + w[1] + "” script" : "Lists the project's scripts";
    if (sub === "ci" || sub === "install" || sub === "i") return w[1] ? "Installs the package " + w[1] : "Installs the packages the project needs";
    return null;
  },
  ssh(a) {
    let i = 0; while (i < a.length && a[i].startsWith("-")) i += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(a[i]) ? 2 : 1;
    const host = a[i]; if (!host) return null;
    return a.length > i + 1 ? "Runs a command on another computer (" + host + ")" : "Connects to another computer (" + host + ")";
  },
  python3(a) {
    if (a[0] === "--version" || a[0] === "-V") return "Shows which version of Python is installed";
    if (a[0] === "-c") return "Runs a short piece of Python";
    if (a[0] === "-m") return a[1] ? "Runs the Python tool " + a[1] : null;
    return a[0] && !a[0].startsWith("-") ? "Runs the program " + base(a[0]) : null;
  },
  curl(a) {
    const c = curlCall(a); if (!c) return null;
    const host = hostOf(c.url); if (!host) return null;
    if (c.method === "DELETE") return "Sends a delete request to " + host;
    if (c.sends) return "Sends data to " + host;
    if (c.method && c.method !== "GET" && c.method !== "HEAD") return "Sends a " + c.method + " request to " + host;
    return (c.saves ? "Downloads a file from " : "Reads from ") + host;
  },
};

// PowerShell's parameters, whatever their case: those that name the files, those with a value that is not a file, and switches.
const PS_PATH = new Set(["-path", "-literalpath"]);
const PS_VALUE = new Set(["-tail", "-totalcount", "-head", "-first", "-last", "-encoding", "-filter", "-include", "-exclude", "-depth", "-delimiter", "-readcount", "-erroraction"]);
const PS_SWITCH = new Set(["-recurse", "-force", "-raw", "-name", "-file", "-directory", "-hidden"]);
const isPsParam = (x) => { const k = x.toLowerCase(); return PS_PATH.has(k) || PS_VALUE.has(k) || PS_SWITCH.has(k); };
/** -> { files, params } or null when something in it is not understood. */
function powershell(args) {
  const files = [], params = new Set();
  for (let i = 0; i < args.length; i++) {
    const a = args[i], k = a.toLowerCase();
    if (a.includes(",")) return null;      // a list
    if (!a.startsWith("-")) { files.push(a); continue; }
    if (!isPsParam(a)) return null;
    params.add(k);
    if (PS_SWITCH.has(k)) continue;
    const v = args[++i];
    if (v === undefined || v.includes(",")) return null;
    if (PS_PATH.has(k)) files.push(v);
  }
  return { files, params };
}

// curl's options as curl reads them: -XPOST, -sXDELETE, -d@file, -sLo out and --request=POST. An option not listed here may take a value, so the call is not understood.
const CURL_VALUE = "XdFTHoubcmAweDrxECyYz";      // short options with a value: the rest of the word, else the next one
const CURL_SWITCH = "sSLfiIvkOGgnNqJR46#";
const CURL_SHORT = { X: "request", d: "data", F: "form", T: "upload-file", o: "output", O: "remote-name", G: "get", I: "head" };
const CURL_DATA = new Set(["data", "data-raw", "data-binary", "data-urlencode", "data-ascii", "json", "form", "form-string", "upload-file"]);
const CURL_LONG_VALUE = new Set([...CURL_DATA, "request", "output", "url", "header", "user", "max-time", "connect-timeout", "user-agent", "cookie", "cookie-jar", "write-out", "referer", "retry", "retry-delay", "proxy", "cacert", "cert", "key"]);
const CURL_LONG_SWITCH = new Set(["silent", "show-error", "location", "fail", "fail-with-body", "include", "head", "verbose", "insecure", "compressed", "get", "remote-name", "no-buffer", "globoff", "http1.1", "http2"]);
/** -> { url, method, sends, saves } or null. */
function curlCall(args) {
  const urls = []; let method = "", data = false, upload = false, get = false, head = false, saves = false;
  const set = (name, value) => {
    if (name === "request") method = value.toUpperCase();
    else if (name === "upload-file") upload = true;
    else if (CURL_DATA.has(name)) data = true;
    else if (name === "output") saves = saves || !/^(\/dev\/null|nul|-)$/i.test(value);
    else if (name === "remote-name") saves = true;
    else if (name === "url") urls.push(value);
    else if (name === "get") get = true;
    else if (name === "head") head = true;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith("--")) {
      const eq = a.indexOf("="), name = a.slice(2, eq < 0 ? undefined : eq);
      if (CURL_LONG_SWITCH.has(name) && eq < 0) set(name, "");
      else if (CURL_LONG_VALUE.has(name)) { const v = eq < 0 ? args[++i] : a.slice(eq + 1); if (v === undefined) return null; set(name, v); }
      else return null;
    } else if (a.length > 1 && a.startsWith("-")) {
      for (let j = 1; j < a.length; j++) {
        const c = a[j];
        if (CURL_VALUE.includes(c)) { const v = a.slice(j + 1) || args[++i]; if (v === undefined) return null; set(CURL_SHORT[c] || "", v); break; }
        if (!CURL_SWITCH.includes(c)) return null;
        set(CURL_SHORT[c] || "", "");
      }
    } else urls.push(a);
  }
  if (urls.length !== 1) return null;
  return { url: urls[0], method: method || (head ? "HEAD" : ""), sends: upload || (data && !get), saves };
}
function searches(a) {
  const takes = ["-A", "-B", "-C", "-m", "-g", "-t", "-f", "--glob", "--type", "--max-count"];
  const w = plain(a, takes);
  if (!w.length) return null;
  return "Searches " + (w.length > 1 ? fileWords(w.slice(1)) : "the files") + " for “" + line(w[0]) + "”";
}
const ALIAS = { dir: "ls", python: "python3" };
const PS_NAMES = { cat: "get-content", ls: "get-childitem", dir: "get-childitem" };      // in PowerShell these are its own commands
const TOOL_OF = { "get-content": "cat", "get-childitem": "ls" };      // one explanation for both names

/** ps: the call ran in PowerShell. */
function command(cmd, ps) {
  const text = String(cmd || "").trim();
  if (!text || !isClear(text)) return null;
  const [first, ...args] = split(text), name = base(first).toLowerCase().replace(/\.(exe|cmd)$/, ""), tool = ALIAS[name] || name;
  if (name === "dir" && args.some((x) => /^\/[a-z?](:\S*)?$/i.test(x))) return null;      // cmd's switches, not folders
  const rule = Object.hasOwn(PS_NAMES, name) && (ps || args.some(isPsParam)) ? PS_NAMES[name] : tool;
  if (!Object.hasOwn(COMMANDS, rule)) return null;
  const said = COMMANDS[rule](args), known = TOOL_OF[rule] || rule;
  return said ? { text: said, tool: known, explain: EXPLAIN[known] } : null;
}

/** A call in words: { text, tool, explain }, or null when there is nothing safe to say (scripts, unclear commands, other tools). */
export function describe(s) {
  if (!s || isScript(s)) return null;
  const kind = kindOf(s), i = inputOf(s), say = (tool, text) => ({ text, tool, explain: EXPLAIN[tool] });
  const file = () => { const p = i.file_path || i.path || i.notebook_path || (Array.isArray(s.files) && s.files[0]); return p ? base(p) : ""; };
  if (kind === "run") return command(typeof i.command === "string" ? i.command : i.cmd, /^powershell$/i.test(s.name));
  if (kind === "read") { const f = file(); return f ? say("read", (s.name === "view_image" ? "Looks at the picture " : "Reads the file ") + f) : null; }
  if (kind === "edit") {
    const f = file(); if (!f) return null;
    return s.name === "Write" || s.name === "create" ? say("write", "Writes the file " + f) : say("edit", "Changes part of " + f);
  }
  if (kind === "find") {
    const p = line(i.pattern || i.query); if (!p) return null;
    return say("search", s.name === "Glob" || s.name === "glob" ? "Looks for files named like " + p : "Searches the files for “" + p + "”");
  }
  if (kind === "web") {
    if (i.query) return say("web", "Searches the web for “" + line(i.query) + "”");
    const host = hostOf(String(i.url || "")); return host ? say("web", "Reads a web page on " + host) : null;
  }
  if (kind === "agent") return say("agent", "Hands a task to a helper agent");
  return null;
}

/** A step's line. Learning off: what runs now while it runs, else the short label. On: Claude's description, a sentence another source gave (extra), the built-in one. */
export function stepText(item, { learning = false, extra = "" } = {}) {
  const s = item.step;
  if (!learning) return (item.state === "running" && nowText(s)) || shortLabel(s);
  return line(inputOf(s).description) || extra || (describe(s) || {}).text || shortLabel(s);
}
