// A shell command in plain words (pure, unit-tested in node through lib/stepWords.js). The command is split into its parts (; && || | and new lines outside quotes,
// $( ) and subshells included), set-up parts and pure output filters are left out, and each other part becomes an action. A part that is not understood is counted,
// never guessed, and no command text is ever put into a sentence: only file names, folder names, host names, plain search words and numbers.
//
// An action: { rank, v, obj } or { rank, v, files, key, say } (actions with one key are merged, their files together), or { unknown: program name or "" }.
// rank 0 changes something, 1 runs something whose effect is not known, 2 only reads. v: the verb as [done, running, after "Tried to"].

export const V = {
  look: ["Looked at", "Looking at", "look at"], read: ["Read", "Reading", "read"], search: ["Searched", "Searching", "search"], list: ["Listed", "Listing", "list"],
  check: ["Checked", "Checking", "check"], run: ["Ran", "Running", "run"], wrote: ["Wrote", "Writing", "write"], change: ["Changed", "Changing", "change"],
  del: ["Deleted", "Deleting", "delete"], copy: ["Copied", "Copying", "copy"], move: ["Moved", "Moving", "move"], make: ["Made", "Making", "make"],
  save: ["Saved", "Saving", "save"], send: ["Sent", "Sending", "send"], get: ["Downloaded", "Downloading", "download"], bring: ["Brought in", "Bringing in", "bring in"],
  install: ["Installed", "Installing", "install"], open: ["Opened", "Opening", "open"], merge: ["Merged", "Merging", "merge"], close: ["Closed", "Closing", "close"],
  stop: ["Stopped", "Stopping", "stop"], start: ["Started", "Starting", "start"], restart: ["Restarted", "Restarting", "restart"], mark: ["Marked", "Marking", "mark"],
  switch: ["Switched", "Switching", "switch"], put: ["Put", "Putting", "put"], join: ["Joined", "Joining", "join"], count: ["Counted", "Counting", "count"],
  compare: ["Compared", "Comparing", "compare"], wait: ["Waited", "Waiting", "wait"], write: ["Wrote", "Writing", "write"], upload: ["Uploaded", "Uploading", "upload"],
  set: ["Set", "Setting", "set"], printed: ["Printed", "Printing", "print"], used: ["Used", "Using", "use"], load: ["Loaded", "Loading", "load"],
  undo: ["Undid", "Undoing", "undo"], rerun: ["Started again", "Starting again", "start again"], publish: ["Published", "Publishing", "publish"],
};

const a = (rank, v, obj) => ({ rank, v: V[v], obj });
const reads = (v, obj) => a(2, v, obj), runs = (obj) => a(1, "run", obj), changes = (v, obj) => a(0, v, obj);

// ---- names that may stand in a sentence ----
const SAFE = /^[\p{L}\p{N} _.,@+~()\[\]=-]{1,60}$/u;
export const baseName = (p) => String(p || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || String(p || "");
/** A file or folder as words: its last part, or "a file" when that is a variable, a pattern or otherwise not a name. */
export function nameOfPath(p, other = "a file") {
  const s = String(p || "");
  if (s === "." || s === "./") return "this folder";
  if (s === ".." || s === "../") return "the folder above";
  if (s === "~" || s === "~/") return "the home folder";
  const b = baseName(s);
  return SAFE.test(b) && b !== "/" ? b : /[*?]/.test(s) ? "some files" : other;
}
const hasExt = (p) => /\.[A-Za-z0-9]{1,6}$/.test(String(p));
/** Several names: "a.js", "3 files", "2 places" (some may be folders). */
export function named(files, one = "a file") {
  if (files.length === 1) return nameOfPath(files[0], one);
  return files.length + (files.every(hasExt) ? " files" : " places");
}
const onFiles = (rank, v, key, files, say) => ({ rank, v: V[v], key, files: [...files], say });
const partOf = (files) => onFiles(2, "look", "part", files, (f) => (f.length === 1 ? "part of " + named(f) : "parts of " + named(f)));
const contents = (files) => onFiles(2, "look", "cat", files, (f) => (f.length > 1 ? f.length + " files" : named(f)));
/** Words safe to quote in a sentence: a plain word or a few, never a pattern. */
export const plainWords = (s) => (/^[\p{L}\p{N}_ -]{1,40}$/u.test(String(s || "")) ? String(s).trim() : "");
export const hostOf = (url) => (/^(?:[a-z]+:\/\/)?(?:[^/@\s]*@)?([^/:?#\s]+)/i.exec(String(url || "")) || [])[1] || "";
export function siteName(url) {
  const h = hostOf(url);
  return /^(localhost|127\.0\.0\.1|0\.0\.0\.0)$/.test(h) ? "this computer" : /^[\w.-]+\.[\w-]+$|^[\w-]+$/.test(h) ? h : "a web address";
}

// ---- splitting ----
const ENV = /env|ssh-agent|direnv|fnm|nvm|pyenv/i;
/** -> the command's parts in the order they would run: { words: [text], out: [files written to], piped, fed (text given to it on its input) }. Throws when it cannot be read. */
function parts(src, ps) {
  const segs = [];
  let i = 0;
  function read(end, depth) {
    if (depth > 8) throw new Error("too deep");
    let words = [], out = [], from = "", append = false, word = null, piped = false, fed = false, want = "", heredocs = [];
    const add = (c) => { word = (word || "") + c; };
    const endWord = () => {
      if (word === null) return;
      if (want === "out") out.push(word); else if (want === "from") from = word; else if (!want) words.push(word);
      want = ""; word = null;
    };
    const endSeg = (pipe = false) => {
      endWord();
      if (words.length || out.length) segs.push({ words, out, from, append, piped, fed });
      words = []; out = []; from = ""; append = false; fed = false; piped = pipe; want = "";
    };
    const nested = (close) => {
      const at = segs.length, start = i;
      read(close, depth + 1);
      const env = words[0] === "eval" && ENV.test(src.slice(start, i));      // eval "$(…env…)" only sets the scene: what made the settings is no step of the work
      if (env) segs.length = at;
      add(env ? "env" : "$_");
    };
    while (i < src.length) {
      const c = src[i], n = src[i + 1];
      if (c === end) { i++; endSeg(); return; }
      if (c === (ps ? "`" : "\\") && (n === "\n" || (n === "\r" && src[i + 2] === "\n"))) { i += n === "\r" ? 3 : 2; continue; }
      if (!ps && c === "\\" && n !== undefined && " '\"\\;&|()<>$#".includes(n) ) { add(n); i += 2; continue; }      // any other backslash is a letter: Windows paths are full of them
      if (c === " " || c === "\t" || c === "\r") { endWord(); i++; continue; }
      if (c === "\n") {
        endSeg(); i++;
        for (const d of heredocs) {
          for (;;) {
            if (i >= src.length) break;
            let e = src.indexOf("\n", i); if (e < 0) e = src.length;
            const l = src.slice(i, e).replace(/\r$/, ""); i = e + 1;
            if (l.replace(/^\t+/, "") === d.word) break;
            if (!d.quoted && /\$\((?!\()/.test(l)) segs.push({ words: ["$_"], out: [], piped: false, fed: false });      // it runs something while being read
          }
        }
        heredocs = []; continue;
      }
      if (c === "#" && word === null) { while (i < src.length && src[i] !== "\n") i++; continue; }
      if (c === "'") { const e = src.indexOf("'", i + 1); if (e < 0) throw new Error("quote"); add(src.slice(i + 1, e)); i = e + 1; continue; }
      if (c === '"') {
        add(""); i++;
        for (;;) {
          if (i >= src.length) throw new Error("quote");
          const d = src[i];
          if (d === '"') { i++; break; }
          if (!ps && d === "\\" && '"\\$`'.includes(src[i + 1])) { add(src[i + 1]); i += 2; continue; }
          if (d === "$" && src[i + 1] === "(" && src[i + 2] !== "(") { i += 2; nested(")"); continue; }
          if (!ps && d === "`") { i++; nested("`"); continue; }
          add(d); i++;
        }
        continue;
      }
      if (c === "$" && n === "(") {
        if (src[i + 2] === "(") { const e = src.indexOf("))", i + 3); if (e < 0) throw new Error("sum"); add("0"); i = e + 2; continue; }
        i += 2; nested(")"); continue;
      }
      if (!ps && c === "`") { i++; nested("`"); continue; }
      if ((c === "<" || c === ">") && n === "(") { i += 2; nested(")"); continue; }
      if (c === "<") {
        endWord();
        if (n === "<" && src[i + 2] === "<") { i += 3; want = "in"; fed = true; continue; }
        if (n === "<") {
          const m = /^<<-?[ \t]*(\\?)(['"]?)([\w.-]+)\2/.exec(src.slice(i, i + 80));
          if (!m) throw new Error("heredoc");
          heredocs.push({ word: m[3], quoted: !!(m[1] || m[2]) }); fed = true; i += m[0].length; continue;
        }
        want = "from"; fed = true; i++; continue;
      }
      if (c === ">" || (c === "&" && n === ">")) {
        if (word !== null && /^[\d*]$/.test(word)) word = null; else endWord();
        i += c === "&" ? 2 : 1;
        if (src[i] === ">") append = true;
        if (src[i] === ">" || src[i] === "|") i++;
        if (src[i] === "&") { i++; while (/[\d-]/.test(src[i] || "")) i++; continue; }
        want = "out"; continue;
      }
      if (c === ";") { endSeg(); i++; continue; }
      if (c === "&") { endSeg(); i += n === "&" ? 2 : 1; continue; }
      if (c === "|") { if (n === "|") { endSeg(); i += 2; } else { endSeg(true); i += n === "&" ? 2 : 1; } continue; }
      if (c === "(" || c === ")" || (ps && (c === "{" || c === "}"))) {
        if (c === "(" && n === ")" && word !== null) { word = null; words = []; i += 2; continue; }      // a function's name
        endSeg(piped && !words.length); i++; continue;
      }
      add(c); i++;
    }
    if (end) throw new Error("unclosed");
    endSeg();
  }
  read("", 0);
  return segs;
}

// ---- options ----
/** The words that are not options; takes: options whose value is the next word. */
function plain(args, takes = []) {
  const out = [];
  for (let i = 0; i < args.length; i++) {
    const x = args[i];
    if (takes.includes(x)) i++; else if (!x.startsWith("-") || x === "-") out.push(x);
  }
  return out;
}
const has = (args, ...names) => args.some((x) => names.includes(x) || names.some((n) => n.startsWith("--") && x.startsWith(n + "=")));
const valueOf = (args, ...names) => { for (let i = 0; i < args.length; i++) for (const n of names) { if (args[i] === n) return args[i + 1]; if (n.startsWith("--") && args[i].startsWith(n + "=")) return args[i].slice(n.length + 1); } return undefined; };

// ---- git ----
function git(args, o) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) i += args[i] === "-C" || args[i] === "-c" ? 2 : 1;
  const sub = args[i], r = args.slice(i + 1), p = plain(r);
  if (!sub) return null;
  if (has(r, "--dry-run")) return null;
  switch (sub) {
    case "status": return reads("check", "which files changed");
    case "diff": return reads("look", "the lines that changed");
    case "log": case "shortlog": case "reflog": return reads("list", "recent changes");
    case "show": { const at = p.find((x) => x.includes(":")); return at ? reads("look", "an earlier copy of " + nameOfPath(at.slice(at.indexOf(":") + 1))) : reads("look", "a saved change"); }
    case "blame": return reads("check", "who changed each line of " + named(p.length ? p.slice(-1) : ["a file"]));
    case "grep": return search(r, { git: true });
    case "add": return changes("mark", "files for the next save");
    case "commit": return changes("save", has(r, "--amend") ? "over the last saved change" : "the changes in the project's history");
    case "push": return has(r, "-n") ? null : r.some((x) => /^--force|^-[a-z]*f[a-z]*$|^\+/.test(x)) ? changes("change", "the online copy by replacing its history") : has(r, "--delete", "-d") || p.slice(1).some((x) => x.startsWith(":")) ? changes("del", "a branch online") : changes("send", "the saved changes online");
    case "pull": return changes("bring", "changes from online");
    case "fetch": return reads("get", "what is new online");
    case "clone": return changes("copy", "a project to this computer");
    case "checkout": return r.includes("--") || r.includes(".") ? changes("put", "files back as they were") : has(r, "-b", "-B") ? changes("start", "a new branch") : p.length && hasExt(p[p.length - 1]) && !/^v?\d/.test(p[p.length - 1]) ? changes("put", "files back as they were") : changes("switch", "to another version");
    case "switch": return changes("switch", "to another branch");
    case "restore": return changes("put", "files back as they were");
    case "reset": return has(r, "--hard") ? changes("put", "the project back to an earlier state") : changes("undo", "saved or marked changes");
    case "revert": return changes("undo", "an earlier change with a new one");
    case "branch": return has(r, "-d", "-D", "--delete") ? changes("del", "a branch") : has(r, "-m", "-M", "--move") ? changes("change", "a branch's name") : p.length && !has(r, "--list", "--contains", "--merged", "--no-merged", "--points-at", "-a", "-r") ? changes("make", "a branch") : reads("list", "branches");
    case "tag": return has(r, "-d", "--delete") ? changes("del", "a version tag") : p.length && !has(r, "-l", "--list", "--contains", "--points-at") ? changes("make", "a version tag") : reads("list", "version tags");
    case "merge": return has(r, "--abort") ? changes("stop", "a half-done merge") : changes("join", "another branch into this one");
    case "rebase": return has(r, "--abort") ? changes("stop", "a half-done rebase") : changes("move", "saved changes onto another branch");
    case "cherry-pick": return changes("copy", "a saved change onto this branch");
    case "stash": return r[0] === "list" || r[0] === "show" ? reads("list", "changes that were put aside") : r[0] === "pop" || r[0] === "apply" ? changes("bring", "back changes that were put aside") : r[0] === "drop" || r[0] === "clear" ? changes("del", "changes that were put aside") : changes("put", "unsaved changes aside");
    case "rm": return changes("del", "files from the project");
    case "mv": return changes("move", "files in the project");
    case "apply": return has(r, "--check", "--stat") ? reads("check", "a set of changes") : changes("change", "files from a set of changes");
    case "init": return changes("start", "a new project history");
    case "clean": return r.some((x) => /^-[a-z]*n/.test(x)) ? reads("list", "files a clean-up would delete") : changes("del", "files that are not saved in the history");
    case "worktree": return p[0] === "list" ? reads("list", "the project's working copies") : p[0] === "add" ? changes("make", "a separate working copy") : p[0] === "remove" || p[0] === "prune" ? changes("del", "a separate working copy") : null;
    case "remote": return !p.length || p[0] === "show" || p[0] === "get-url" ? reads("check", "where the online copy is") : changes("change", "where the online copy is");
    case "config": return has(r, "--get", "--list", "-l", "--get-all") || p.length === 1 ? reads("check", "a git setting") : changes("change", "a git setting");
    case "rev-parse": case "describe": case "name-rev": case "symbolic-ref": return reads("check", "which version is in use");
    case "rev-list": return reads("list", "saved changes");
    case "merge-base": return reads("check", "where two branches split");
    case "merge-tree": return reads("check", "whether two branches join cleanly");
    case "ls-files": case "ls-tree": return reads("list", "the project's files");
    case "ls-remote": return reads("check", "what is online");
    case "cat-file": case "for-each-ref": case "show-ref": case "count-objects": case "check-ignore": case "fsck": return reads("check", "the project's history");
    default: return null;
  }
}

// ---- GitHub ----
const GH = {
  pr: { view: [2, "look", "#"], list: [2, "list", "pull requests"], status: [2, "check", "pull requests"], diff: [2, "look", "the changes of #"], checks: [2, "check", "the test results of #"],
    create: [0, "open", "a pull request"], merge: [0, "merge", "#"], comment: [0, "write", "a comment on #"], review: [0, "send", "a review of #"], edit: [0, "change", "#"], close: [0, "close", "#"],
    reopen: [0, "open", "# again"], ready: [0, "mark", "# as ready"], checkout: [0, "switch", "to the code of #"], "update-branch": [0, "change", "# with the newest code"] },
  issue: { view: [2, "look", "#"], list: [2, "list", "issues"], status: [2, "check", "issues"], create: [0, "open", "an issue"], comment: [0, "write", "a comment on #"], close: [0, "close", "#"], edit: [0, "change", "#"], reopen: [0, "open", "# again"] },
  run: { view: [2, "look", "a test run"], list: [2, "list", "test runs"], watch: [2, "wait", "for a test run to finish"], rerun: [0, "rerun", "a test run"], cancel: [0, "stop", "a test run"], download: [0, "get", "the files of a test run"], delete: [0, "del", "a test run"] },
  release: { view: [2, "look", "a release"], list: [2, "list", "releases"], create: [0, "make", "a release"], edit: [0, "change", "a release"], delete: [0, "del", "a release"], upload: [0, "upload", "files to a release"], download: [0, "get", "files of a release"] },
  repo: { view: [2, "look", "the project on GitHub"], list: [2, "list", "projects on GitHub"], clone: [0, "copy", "a project to this computer"], create: [0, "make", "a project on GitHub"], edit: [0, "change", "the project's settings on GitHub"], delete: [0, "del", "a project on GitHub"] },
  auth: { status: [2, "check", "the GitHub sign-in"] },
  label: { list: [2, "list", "labels"] },
};
// gh's other groups share these words, so what was done is known and only the thing is not: "something on GitHub". The groups that work on this computer are left out.
const GH_OTHER = { view: [2, "look", "something on GitHub"], list: [2, "list", "things on GitHub"], run: [0, "start", "something on GitHub"], enable: [0, "change", "something on GitHub"], disable: [0, "change", "something on GitHub"] };
const GH_LOCAL = new Set(["alias", "config", "extension", "extensions", "ext", "skill", "auth"]);
function gh(args) {
  const r = [];
  for (let i = 0; i < args.length; i++) { if (args[i] === "-R" || args[i] === "--repo") i++; else if (!/^(--repo=|-R.)/.test(args[i])) r.push(args[i]); }
  const [group, sub] = r, rest = r.slice(2);
  if (group === "api") return ghApi(r.slice(1));
  if (group === "search") return reads("search", "GitHub");
  const known = Object.hasOwn(GH, group) ? GH[group] : GH_LOCAL.has(group) ? {} : GH_OTHER, row = Object.hasOwn(known, sub) ? known[sub] : null;
  if (!row) return null;
  const num = (plain(rest)[0] || "").match(/^#?(\d+)$|\/(?:pull|issues)\/(\d+)\/?$/), thing = group === "issue" ? "issue" : "pull request";
  const what = group === "pr" && sub === "ready" && rest.includes("--undo") ? "# back to draft" : row[2];
  return a(row[0], row[1], what.replace("#", num ? thing + " " + (num[1] || num[2]) : (group === "issue" ? "an " : "a ") + thing));
}
function ghApi(r) {
  const method = (valueOf(r, "-X", "--method") || (r.find((x) => /^-X./.test(x)) || "").slice(2)).toUpperCase();
  const fields = r.some((x) => /^(-f|-F|--field|--raw-field|--input)(=|$)|^-[fF]./.test(x));
  if (r.includes("graphql")) return r.some((x) => /\bmutation\b|=@/.test(x)) || has(r, "--input") ? changes("change", "something on GitHub") : reads("read", "data from GitHub");
  if (method === "DELETE") return changes("del", "something on GitHub");
  if (method ? method !== "GET" : fields) return changes("send", "a change to GitHub");
  return reads("read", "data from GitHub");
}

// ---- search, files ----
const SEARCH_TAKES = ["-A", "-B", "-C", "-m", "-g", "-t", "-T", "-d", "-M", "-j", "--glob", "--type", "--max-count", "--max-depth", "--include", "--exclude", "--exclude-dir", "--context", "--color"];
function search(args, { git: inGit = false } = {}) {
  if (args.includes("--files")) return reads("list", "the project's files");
  const given = args.some((x) => /^-[a-zA-Z]*[ef]$/.test(x) || x === "--regexp" || x === "--file");
  const w = plain(args, [...SEARCH_TAKES, "-e", "-f", "--regexp", "--file"]);
  const e = valueOf(args, "-e", "--regexp");
  const words = plainWords(given ? e : w[0]);
  let files = given ? w : w.slice(1);
  const dash = args.indexOf("--"); if (inGit && dash >= 0) files = args.slice(dash + 1);
  if (!given && !w.length) return null;
  const what = words ? "“" + words + "”" : "matching lines";
  const where = (f) => (!f.length ? "the files" : f.length === 1 ? nameOfPath(f[0], "one file") : named(f));
  return onFiles(2, "search", "search:" + what, files, (f) => where(f) + " for " + what);
}

// PowerShell's parameters, whatever their case: those that name the files, those with a value that is not a file, and switches.
const PS_PATH = new Set(["-path", "-literalpath"]);
const PS_VALUE = new Set(["-tail", "-totalcount", "-head", "-first", "-last", "-encoding", "-filter", "-include", "-exclude", "-depth", "-delimiter", "-readcount", "-erroraction", "-pattern", "-value", "-itemtype", "-destination", "-name", "-id"]);
const PS_SWITCH = new Set(["-recurse", "-force", "-raw", "-file", "-directory", "-hidden"]);
/** -> { files, params } or null when something in it is not understood. */
function powershell(args, { values = PS_VALUE } = {}) {
  const files = [], params = new Map();
  for (let i = 0; i < args.length; i++) {
    const x = args[i], k = x.toLowerCase();
    if (!x.startsWith("-")) { files.push(x); continue; }
    if (PS_SWITCH.has(k)) { params.set(k, true); continue; }
    if (!PS_PATH.has(k) && !values.has(k)) return null;
    const v = args[++i];
    if (v === undefined) return null;
    params.set(k, v);
    if (PS_PATH.has(k)) files.push(v);
  }
  return files.some((f) => f.includes(",")) ? null : { files, params };
}
const psFiles = (rank, v, words) => (args) => { const p = powershell(args); if (!p || !p.files.length) return null; return a(rank, v, words(p)); };
const POWERSHELL = {
  "get-content"(args) {
    const p = powershell(args); if (!p || p.files.length !== 1) return null;
    const h = (...n) => n.some((x) => p.params.has(x));
    return h("-tail", "-last") ? reads("look", "the end of " + named(p.files)) : h("-totalcount", "-head", "-first") ? reads("look", "the start of " + named(p.files)) : contents(p.files);
  },
  "get-childitem"(args) {
    const p = powershell(args, { values: new Set([...PS_VALUE].filter((x) => x !== "-name")) }); if (!p || p.files.length > 1) return null;      // a second plain word is a filter, not another folder
    return reads("list", "the " + (p.params.has("-directory") ? "folders" : "files") + " in " + (p.files.length ? nameOfPath(p.files[0], "a folder") : "this folder"));
  },
  "select-string"(args) {
    const p = powershell(args); if (!p) return null;
    const given = p.params.get("-pattern"), files = given === undefined ? p.files.slice(1) : p.files, words = plainWords(given === undefined ? p.files[0] : given);
    return reads("search", (files.length ? named(files, "one file") : "the files") + " for " + (words ? "“" + words + "”" : "matching lines"));
  },
  "test-path": psFiles(2, "check", (p) => "whether " + nameOfPath(p.files[0]) + " exists"),
  "remove-item": psFiles(0, "del", (p) => named(p.files)),
  "copy-item": psFiles(0, "copy", (p) => nameOfPath(p.files[0])),
  "move-item": psFiles(0, "move", (p) => nameOfPath(p.files[0])),
  "new-item": psFiles(0, "make", (p) => nameOfPath(p.files[0])),
  "set-content": psFiles(0, "wrote", (p) => nameOfPath(p.files[0])),
  "add-content": psFiles(0, "change", (p) => nameOfPath(p.files[0])),
  "out-file": psFiles(0, "wrote", (p) => nameOfPath(p.files[0])),
  "get-process": () => reads("check", "which programs are running"),
  "get-service": () => reads("check", "the background services"),
  "stop-process": () => changes("stop", "a running program"),
  "restart-service": () => changes("restart", "a background service"),
  "stop-service": () => changes("stop", "a background service"),
  "start-service": () => changes("start", "a background service"),
  "invoke-webrequest": (args) => psWeb(args),
  "invoke-restmethod": (args) => psWeb(args),
};
function psWeb(args) {
  const low = args.map((x) => (x.startsWith("-") ? x.toLowerCase() : x));
  const url = valueOf(low, "-uri") || low.find((x) => /^https?:/i.test(x)), method = String(valueOf(low, "-method") || "get").toUpperCase(), site = siteName(url);
  if (method === "DELETE") return changes("send", "a delete request to " + site);
  if (low.includes("-body") || low.includes("-infile") || low.includes("-form") || !/^(GET|HEAD)$/.test(method)) return changes("send", "data to " + site);
  return low.includes("-outfile") ? changes("get", "a file from " + site) : reads("read", "from " + site);
}
const PS_ALIAS = { cat: "get-content", gc: "get-content", type: "get-content", ls: "get-childitem", dir: "get-childitem", gci: "get-childitem", sls: "select-string", rm: "remove-item", del: "remove-item", cp: "copy-item", mv: "move-item", iwr: "invoke-webrequest", irm: "invoke-restmethod" };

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
    const x = args[i];
    if (x.startsWith("--")) {
      const eq = x.indexOf("="), name = x.slice(2, eq < 0 ? undefined : eq);
      if (CURL_LONG_SWITCH.has(name) && eq < 0) set(name, "");
      else if (CURL_LONG_VALUE.has(name)) { const v = eq < 0 ? args[++i] : x.slice(eq + 1); if (v === undefined) return null; set(name, v); }
      else return null;
    } else if (x.length > 1 && x.startsWith("-")) {
      for (let j = 1; j < x.length; j++) {
        const c = x[j];
        if (CURL_VALUE.includes(c)) { const v = x.slice(j + 1) || args[++i]; if (v === undefined) return null; set(CURL_SHORT[c] || "", v); break; }
        if (!CURL_SWITCH.includes(c)) return null;
        set(CURL_SHORT[c] || "", "");
      }
    } else urls.push(x);
  }
  if (urls.length !== 1) return null;
  return { url: urls[0], method: method || (head ? "HEAD" : ""), sends: upload || (data && !get), saves };
}

const tests = () => runs("the project's tests");
const npmLike = (args) => {
  const w = plain(args, ["--prefix", "-w", "--workspace", "-C", "--dir"]), sub = w[0];
  if (sub === "test" || sub === "t") return tests();
  if (sub === "run" || sub === "run-script") return w[1] ? (/^test(:|$)/.test(w[1]) ? tests() : plainWords(w[1].replace(/[:.]/g, " ")) ? runs("the project's “" + w[1] + "” script") : runs("one of the project's scripts")) : reads("list", "the project's scripts");
  if (sub === "ci" || sub === "install" || sub === "i" || sub === "add") return changes("install", w[1] && SAFE.test(w[1]) ? "the package " + w[1] : "the packages the project needs");
  if (sub === "uninstall" || sub === "remove" || sub === "rm") return changes("del", "a package");
  if (sub === "ls" || sub === "list" || sub === "view" || sub === "outdated" || sub === "why") return reads("check", "the installed packages");
  if (sub === "audit") return w[1] === "fix" ? changes("change", "packages with known problems") : reads("check", "the packages for known problems");
  if (sub === "publish") return changes("publish", "a package");
  if (sub === "exec" || sub === "x" || sub === "dlx") return tool(args.slice(args.indexOf(sub) + 1).filter((x) => x !== "--"));
  return null;
};
// a tool started through npx or npm exec
function tool(args) {
  let i = 0; while (i < args.length && args[i].startsWith("-")) i += args[i] === "-p" || args[i] === "--package" ? 2 : 1;
  const name = args[i], r = args.slice(i + 1);
  if (name === "vitest" || name === "jest" || name === "mocha") return tests();
  if (name === "playwright" && r[0] === "test") return runs("the browser tests");
  if (name === "tsc") return reads("check", "the code's types");
  if (name === "eslint") return has(r, "--fix") ? changes("change", "files to fix style problems") : reads("check", "the code's style");
  if (name === "prettier") return has(r, "--write", "-w") ? changes("change", "the layout of files") : reads("check", "the code's layout");
  return name && SAFE.test(baseName(name)) ? { unknown: baseName(name) } : null;
}

const script = (file) => runs("the program " + nameOfPath(file, "from a file"));
function interpreter(lang, inline) {
  return (args, o) => {
    if (has(args, "--version", "-v", "-V") && args.length === 1) return reads("check", "which version of " + lang + " is installed");
    if (args.some((x) => inline.includes(x))) return runs("a short piece of " + lang);
    if (lang === "JavaScript" && args.includes("--test")) return tests();
    if (lang === "JavaScript" && (args[0] === "--check" || args[0] === "-c") && args[1]) return reads("check", nameOfPath(args[1]) + " for mistakes in how it is written");
    const i = args.indexOf("-m"); if (lang === "Python" && i >= 0) { const m = args[i + 1]; return !m || !SAFE.test(m) ? null : m === "pytest" || m === "unittest" ? tests() : runs("the Python tool " + m); }
    const w = plain(args, ["--import", "--require", "-r", "-W", "-X"]);
    if (!w.length || w[0] === "-") return o.fed || o.piped ? runs("a short piece of " + lang) : null;
    return script(w[0]);
  };
}

function shellScript(args, o) {
  const at = args.findIndex((x) => /^-[a-z]*c$/.test(x));
  if (at >= 0) { const inner = args[at + 1]; if (inner === undefined || o.depth > 2) return null; const got = read(inner, false, o.depth + 1); return got.length ? got : null; }
  if (has(args, "-n")) { const f = plain(args)[0]; return f ? reads("check", nameOfPath(f) + " for mistakes in how it is written") : null; }
  const f = plain(args, ["-o"])[0];
  if (f && f !== "-") return runs("the script " + nameOfPath(f, "from a file"));
  return o.fed ? runs("a short shell script") : null;
}

const sshHost = (args) => {
  let i = 0; while (i < args.length && args[i].startsWith("-")) i += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[i]) ? 2 : 1;
  return { at: i, host: args[i] ? args[i].replace(/^.*@/, "") : "" };
};
const onFileArgs = (rank, v, key, words, takes = []) => (args) => { const f = plain(args, takes); return f.length ? onFiles(rank, v, key, f, words) : null; };
const simple = (rank, v, obj) => () => a(rank, v, obj);

// program -> (its arguments, { piped, fed }) -> an action, a list of them, or null (not understood: counted)
const COMMANDS = {
  git, gh,
  grep: (args) => search(args), egrep: (args) => search(args), fgrep: (args) => search(args), rg: (args) => search(args),
  cat: (args) => { const f = plain(args); return f.length ? contents(f) : null; },
  nl: (args) => { const f = plain(args, ["-b", "-w"]); return f.length ? contents(f) : null; },
  less: (args) => { const f = plain(args); return f.length ? contents(f) : null; },
  head: (args) => { const f = plain(args, ["-n", "-c"]); return f.length ? onFiles(2, "look", "head", f, (x) => "the start of " + (x.length > 1 ? x.length + " files" : named(x))) : null; },
  tail: (args) => { const f = plain(args, ["-n", "-c"]).filter((x) => !/^\+\d+$/.test(x)); return f.length ? onFiles(2, "look", "tail", f, (x) => "the end of " + (x.length > 1 ? x.length + " files" : named(x))) : null; },
  sed(args) {
    const f = plain(args, ["-e", "-f"]).slice(has(args, "-e", "-f") ? 0 : 1);
    if (!f.length) return null;
    if (args.some((x) => /^-[a-zA-Z]*i|^--in-place/.test(x))) return onFiles(0, "change", "sed-i", f, (x) => "text inside " + named(x));
    return partOf(f);
  },
  awk(args) {
    const w = plain(args, ["-F", "-v", "-f"]), prog = w[0] || "";
    if (/system\s*\(|>|\||getline/.test(prog) || args.includes("-i")) return null;
    return w.length > 1 ? onFiles(2, "read", "awk", w.slice(1), (x) => named(x)) : null;
  },
  jq: (args) => { const w = plain(args, ["--arg", "--argjson"]); return w.length > 1 ? onFiles(2, "read", "jq", w.slice(1), (x) => named(x)) : null; },
  wc: onFileArgs(2, "count", "wc", (f) => "the size of " + named(f)),
  ls: (args) => { const f = plain(args, ["-I", "--ignore", "--time-style"]); return onFiles(2, "list", "ls", f, (x) => (x.length > 1 ? "the files in " + x.length + " places" : "the files in " + (x.length ? nameOfPath(x[0], "a folder") : "this folder"))); },
  tree: (args) => reads("list", "the files in " + nameOfPath(plain(args, ["-L", "-I"])[0] || ".", "a folder")),
  find(args) {
    if (args.some((x) => /^-(exec|execdir|ok)$/.test(x))) {
      const at = args.findIndex((x) => /^-(exec|execdir|ok)$/.test(x)), inner = args[at + 1];
      const did = /^(rm|rmdir)$/.test(inner || "") ? changes("del", "the files it found") : inner && SAFE.test(baseName(inner)) ? { unknown: baseName(inner) } : { unknown: "" };
      return [reads("search", "for files"), did];
    }
    if (args.includes("-delete")) return changes("del", "files that match a search");
    const root = args[0] && !args[0].startsWith("-") ? nameOfPath(args[0], "a folder") : "this folder";
    return reads("search", root + " for files");
  },
  stat: onFileArgs(2, "check", "stat", (f) => "details of " + named(f), ["-c", "--format"]),
  file: onFileArgs(2, "check", "file", (f) => "what kind of file " + named(f) + (f.length > 1 ? " are" : " is")),
  du: () => reads("check", "how much space files use"),
  df: () => reads("check", "free disk space"),
  free: () => reads("check", "free memory"),
  ps: () => reads("check", "which programs are running"),
  pgrep: () => reads("check", "which programs are running"),
  uptime: () => reads("check", "how long this computer has been on"),
  nproc: () => reads("check", "how many processors there are"),
  ss: () => reads("check", "which network ports are in use"),
  netstat: () => reads("check", "which network ports are in use"),
  date: (args) => (has(args, "-s", "--set") ? changes("set", "the clock") : reads("check", "the time")),
  pwd: () => reads("check", "which folder this is"),
  whoami: () => reads("check", "which user this is"),
  id: () => reads("check", "which user this is"),
  hostname: (args) => (plain(args).length ? null : reads("check", "the computer's name")),
  uname: () => reads("check", "which system this is"),
  which: (args) => { const w = plain(args); return w.length ? reads("check", "where " + (w.length === 1 && SAFE.test(w[0]) ? w[0] + " is" : "some programs are") + " installed") : null; },
  printenv: () => reads("look", "the shell's settings"),
  env: () => reads("look", "the shell's settings"),
  readlink: () => reads("check", "where a link points"),
  realpath: () => reads("check", "a file's full location"),
  sha256sum: onFileArgs(2, "check", "sum", (f) => "the fingerprint of " + named(f)),
  md5sum: onFileArgs(2, "check", "sum", (f) => "the fingerprint of " + named(f)),
  diff: (args) => { const f = plain(args, ["-U", "-x"]); return f.length >= 2 ? reads("compare", nameOfPath(f[0]) === nameOfPath(f[1]) ? "two copies of " + nameOfPath(f[0]) : nameOfPath(f[0]) + " and " + nameOfPath(f[1])) : null; },
  cmp: (args) => COMMANDS.diff(args),
  cp: (args) => { const f = plain(args); return f.length > 1 ? changes("copy", f.length === 2 ? nameOfPath(f[0]) : f.length - 1 + " files") : null; },
  mv: (args) => { const f = plain(args); return f.length > 1 ? changes("move", f.length === 2 ? nameOfPath(f[0]) : f.length - 1 + " files") : null; },
  rm: onFileArgs(0, "del", "rm", (f) => named(f)),
  rmdir: onFileArgs(0, "del", "rm", (f) => named(f)),
  mkdir: (args) => { const f = plain(args, ["-m"]); return f.length ? onFiles(0, "make", "mkdir", f, (x) => (x.length > 1 ? x.length + " folders" : "the folder " + nameOfPath(x[0], "it needs"))) : null; },
  touch: onFileArgs(0, "change", "touch", (f) => "the date of " + named(f) + ", or made it", ["-d", "-t"]),
  chmod: (args) => { const f = args.filter((x) => !x.startsWith("-")).slice(1); return f.length ? changes("change", "who may use " + named(f)) : null; },
  chown: (args) => { const f = plain(args).slice(1); return f.length ? changes("change", "who owns " + named(f)) : null; },
  ln: (args) => (plain(args).length ? changes("make", "a link to a file") : null),
  tee: (args) => { const f = plain(args).filter((x) => x !== "/dev/null"); return f.length ? changes(has(args, "-a") ? "change" : "wrote", named(f)) : null; },
  tar: (args) => (/x/.test((args[0] || "").replace(/^--.*/, "")) || has(args, "--extract") ? changes("make", "files by unpacking an archive") : /c/.test((args[0] || "").replace(/^--.*/, "")) || has(args, "--create") ? changes("make", "an archive of files") : /t/.test(args[0] || "") ? reads("list", "what is in an archive") : null),
  unzip: (args) => (has(args, "-l", "-t") ? reads("list", "what is in an archive") : changes("make", "files by unpacking an archive")),
  kill: (args) => (has(args, "-0") ? reads("check", "whether a program is running") : has(args, "-l") ? null : changes("stop", "a running program")),
  pkill: () => changes("stop", "running programs"),
  systemctl(args) {
    const w = plain(args, ["-n", "-p", "-t", "-H", "-M"]), sub = w[0];
    const unit = w[1] && /^[\w@.-]{1,40}$/.test(w[1]) ? "the " + w[1].replace(/\.(service|timer|socket)$/, "") + " service" : "a background service";
    if (!sub || /^(status|is-active|is-enabled|is-failed|show|cat|list-units|list-timers|list-unit-files)$/.test(sub)) return reads("check", w[1] ? unit : "the background services");
    if (sub === "restart" || sub === "reload" || sub === "try-restart") return changes("restart", unit);
    if (sub === "start") return changes("start", unit);
    if (sub === "stop") return changes("stop", unit);
    if (/^(enable|disable|daemon-reload|mask|unmask)$/.test(sub)) return changes("change", "which services start by themselves");
    return null;
  },
  journalctl: () => reads("read", "the system's log"),
  "systemd-run": () => runs("a command as a background job"),
  tmux(args) {
    const sub = plain(args, ["-L", "-S", "-f"])[0];
    if (/^(ls|list-.*|capture-pane|display-message|has-session|show-.*)$/.test(sub || "")) return reads("look", "a terminal session");
    if (/^kill-/.test(sub || "")) return changes("stop", "a terminal session");
    if (sub === "send-keys") return changes("send", "key presses to a terminal session");
    return sub === "new-session" || sub === "new" ? changes("start", "a terminal session") : null;
  },
  docker(args) {
    const w = plain(args);
    return w[0] === "ps" || w[0] === "images" ? reads("list", "containers") : w[0] === "logs" ? reads("read", "a container's log") : null;
  },
  node: interpreter("JavaScript", ["-e", "-p", "--eval", "--print"]),
  python3: interpreter("Python", ["-c"]),
  npm: npmLike, pnpm: npmLike, yarn: npmLike,
  npx: (args) => tool(args),
  vitest: tests, jest: tests, pytest: tests,
  tsc: () => reads("check", "the code's types"),
  eslint: (args) => tool(["eslint", ...args]),
  prettier: (args) => tool(["prettier", ...args]),
  cargo: (args) => (args[0] === "test" ? tests() : args[0] === "check" || args[0] === "clippy" ? reads("check", "that the code is sound") : args[0] === "build" ? runs("a build of the program") : null),
  make: (args) => (plain(args)[0] === "test" ? tests() : runs("a build step")),
  pip: (args) => (args[0] === "install" ? changes("install", "Python packages") : args[0] === "list" || args[0] === "show" ? reads("check", "the Python packages") : null),
  bash: shellScript, sh: shellScript, zsh: shellScript,
  ssh(args) {
    const { at, host } = sshHost(args); if (!host) return null;
    const where = /^[\w.-]{1,40}$/.test(host) ? "another computer (" + host + ")" : "another computer";
    return args.length > at + 1 ? runs("a command on " + where) : a(1, "open", "a connection to " + where);
  },
  scp: (args) => { const w = plain(args, ["-i", "-P", "-o", "-F", "-J"]); return w.length > 1 ? changes("copy", "files " + (w[w.length - 1].includes(":") ? "to" : "from") + " another computer") : null; },
  rsync: (args) => (has(args, "-n", "--dry-run") ? reads("check", "which files a copy would change") : changes("copy", "files with rsync")),
  curl(args) {
    const c = curlCall(args); if (!c) return null;
    const site = siteName(c.url);
    if (c.method === "DELETE") return changes("send", "a delete request to " + site);
    if (c.sends) return changes("send", "data to " + site);
    if (c.method && c.method !== "GET" && c.method !== "HEAD") return changes("send", "a " + c.method.replace(/[^A-Z]/g, "") + " request to " + site);
    return c.saves ? changes("get", "a file from " + site) : reads("read", "from " + site);
  },
  wget: (args) => { const u = args.find((x) => /^https?:/i.test(x)); return u && !args.some((x) => /^--(post|method|body)/.test(x)) ? changes("get", "a file from " + siteName(u)) : null; },
};
const ALIAS = { python: "python3", py: "python3", pwsh: "powershell" };

// Parts that only set the scene. What they say is used when a command is nothing else.
const SETUP = {
  cd: a(2, "switch", "to another folder"), pushd: a(2, "switch", "to another folder"), popd: a(2, "switch", "to another folder"), "set-location": a(2, "switch", "to another folder"),
  sleep: a(2, "wait", "a moment"), "start-sleep": a(2, "wait", "a moment"), wait: a(2, "wait", "for something to finish"),
  echo: a(2, "printed", "a note"), printf: a(2, "printed", "a note"), "write-output": a(2, "printed", "a note"), "write-host": a(2, "printed", "a note"),
  export: a(2, "set", "up values for later commands"), set: a(2, "set", "up values for later commands"), unset: a(2, "set", "up values for later commands"),
  shopt: a(2, "set", "up the shell"), umask: a(2, "set", "up the shell"), ulimit: a(2, "set", "up the shell"), trap: a(2, "set", "up the shell"), local: a(2, "set", "up values for later commands"), declare: a(2, "set", "up values for later commands"), read: a(2, "read", "some input"),
  true: null, false: null, ":": null, test: null, "[": null, "[[": null, "]]": null, exit: null, return: null, break: null, continue: null, shift: null,
};
// In a pipe these only shape the output of what came before.
const FILTERS = new Set(["head", "tail", "cut", "sort", "uniq", "wc", "tr", "column", "jq", "grep", "egrep", "fgrep", "rg", "sed", "awk", "cat", "less", "more", "nl", "tac", "rev", "fold", "paste", "base64",
  "select-object", "where-object", "sort-object", "measure-object", "out-string", "out-null", "format-table", "format-list", "convertfrom-json", "convertto-json", "foreach-object", "select-string"]);
const changesInPipe = (name, args) => (name === "sed" && args.some((x) => /^-[a-zA-Z]*i|^--in-place/.test(x))) || (name === "sort" && has(args, "-o", "--output")) || (name === "awk" && args.some((x) => /system\s*\(|>|\|\s*"/.test(x)));
const READERS = new Set(["cat", "head", "tail", "wc"]);
const WRAPPERS = { nohup: 0, time: 0, command: 0, stdbuf: 0, setsid: 0, sudo: 0, nice: 0, ionice: 0, timeout: 1, env: 0, xargs: 0 };
const WRAPPER_VALUES = { sudo: ["-u", "-g"], nice: ["-n"], ionice: ["-c", "-n", "-p"], timeout: ["-s", "-k", "--signal", "--kill-after"], env: ["-u", "--unset", "-C"], xargs: ["-I", "-n", "-P", "-L", "-d", "-E", "-s"], stdbuf: ["-i", "-o", "-e"] };
const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "{", "}", "done", "fi", "esac"]);
const PROGRAM = /^[A-Za-z][\w.+-]{0,24}$/;

function one(seg, ps, depth) {
  let w = [...seg.words];
  const saved = seg.out.filter((f) => !/^(\/dev\/(null|stderr|stdout|tty)|nul|\$null)$/i.test(f));
  const written = (list) => {
    if (!saved.length) return list;
    const to = nameOfPath(saved[saved.length - 1]);
    if (!list.length || list.every((x) => x.setup)) return [changes(seg.append ? "change" : "wrote", to)];
    return list.map((x, n) => (n || x.unknown !== undefined ? x : { ...x, rank: 0, suffix: " (saved to " + to + ")" }));
  };
  let assigned = false;
  while (w.length && KEYWORDS.has(w[0])) w.shift();
  if (w[0] === "for" || w[0] === "select" || w[0] === "function") return written([]);
  for (;;) {
    if (w.length && /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/.test(w[0])) w.shift();
    else if (ps && w.length && /^\$[\w:]+$/.test(w[0]) && w[1] === "=") { w = w.slice(2); assigned = true; }
    else if (ps && w.length && /^\$[\w:]+=/.test(w[0])) { w.shift(); assigned = true; }
    else break;
  }
  let fromInput = false;
  for (;;) {
    const name = w.length ? baseName(w[0]).toLowerCase() : "";
    if (!Object.hasOwn(WRAPPERS, name) || (name === "env" && w.length === 1)) break;
    if (name === "command" && (w[1] === "-v" || w[1] === "-V")) { w = ["which", ...w.slice(2)]; break; }
    if (name === "xargs") fromInput = true;
    let i = 1;
    while (i < w.length && (w[i].startsWith("-") || (name === "env" && w[i].includes("=")))) i += (WRAPPER_VALUES[name] || []).includes(w[i]) ? 2 : 1;
    w = w.slice(i + WRAPPERS[name]);
  }
  if (!w.length || (assigned && w.length === 1 && !Object.hasOwn(POWERSHELL, w[0].toLowerCase()) && !Object.hasOwn(COMMANDS, w[0].toLowerCase()))) return written([]);      // $x = 'a value'
  const head = w[0], name = (/[\\/]$/.test(head) ? head : baseName(head)).toLowerCase().replace(/\.(exe|cmd)$/, ""), args = w.slice(1);
  if (seg.from && READERS.has(name) && !plain(args, ["-n", "-c"]).length) args.push(seg.from);      // wc -l < notes.txt
  if (head.includes("$")) return ps && !args.length ? written([]) : ps && /^\$[\w:.]+$/.test(head) && /^-(eq|ne|like|match|gt|lt|ge|le|notlike|notmatch)$/i.test(args[0] || "") ? written([]) : written([{ unknown: "" }]);
  if (name === "eval") return args.length === 1 && ENV.test(args[0]) && !args[0].includes("$_") ? [] : written([{ unknown: "eval" }]);
  if (name === "source" || name === ".") return /env|activate|profile|rc$|nvm/i.test(args[0] || "") ? written([{ ...a(2, "load", "settings for the shell"), setup: true }]) : written([args[0] ? runs("the script " + nameOfPath(args[0], "from a file")) : { unknown: "" }]);
  if (Object.hasOwn(SETUP, name)) return written(SETUP[name] ? [{ ...SETUP[name], setup: true }] : []);
  if (args.length === 1 && (args[0] === "--version" || args[0] === "-version") && PROGRAM.test(name)) return written([reads("check", "which version of " + name + " is installed")]);
  if (args.includes("--help") && PROGRAM.test(name)) return written([reads("read", "the help for " + name)]);
  if (seg.piped && !fromInput && FILTERS.has(name) && !changesInPipe(name, args)) return written([]);
  if (name === "cat" && !plain(args).length) return written([]);      // it only passes on what it is given
  let rule = Object.hasOwn(ALIAS, name) ? ALIAS[name] : name, got = null;
  if (ps && Object.hasOwn(PS_ALIAS, rule)) rule = PS_ALIAS[rule];
  else if ((rule === "cat" || rule === "ls" || rule === "dir") && args.some((x) => /^-(path|literalpath|tail|totalcount|filter|recurse)$/i.test(x))) rule = PS_ALIAS[rule];
  if (name === "dir" && args.some((x) => /^\/[a-z?](:\S*)?$/i.test(x))) return written([{ unknown: "dir" }]);      // cmd's switches, not folders
  const o = { piped: seg.piped, fed: seg.fed, depth };
  if (has(args, "--dry-run") && rule !== "rsync") got = null;
  else if (Object.hasOwn(POWERSHELL, rule)) got = POWERSHELL[rule](args);
  else if (Object.hasOwn(COMMANDS, rule)) {
    got = COMMANDS[rule](args, o);
    if (!got && fromInput && (rule === "rm" || rule === "rmdir")) got = changes("del", "the files it was given");
  }
  else if (/\.(sh|ps1|py|js|mjs|cjs)$/i.test(head) || /^(\.{1,2}|~)?[\\/]/.test(head)) got = SAFE.test(name) ? runs("the program " + baseName(head)) : null;
  if (!got) return written([{ unknown: PROGRAM.test(name) ? name : "" }]);
  return written([].concat(got));
}

function read(cmd, ps, depth) {
  const list = [];
  for (const seg of parts(cmd, ps)) list.push(...one(seg, ps, depth));
  return list;
}

/** The actions of a command; ps: it ran in PowerShell. Never empty for a command with text: what cannot be read is one unknown action. */
export function commandActions(cmd, ps = false) {
  const text = String(cmd || "").trim();
  if (!text) return [];
  let list;
  try { list = text.length > 20000 ? [{ unknown: "" }] : read(text, ps, 0); } catch { list = [{ unknown: "" }]; }
  const work = list.filter((x) => !x.setup);
  if (work.length) return work;
  const real = list.filter((x) => x.v !== V.printed && x.v !== V.switch);
  return [real[0] || list.find((x) => x.v === V.printed) || list[0] || { unknown: "" }];
}
