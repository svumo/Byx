// A shell command in plain words (pure, unit-tested in node through lib/stepWords.js). The command is split into its parts (; && || | and new lines outside quotes,
// $( ) and subshells included), set-up parts and pure output filters are left out, and each other part becomes an action. A part that is not understood is counted,
// never guessed, and no command text is ever put into a sentence: only file names, folder names, host names, plain search words and numbers.
//
// An action: { rank, v, obj } or { rank, v, files, key, say } (actions with one key are merged, their files together), or { unknown: program name or "" }.
// rank 0 changes something, 1 runs something whose effect is not known, 2 only reads. v: the verb as [done, running, after "Tried to"].
// hard: a delete, a force push, a change on another computer or online, or another change that is hard to undo: a sentence always counts it apart (lib/stepWords.js).
// easy: a change on this computer that is easily undone (a folder made, a branch switched to). Every other change, and everything that runs, is said to be one that may change
// something when a sentence has no room to name it.
// Rank 2 is for what is known to read: a sub-command, an option or an expression that is not known, or that can write, makes the part unknown.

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
const reads = (v, obj) => a(2, v, obj), runs = (obj) => a(1, "run", obj), changes = (v, obj) => a(0, v, obj), hard = (x) => ({ ...x, hard: true }), easy = (v, obj) => ({ ...a(0, v, obj), easy: true });
// Words that say a part this file does not know may delete or change something for good ("kubectl delete", "psql -c 'DROP TABLE x'"). They only decide what is named first:
// a part that is not known is never called harmless, with or without them.
const RISKY = /(^|[^a-z])(rm|rmi|rmdir|rimraf|ri|rd|delete\w*|del|destroy|drop\w*|purge|prune|remove\w*|uninstall|truncate|wipe|erase|unlink|shred|mkfs|dd|fdisk|reset|revoke|kill|terminate|force|overwrite|push|publish|deploy|apply|down|flush\w*|clear-\w+|clc|mir|crontab\s+(\S+\s+)*-r)([^a-z]|$)/i;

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
/** What a delete takes away: a whole disk says so, and a name that cannot be read is "something", not "a file" (it may be a folder with everything in it). */
const gone = (files) => (files.some((f) => /^(\/|[a-z]:[\\/]?)\*?$/i.test(String(f))) ? "everything on a disk" : named(files, "something"));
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
const ENV = /^\s*(?:[\w.~/\\-]*[\\/])?(?:ssh-agent|direnv|fnm|nvm|pyenv|rbenv|nodenv)(?:\s[^;|&<>$`()]*)?[)`]?$/i;      // a program known to print settings, and nothing beside it
// PowerShell: methods that only give a value back. Any other method call is a part of its own that is not understood.
const PS_VALUE_METHODS = new Set(["tostring", "trim", "trimstart", "trimend", "split", "substring", "tolower", "toupper", "contains", "containskey", "startswith", "endswith", "indexof", "lastindexof", "padleft", "padright", "gettype", "equals", "isnullorempty", "isnullorwhitespace", "getfilename", "getextension"]);
/** -> the command's parts in the order they would run: { words: [text], out: [files written to], piped, fed (text given to it on its input), invoked (PowerShell's & in front) }. Throws when it cannot be read. */
const UNREAD = () => ({ words: ["$_"], out: [], piped: false, fed: false, invoked: true });      // something runs here that is not read
function parts(src, ps) {
  if (ps && /[\u2018-\u201e]/.test(src)) throw new Error("quote");      // PowerShell takes curly quotes as quotes
  const segs = [];
  let i = 0;
  // value: the inside of a PowerShell method's ( ): a value, in which only ( ), $( ) and { } hold commands
  function read(end, depth, value = false) {
    if (depth > 8) throw new Error("too deep");
    let words = [], out = [], from = "", append = false, word = null, piped = false, fed = false, want = "", heredocs = [], invoked = false;
    const add = (c) => { word = (word || "") + c; };
    const endWord = () => {
      if (word === null) return;
      if (want === "out") out.push(word); else if (want === "from") from = word; else if (!want) words.push(word);
      want = ""; word = null;
    };
    const endSeg = (pipe = false) => {
      endWord();
      if (!value && (words.length || out.length)) { const seg = { words, out, from, append, piped, fed, invoked, text: "", before: piped ? segs[segs.length - 1] : null }; segs.push(seg); for (const d of heredocs) d.seg = d.seg || seg; }
      words = []; out = []; from = ""; append = false; fed = false; piped = pipe; want = ""; invoked = false;
    };
    const nested = (close) => {
      const at = segs.length, start = i;
      read(close, depth + 1);
      const env = words[0] === "eval" && ENV.test(src.slice(start, i));      // eval "$(…env…)" only sets the scene: what made the settings is no step of the work
      if (env) segs.length = at;
      add(env ? "env" : "$_");
    };
    const testing = () => !ps && word !== "]]" && words.includes("[[") && !words.includes("]]") && words.slice(0, words.indexOf("[[")).every((w) => KEYWORDS.has(w));      // in [[ ]] < and > compare
    while (i < src.length) {
      const c = src[i], n = src[i + 1];
      if (c === end) { i++; endSeg(); return; }
      if (c === (ps ? "`" : "\\") && (n === "\n" || (n === "\r" && src[i + 2] === "\n"))) { i += n === "\r" ? 3 : 2; continue; }
      if (ps && c === "`" && n !== undefined) { add(n); i += 2; continue; }
      if (ps && c === "<" && n === "#") { const e = src.indexOf("#>", i + 2); if (e < 0) throw new Error("comment"); endWord(); i = e + 2; continue; }
      if (ps && c === "@" && word === null && /^@["'][ \t]*\r?\n/.test(src.slice(i, i + 80))) {      // a here-string: up to a line that starts with its closing mark
        const e = src.indexOf("\n" + n + "@", i + 2); if (e < 0) throw new Error("here-string");
        if (n === '"' && src.slice(i, e).includes("$(")) segs.push(UNREAD());
        add("$_"); i = e + 3; continue;
      }
      if (!ps && c === "$" && n === "'") {      // $'...': here a backslash does escape a quote
        let e = i + 2; while (e < src.length && src[e] !== "'") e += src[e] === "\\" ? 2 : 1;
        if (e >= src.length) throw new Error("quote"); add(src.slice(i + 2, e)); i = e + 1; continue;
      }
      if (!ps && c === "\\" && n !== undefined && " '\"\\;&|()<>$#`".includes(n) ) { add(n); i += 2; continue; }      // any other backslash is a letter: Windows paths are full of them
      if (c === " " || c === "\t" || c === "\r") { endWord(); i++; continue; }
      if (c === "\n") {
        endSeg(); i++;
        for (const d of heredocs) {
          for (;;) {
            if (i >= src.length) break;
            let e = src.indexOf("\n", i); if (e < 0) e = src.length;
            const l = src.slice(i, e).replace(/\r$/, ""); i = e + 1;
            if (l.replace(/^\t+/, "") === d.word) break;
            if (d.seg) d.seg.text += " " + l;
            if (!d.quoted && /\$\((?!\()/.test(l)) segs.push(UNREAD());      // it runs something while being read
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
          if (ps && d === "`") { if (i + 1 >= src.length) throw new Error("quote"); add(src[i + 1]); i += 2; continue; }
          if (!ps && d === "\\" && '"\\$`'.includes(src[i + 1])) { add(src[i + 1]); i += 2; continue; }
          if (d === "$" && src[i + 1] === "(" && src[i + 2] !== "(") { i += 2; nested(")"); continue; }
          if (!ps && d === "`") { i++; nested("`"); continue; }
          add(d); i++;
        }
        continue;
      }
      if (c === "$" && n === "(") {
        if (src[i + 2] === "(") { const e = src.indexOf("))", i + 3); if (e < 0) throw new Error("sum"); if (/\$\((?!\()|`/.test(src.slice(i + 3, e))) segs.push(UNREAD()); add("0"); i = e + 2; continue; }
        i += 2; nested(")"); continue;
      }
      if (!ps && c === "`") { i++; nested("`"); continue; }
      if ((c === "<" || c === ">") && n === "(") { i += 2; nested(")"); continue; }
      if ("<>()&|".includes(c) && testing()) { add(c); i++; continue; }
      if (!ps && c === "(" && n === "(" && word === null && words.every((w) => KEYWORDS.has(w) || w === "for")) {      // (( a > b )): a sum
        const e = src.indexOf("))", i + 2); if (e < 0) throw new Error("sum");
        if (/\$\((?!\()|`/.test(src.slice(i + 2, e))) segs.push(UNREAD());
        words.push("test"); i = e + 2; continue;
      }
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
      if (c === "&") { const call = ps && n !== "&" && word === null && !words.length; endSeg(); invoked = call; i += n === "&" ? 2 : 1; continue; }
      if (c === "|") { if (n === "|") { endSeg(); i += 2; } else { endSeg(true); i += n === "&" ? 2 : 1; } continue; }
      if (c === "(" || c === ")" || (ps && (c === "{" || c === "}"))) {
        const method = ps && c === "(" && word !== null && /(?:\.|::)(\w+)$/.exec(word);
        if (method) { if (!PS_VALUE_METHODS.has(method[1].toLowerCase())) segs.push(UNREAD()); i++; read(")", depth + 1, true); continue; }
        if (value) { if (c === ")" || c === "}") throw new Error("unopened"); i++; read(c === "(" ? ")" : "}", depth + 1); add("$_"); continue; }
        if (c === "(" && n === ")" && word !== null) { if (!/^[\w:-]+$/.test(word)) segs.push(UNREAD()); word = null; words = []; i += 2; continue; }      // a function's name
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
const GIT_KEYS = /^(color\.[\w.-]+|advice\.\w+|column\.\w+|i18n\.\w+|user\.(name|email)|core\.(quotepath|autocrlf|safecrlf|eol|longpaths|filemode|ignorecase|abbrev|preloadindex|untrackedcache)|commit\.gpgsign|tag\.gpgsign|init\.defaultbranch|safe\.directory|gc\.auto|log\.(date|decorate|abbrevcommit|follow)|diff\.(renames|renamelimit|algorithm|context|noprefix|mnemonicprefix|colormoved)|merge\.(conflictstyle|renames)|pull\.(rebase|ff)|push\.default|protocol\.version|grep\.\w+|status\.\w+)(=.*)?$|^core\.(pager=(cat)?|fsmonitor=(false|0)?|hookspath=\/dev\/null)$/i;
function git(args, o) {
  let i = 0;
  while (i < args.length && args[i].startsWith("-")) {
    if (args[i] === "-c") { if (!GIT_KEYS.test(args[i + 1] || "")) return null; i += 2; }      // a setting can name a program to run
    else if (/^(-C|--git-dir|--work-tree|--namespace)$/.test(args[i])) i += 2;
    else if (/^(--(git-dir|work-tree|namespace)=.*|--no-pager|-P|-p|--paginate|--bare|--no-optional-locks|--literal-pathspecs|--no-replace-objects)$/.test(args[i])) i++;
    else return null;
  }
  const sub = args[i], r = args.slice(i + 1), p = plain(r);
  if (!sub) return null;
  if (has(r, "--dry-run", "--output", "--open-files-in-pager", "--ext-diff", "--textconv", "--upload-pack", "--receive-pack", "--exec") || (sub === "rebase" && r.some((x) => /^-x/.test(x))) || (sub === "grep" && r.some((x) => /^-O/.test(x)))) return null;
  const force = r.some((x) => /^--force|^-[a-z]*f[a-z]*$|^\+/.test(x));
  switch (sub) {
    case "status": return reads("check", "which files changed");
    case "diff": return reads("look", "the lines that changed");
    case "log": case "shortlog": return reads("list", "recent changes");
    case "reflog": return !p.length || p[0] === "show" || /^(HEAD|.*@\{.*\})$/.test(p[0]) ? reads("list", "recent changes") : /^(expire|delete|drop)$/.test(p[0]) ? hard(changes("del", "old entries of the project's history")) : null;
    case "show": { const at = p.find((x) => x.includes(":")); return at ? reads("look", "an earlier copy of " + nameOfPath(at.slice(at.indexOf(":") + 1))) : reads("look", "a saved change"); }
    case "blame": return reads("check", "who changed each line of " + named(p.length ? p.slice(-1) : ["a file"]));
    case "grep": return search(r, { git: true });
    case "add": return easy("mark", "files for the next save");
    case "commit": return has(r, "--amend") ? changes("save", "over the last saved change") : easy("save", "the changes in the project's history");
    case "push": return has(r, "-n") ? null : has(r, "--mirror", "--prune") ? hard(changes("change", "the online copy to match this one, deleting the rest")) : force ? hard(changes("change", "the online copy by replacing its history")) : has(r, "--delete", "-d") || p.slice(1).some((x) => x.startsWith(":")) ? changes("del", "a branch online") : hard(changes("send", "the saved changes online"));
    case "pull": return changes("bring", "changes from online");
    case "fetch": return p.some((x) => x.includes(":") && !/^\w+:\/\/|@/.test(x)) || force ? changes("change", "branches here to match the ones online") : has(r, "--prune", "-p", "-P", "--prune-tags") ? changes("get", "what is new online, and forgot branches that are gone there") : reads("get", "what is new online");
    case "clone": return changes("copy", "a project to this computer");
    case "checkout": {
      const back = hard(changes("put", "files back as they were"));
      if (r.includes("--") || r.includes(".") || has(r, "--ours", "--theirs", "-p", "--patch", "--pathspec-from-file")) return back;
      if (r.some((x) => /^-B/.test(x))) return hard(changes("change", "where a branch points, then used it"));
      if (has(r, "-b", "--orphan")) return easy("start", "a new branch");
      if (force) return hard(changes("switch", "to another version, dropping unsaved changes"));
      if (p.length > 1 && !has(r, "-t", "--track")) return back;
      const last = p[0] || "";      // one name can be a branch or a file: app.js, fix/login.page
      return hasExt(last) && !/^v?\d/.test(baseName(last)) ? hard(changes("switch", "to another version or put a file back")) : easy("switch", "to another version");
    }
    case "switch": return force || has(r, "--discard-changes") ? hard(changes("switch", "to another branch, dropping unsaved changes")) : r.some((x) => /^-C|^--force-create/.test(x)) ? hard(changes("change", "where a branch points, then used it")) : has(r, "-c", "--create", "--orphan") ? easy("start", "a new branch") : easy("switch", "to another branch");
    case "restore": return has(r, "--staged", "-S") && !has(r, "--worktree", "-W") ? easy("undo", "marked changes") : hard(changes("put", "files back as they were"));
    case "reset": return has(r, "--hard", "--merge", "--keep") ? hard(changes("put", "the project back to an earlier state")) : changes("undo", "saved or marked changes");
    case "revert": return changes("undo", "an earlier change with a new one");
    case "branch": {
      const o = r.filter((x) => x.startsWith("-"));
      if (o.some((x) => x === "--delete" || /^-[a-zA-Z]*[dD]/.test(x))) return changes("del", "a branch");
      if (o.some((x) => x === "--move" || /^-[mM]$/.test(x))) return changes("change", "a branch's name");
      if (o.some((x) => /^--force$|^-f$/.test(x))) return hard(changes("change", "where a branch points"));
      if (o.some((x) => /^--(set-upstream-to|unset-upstream|edit-description)|^-u/.test(x))) return changes("change", "a branch's settings");
      if (!o.every((x) => /^-[arvliq]+$|^--(all|remotes|list|verbose|show-current|contains|no-contains|merged|no-merged|points-at|sort|format|column|no-column|color|no-color|abbrev|no-abbrev|ignore-case|quiet|track|no-track)(=|$)/.test(x))) return null;
      return p.length && !o.some((x) => /^-[arvl]+$|^--(all|remotes|list|contains|no-contains|merged|no-merged|points-at|sort|format)(=|$)/.test(x)) ? easy("make", "a branch") : reads("list", "branches");
    }
    case "tag": {
      const o = r.filter((x) => x.startsWith("-"));
      if (has(r, "-d", "--delete")) return changes("del", "a version tag");
      if (force) return hard(changes("change", "where a version tag points"));
      if (o.some((x) => /^-l$|^-n\d*$|^--(list|contains|no-contains|merged|no-merged|points-at|sort|format|column)(=|$)/.test(x)) || !r.length) return reads("list", "version tags");
      return p.length ? easy("make", "a version tag") : null;
    }
    case "merge": return has(r, "--abort") ? changes("stop", "a half-done merge") : changes("join", "another branch into this one");
    case "rebase": return has(r, "--abort") ? changes("stop", "a half-done rebase") : changes("move", "saved changes onto another branch");
    case "cherry-pick": return changes("copy", "a saved change onto this branch");
    case "stash": return r[0] === "list" || r[0] === "show" ? reads("list", "changes that were put aside") : r[0] === "pop" || r[0] === "apply" ? changes("bring", "back changes that were put aside") : r[0] === "drop" || r[0] === "clear" ? changes("del", "changes that were put aside") : !r.length || r[0] === "push" || r[0] === "save" || r[0].startsWith("-") ? changes("put", "unsaved changes aside") : null;
    case "rm": return changes("del", "files from the project");
    case "mv": return changes("move", "files in the project");
    case "apply": return has(r, "--check", "--stat") ? reads("check", "a set of changes") : changes("change", "files from a set of changes");
    case "init": return changes("start", "a new project history");
    case "clean": return r.some((x) => /^-[a-z]*n/.test(x)) ? reads("list", "files a clean-up would delete") : changes("del", "files that are not saved in the history");
    case "worktree": return p[0] === "list" ? reads("list", "the project's working copies") : p[0] === "add" ? changes("make", "a separate working copy") : p[0] === "remove" || p[0] === "prune" ? changes("del", "a separate working copy") : null;
    case "remote": return !p.length || p[0] === "show" || p[0] === "get-url" ? reads("check", "where the online copy is") : /^(add|remove|rm|rename|set-url)$/.test(p[0]) ? changes("change", "where the online copy is") : null;
    case "config": {
      const w = plain(r, ["-f", "--file", "--blob", "--type", "--default"]), o = r.filter((x) => x.startsWith("-"));
      const known = o.every((x) => /^(-z|-l|-f|--(null|list|get|get-all|get-regexp|get-urlmatch|global|local|system|worktree|file|blob|type|bool|int|path|default|show-origin|show-scope|includes|no-includes|name-only))(=|$)/.test(x));
      if (known && (o.some((x) => /^-l$|^--(list|get)/.test(x)) || w[0] === "get" || w[0] === "list" || (w.length === 1 && w[0].includes(".")))) return reads("check", "a git setting");
      return changes("change", "a git setting");
    }
    case "symbolic-ref": return p.length === 1 && !has(r, "-d", "--delete") ? reads("check", "which version is in use") : changes("change", "which version is in use");
    case "rev-parse": case "describe": case "name-rev": return reads("check", "which version is in use");
    case "rev-list": return reads("list", "saved changes");
    case "merge-base": return reads("check", "where two branches split");
    case "merge-tree": return reads("check", "whether two branches join cleanly");
    case "ls-files": case "ls-tree": return reads("list", "the project's files");
    case "ls-remote": return reads("check", "what is online");
    case "cat-file": case "for-each-ref": case "show-ref": case "count-objects": case "check-ignore": case "fsck": return has(r, "--lost-found") ? null : reads("check", "the project's history");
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
  const branchToo = group === "pr" && (sub === "close" || sub === "merge") && has(rest, "-d", "--delete-branch");
  const online = row[0] === 0 && !/^(checkout|clone|download)$/.test(sub), forced = sub === "checkout" && has(rest, "-f", "--force");
  const got = a(row[0], row[1], what.replace("#", num ? thing + " " + (num[1] || num[2]) : (group === "issue" ? "an " : "a ") + thing) + (branchToo ? " and deleted its branch" : ""));
  return online || forced ? hard(got) : got;
}
function ghApi(r) {
  const method = (valueOf(r, "-X", "--method") || (r.find((x) => /^-X./.test(x)) || "").slice(2)).toUpperCase();
  const fields = r.some((x) => /^(-f|-F|--field|--raw-field|--input)(=|$)|^-[fF]./.test(x));
  if (method.includes("$")) return null;
  if (r.includes("graphql")) {      // read only when the whole question is there to be read
    const q = r.map((x) => /^(?:-[fF]|--(?:raw-)?field=)?query=([\s\S]*)$/.exec(x)).find(Boolean), text = q ? q[1] : "";
    if (/\bmutation\b/.test(text)) return hard(changes("change", "something on GitHub"));
    return /^\s*(query\b|\{|fragment\b)/.test(text) && !text.includes("$_") && !has(r, "--input") ? reads("read", "data from GitHub") : null;
  }
  if (method === "DELETE") return changes("del", "something on GitHub");
  if (method ? method !== "GET" : fields) return hard(changes("send", "a change to GitHub"));
  return reads("read", "data from GitHub");
}

// ---- search, files ----
const SEARCH_TAKES = ["-A", "-B", "-C", "-m", "-g", "-t", "-T", "-d", "-M", "-j", "--glob", "--type", "--max-count", "--max-depth", "--include", "--exclude", "--exclude-dir", "--context", "--color"];
function search(args, { git: inGit = false } = {}) {
  if (has(args, "--pre", "--hostname-bin")) return null;      // rg runs that program on every file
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

// PowerShell's parameters, whatever their case, written -Name value or -Name:value, or shortened to a start only one of them has.
const PS_PATH = new Set(["-path", "-literalpath"]);
const PS_VALUE = new Set(["-tail", "-totalcount", "-head", "-first", "-last", "-encoding", "-filter", "-include", "-exclude", "-depth", "-delimiter", "-readcount", "-erroraction", "-pattern", "-value", "-itemtype", "-destination", "-name", "-id"]);
const PS_SWITCH = new Set(["-recurse", "-force", "-raw", "-file", "-directory", "-hidden", "-confirm", "-verbose", "-append", "-nonewline"]);
/** -> { plain: the words that are not parameters, params: Map name -> value or true, given: [[name, value]] in order } or null when a parameter is not known or fits several. */
function psParams(args, values, switches) {
  const plainWordsOf = [], given = [], all = [...new Set([...values, ...switches])];
  for (let i = 0; i < args.length; i++) {
    const m = /^(-[a-z]\w*)(?::([\s\S]*))?$/i.exec(args[i]);
    if (!m) { if (/^[-@]./.test(args[i])) return null; plainWordsOf.push(args[i]); continue; }      // @p: parameters kept in a variable
    const low = m[1].toLowerCase().replace(/^-ea$/, "-erroraction"), fits = all.includes(low) ? [low] : all.filter((x) => x.startsWith(low));
    if (fits.length !== 1) return null;
    if (switches.has(fits[0])) { given.push([fits[0], true]); continue; }
    const v = m[2] || args[++i];
    if (v === undefined) return null;
    given.push([fits[0], v]);
  }
  return { plain: plainWordsOf, params: new Map(given), given };
}
// The parameters of the commands that have starts of their own (Remove-Item x -re -fo).
const PS_OWN = {
  "remove-item": { values: new Set(["-filter", "-include", "-exclude", "-stream", "-credential", "-erroraction", "-warningaction"]), switches: new Set(["-recurse", "-force", "-confirm", "-verbose"]) },
  "get-childitem": { values: new Set(["-filter", "-include", "-exclude", "-depth", "-attributes", "-erroraction"]), switches: new Set(["-recurse", "-force", "-name", "-directory", "-file", "-hidden", "-readonly", "-system"]) },
  "clear-content": { values: new Set(["-filter", "-include", "-exclude", "-stream", "-credential", "-erroraction"]), switches: new Set(["-force", "-confirm", "-verbose"]) },
};
/** -> { files, params } or null when something in it is not understood. */
function powershell(args, { values = PS_VALUE, switches = PS_SWITCH } = {}) {
  const p = psParams(args, new Set([...PS_PATH, ...values]), switches);
  if (!p) return null;
  const files = [...p.given.filter(([k]) => PS_PATH.has(k)).map(([, v]) => v), ...p.plain];
  return files.some((f) => f.includes(",")) ? null : { files, params: p.params };
}
const psFiles = (rank, v, words) => (args) => { const p = powershell(args); if (!p || !p.files.length) return null; return a(rank, v, words(p)); };
const POWERSHELL = {
  "get-content"(args) {
    const p = powershell(args); if (!p || p.files.length !== 1) return null;
    const h = (...n) => n.some((x) => p.params.has(x));
    return h("-tail", "-last") ? reads("look", "the end of " + named(p.files)) : h("-totalcount", "-head", "-first") ? reads("look", "the start of " + named(p.files)) : contents(p.files);
  },
  "get-childitem"(args) {
    const p = powershell(args, PS_OWN["get-childitem"]); if (!p || p.files.length > 1) return null;      // a second plain word is a filter, not another folder
    return reads("list", "the " + (p.params.has("-directory") ? "folders" : "files") + " in " + (p.files.length ? nameOfPath(p.files[0], "a folder") : "this folder"));
  },
  "select-string"(args) {
    const p = powershell(args); if (!p) return null;
    const given = p.params.get("-pattern"), files = given === undefined ? p.files.slice(1) : p.files, words = plainWords(given === undefined ? p.files[0] : given);
    return reads("search", (files.length ? named(files, "one file") : "the files") + " for " + (words ? "“" + words + "”" : "matching lines"));
  },
  "test-path": psFiles(2, "check", (p) => "whether " + nameOfPath(p.files[0]) + " exists"),
  "clear-content"(args) { const p = powershell(args, PS_OWN["clear-content"]); return p && p.files.length ? changes("del", "what is in " + named(p.files)) : null; },
  "remove-item"(args, o) { const p = powershell(args, PS_OWN["remove-item"]); return !p ? null : p.files.length ? changes("del", gone(p.files)) : o.piped ? changes("del", "the files it was given") : null; },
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
const WEB_VALUE = new Set(["-uri", "-method", "-custommethod", "-body", "-infile", "-outfile", "-form", "-headers", "-contenttype", "-timeoutsec", "-useragent", "-credential", "-websession", "-sessionvariable", "-token", "-authentication", "-proxy", "-maximumretrycount", "-maximumredirection", "-retryintervalsec", "-transferencoding", "-certificate", "-erroraction"]);
const WEB_SWITCH = new Set(["-usebasicparsing", "-skipcertificatecheck", "-passthru", "-followrellink", "-disablekeepalive", "-usedefaultcredentials", "-verbose", "-resume"]);
function psWeb(args) {
  const w = psParams(args, WEB_VALUE, WEB_SWITCH); if (!w || w.plain.length > 1) return null;
  const p = w.params, method = String(p.get("-custommethod") || p.get("-method") || "get").toUpperCase(), site = siteName(p.get("-uri") || w.plain[0]);
  if (!/^[A-Z]+$/.test(method)) return null;
  if (method === "DELETE") return hard(changes("send", "a delete request to " + site));
  if (p.has("-body") || p.has("-infile") || p.has("-form") || !/^(GET|HEAD)$/.test(method)) return hard(changes("send", "data to " + site));
  return p.has("-outfile") ? changes("get", "a file from " + site) : reads("read", "from " + site);
}
const PS_ALIAS = { cat: "get-content", gc: "get-content", type: "get-content", ls: "get-childitem", dir: "get-childitem", gci: "get-childitem", sls: "select-string", rm: "remove-item", del: "remove-item", ri: "remove-item", rd: "remove-item", erase: "remove-item", rmdir: "remove-item", clc: "clear-content", "%": "foreach-object", "?": "where-object", cp: "copy-item", mv: "move-item", iwr: "invoke-webrequest", irm: "invoke-restmethod" };

// curl's options as curl reads them: -XPOST, -sXDELETE, -d@file, -sLo out and --request=POST. An option not listed here may take a value, so the call is not understood.
const CURL_VALUE = "XdFTHoubcmAweDrxECyYz";      // short options with a value: the rest of the word, else the next one
const CURL_SWITCH = "sSLfiIvkOGgnNqJR46#";
const CURL_SHORT = { D: "dump-header", c: "cookie-jar", w: "write-out", X: "request", d: "data", F: "form", T: "upload-file", o: "output", O: "remote-name", G: "get", I: "head" };
const CURL_DATA = new Set(["data", "data-raw", "data-binary", "data-urlencode", "data-ascii", "json", "form", "form-string", "upload-file"]);
const CURL_LONG_VALUE = new Set([...CURL_DATA, "request", "output", "url", "header", "user", "max-time", "connect-timeout", "user-agent", "cookie", "cookie-jar", "dump-header", "write-out", "referer", "retry", "retry-delay", "proxy", "cacert", "cert", "key"]);
const CURL_LONG_SWITCH = new Set(["silent", "show-error", "location", "fail", "fail-with-body", "include", "head", "verbose", "insecure", "compressed", "get", "remote-name", "no-buffer", "globoff", "http1.1", "http2"]);
/** -> { url, method, sends, saves } or null. */
function curlCall(args) {
  const urls = []; let method = "", data = false, upload = false, get = false, head = false, saves = false, keeps = false, odd = false;
  const set = (name, value) => {
    if (name === "request") method = value.toUpperCase();
    else if (name === "upload-file") upload = true;
    else if (CURL_DATA.has(name)) data = true;
    else if (name === "output") saves = saves || !/^(\/dev\/null|nul|-)$/i.test(value);
    else if (name === "remote-name") saves = true;
    else if (name === "dump-header" || name === "cookie-jar") keeps = keeps || !/^(\/dev\/(null|stdout|stderr)|nul|-)$/i.test(value);
    else if (name === "write-out") odd = odd || /^@|%output/.test(value);      // its text can name a file to write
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
  if (urls.length !== 1 || odd) return null;
  return { keeps, url: urls[0], method: method || (head ? "HEAD" : ""), sends: upload || (data && !get), saves };
}

const tests = () => runs("the project's tests");
const npmLike = (args) => {
  const w = plain(args, ["--prefix", "-w", "--workspace", "-C", "--dir"]), sub = w[0];
  if (sub === "test" || sub === "t") return tests();
  if (sub === "run" || sub === "run-script") return w[1] ? (/^test(:|$)/.test(w[1]) ? tests() : plainWords(w[1].replace(/[:.]/g, " ")) ? runs("the project's “" + w[1] + "” script") : runs("one of the project's scripts")) : reads("list", "the project's scripts");
  if (sub === "ci" || sub === "install" || sub === "i" || sub === "add") return changes("install", w[1] && SAFE.test(w[1]) ? "the package " + w[1] : "the packages the project needs");
  if (sub === "uninstall" || sub === "remove" || sub === "rm") return changes("del", "a package");
  if (sub === "ls" || sub === "list" || sub === "view" || sub === "outdated" || sub === "why") return reads("check", "the installed packages");
  if (sub === "audit") return w[1] === "fix" ? changes("change", "packages with known problems") : has(args, "--fix") ? null : reads("check", "the packages for known problems");
  if (sub === "publish") return hard(changes("publish", "a package"));
  if (sub === "exec" || sub === "x" || sub === "dlx") return tool(args.slice(args.indexOf(sub) + 1).filter((x) => x !== "--"));
  return null;
};
// a tool started through npx or npm exec
function tool(args) {
  let i = 0; while (i < args.length && args[i].startsWith("-")) i += args[i] === "-p" || args[i] === "--package" ? 2 : 1;
  const name = args[i], r = args.slice(i + 1);
  if (name === "vitest" || name === "jest" || name === "mocha") return tests();
  if (name === "playwright" && r[0] === "test") return runs("the browser tests");
  if (name === "tsc") {
    const low = r.map((x) => x.toLowerCase()), at = low.lastIndexOf("--noemit");
    if (low.some((x) => /^--?(init|generatetrace|generatecpuprofile|tsbuildinfofile|build|b|incremental|composite|watch|w)$/.test(x))) return null;
    return at >= 0 && low[at + 1] !== "false" ? reads("check", "the code's types") : runs("the TypeScript check, which can write files");
  }
  if (name === "eslint") return has(r, "-o", "--output-file") ? null : has(r, "--fix") ? changes("change", "files to fix style problems") : reads("check", "the code's style");
  if (name === "prettier") return (has(r, "--write") || r.some((x) => /^-[a-z]*w/.test(x))) ? changes("change", "the layout of files") : reads("check", "the code's layout");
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
  let lead = 0; while (lead < args.length && /^[-+]./.test(args[lead])) lead += args[lead] === "-o" ? 2 : 1;      // what comes after the script's name is the script's own
  const at = args.slice(0, lead).findIndex((x) => /^-[a-z]*c$/.test(x));
  if (at >= 0) { const inner = args[at + 1]; if (inner === undefined || o.depth > 2) return null; const got = read(inner, false, o.depth + 1); return got.length ? got : null; }
  if (args.slice(0, lead).includes("-n")) { const f = plain(args)[0]; return f ? reads("check", nameOfPath(f) + " for mistakes in how it is written") : null; }
  const f = plain(args, ["-o"])[0];
  if (f && f !== "-") return runs("the script " + nameOfPath(f, "from a file"));
  return o.fed && !o.piped ? runs("a short shell script") : null;
}

const sshHost = (args) => {
  let i = 0; while (i < args.length && args[i].startsWith("-")) i += /^-[bcDEeFIiJLlmOopQRSWw]$/.test(args[i]) ? 2 : 1;
  return { at: i, host: args[i] ? args[i].replace(/^.*@/, "") : "" };
};
const onFileArgs = (rank, v, key, words, takes = []) => (args) => { const f = plain(args, takes); return f.length ? onFiles(rank, v, key, f, words) : null; };
const simple = (rank, v, obj) => () => a(rank, v, obj);

/** Does this sed script only print, delete or replace text on its way through? False for w (writes a file), e (runs a command) and anything not known. */
function sedReads(s) {
  let i = 0; const till = (d) => { for (; i < s.length; i++) { if (s[i] === "\\") i++; else if (s[i] === d) { i++; return true; } } return false; };
  const addr = () => {
    const m = /^(?:\d+(?:~\d+)?|\$\{\w+\}|\$_|\$|[+~]\d+)/.exec(s.slice(i)); if (m) { i += m[0].length; return true; }
    if (s[i] === "/" || (s[i] === "\\" && i + 1 < s.length)) { const d = s[i] === "/" ? "/" : s[++i]; i++; if (!till(d)) return false; while (/[IM]/.test(s[i] || "")) i++; }
    return true;
  };
  while (i < s.length) {
    if (/[\s;{}]/.test(s[i])) { i++; continue; }
    if (!addr()) return false;
    if (s[i] === ",") { i++; if (!addr()) return false; }
    while (/[\s!]/.test(s[i] || "")) i++;
    const c = s[i++];
    if (c === undefined) return false;
    if (c === "{") continue;
    if ("pPdDnNgGhHxlqQ=F".includes(c)) { while (/\d/.test(s[i] || "")) i++; if (i < s.length && !/[\s;}]/.test(s[i])) return false; continue; }
    if (c === "s" || c === "y") { const d = s[i++]; if (!d || !till(d) || !till(d)) return false; while (/[gpiIM\d]/.test(s[i] || "")) i++; if (i < s.length && !/[\s;}]/.test(s[i])) return false; continue; }
    if (":btTaicrR#".includes(c)) { while (i < s.length && s[i] !== "\n" && !(";".includes(s[i]) && "btT".includes(c))) i++; continue; }      // a label, text to print, a file to read, a note
    return false;
  }
  return true;
}
/** sed's arguments: { files, inPlace, reads } */
function sedCall(args) {
  const scripts = [], rest = []; let inPlace = false, reads = true;
  for (let i = 0; i < args.length; i++) {
    const x = args[i];
    if (/^--in-place(=|$)/.test(x) || /^-[nErsuz]*i/.test(x)) { inPlace = true; if (args[i + 1] === "") i++; }
    else if (/^-[nErsuz]*e$/.test(x) || x === "--expression") scripts.push(args[++i] || "");
    else if (x.startsWith("--expression=")) scripts.push(x.slice(13));
    else if (/^-[nErsuz]*f$|^--file/.test(x)) { reads = false; if (!x.includes("=")) i++; scripts.push(""); }      // the script is in a file
    else if (/^-[nErsuz]+$|^--(quiet|silent|regexp-extended|separate|unbuffered|null-data|posix)$/.test(x)) continue;
    else if (x.startsWith("-") && x !== "-") reads = false;
    else rest.push(x);
  }
  if (!scripts.length && rest.length) scripts.push(rest.shift());
  return { files: rest, inPlace, reads: reads && scripts.every(sedReads) };
}
/** awk's: { files, reads }: a program that writes, runs or pipes, or is in a file, does not only read */
function awkCall(args) {
  const w = plain(args, ["-F", "-v"]), odd = args.some((x, i) => x.startsWith("-") && !/^-[Fv]/.test(x) && !/^-[Fv]$/.test(args[i - 1] || ""));
  return { files: w.slice(1), reads: !odd && !/system\s*\(|>|\||getline|@/.test(w[0] || "") };
}
const lessReads = (args) => !args.some((x) => /^\+.*!|^-[a-zA-Z]*[oO]|^--(log-file|LOG-FILE)/.test(x));

const FILE_KIND = onFileArgs(2, "check", "file", (f) => "what kind of file " + named(f) + (f.length > 1 ? " are" : " is"));

// program -> (its arguments, { piped, fed }) -> an action, a list of them, or null (not understood: counted)
const COMMANDS = {
  git, gh,
  grep: (args) => search(args), egrep: (args) => search(args), fgrep: (args) => search(args), rg: (args) => search(args),
  cat: (args) => { const f = plain(args); return f.length ? contents(f) : null; },
  nl: (args) => { const f = plain(args, ["-b", "-w"]); return f.length ? contents(f) : null; },
  less: (args) => { const f = plain(args); return !lessReads(args) ? null : f.length ? contents(f) : null; },
  head: (args) => { const f = plain(args, ["-n", "-c"]); return f.length ? onFiles(2, "look", "head", f, (x) => "the start of " + (x.length > 1 ? x.length + " files" : named(x))) : null; },
  tail: (args) => { const f = plain(args, ["-n", "-c"]).filter((x) => !/^\+\d+$/.test(x)); return f.length ? onFiles(2, "look", "tail", f, (x) => "the end of " + (x.length > 1 ? x.length + " files" : named(x))) : null; },
  sed(args) {
    const s = sedCall(args); if (!s.files.length) return null;
    return s.inPlace ? onFiles(0, "change", "sed-i", s.files, (x) => "text inside " + named(x)) : s.reads ? partOf(s.files) : null;
  },
  awk(args) { const w = awkCall(args); return w.reads && w.files.length ? onFiles(2, "read", "awk", w.files, (x) => named(x)) : null; },
  jq: (args) => { const w = plain(args, ["--arg", "--argjson"]); return w.length > 1 ? onFiles(2, "read", "jq", w.slice(1), (x) => named(x)) : null; },
  wc: onFileArgs(2, "count", "wc", (f) => "the size of " + named(f)),
  ls: (args) => { const f = plain(args, ["-I", "--ignore", "--time-style"]); return onFiles(2, "list", "ls", f, (x) => (x.length > 1 ? "the files in " + x.length + " places" : "the files in " + (x.length ? nameOfPath(x[0], "a folder") : "this folder"))); },
  tree: (args) => args.some((x) => /^-[a-zA-Z]*o/.test(x)) ? null : reads("list", "the files in " + nameOfPath(plain(args, ["-L", "-I"])[0] || ".", "a folder")),
  find(args) {
    const starts = args.flatMap((x, i) => (/^-(exec|execdir|ok|okdir)$/.test(x) ? [i] : [])), did = starts.map((at) => {
      const inner = args[at + 1] || "";
      return /^(rm|rmdir)$/.test(baseName(inner)) ? changes("del", "the files it found") : { unknown: SAFE.test(baseName(inner)) ? baseName(inner) : "" };
    });
    if (args.includes("-delete")) did.push(changes("del", "files that match a search"));
    if (args.some((x) => /^-(fprint0?|fprintf|fls)$/.test(x))) did.push(changes("wrote", "a list of files"));
    if (did.length) return starts.length ? [reads("search", "for files"), ...did] : did;
    const root = args[0] && !args[0].startsWith("-") ? nameOfPath(args[0], "a folder") : "this folder";
    return reads("search", root + " for files");
  },
  stat: onFileArgs(2, "check", "stat", (f) => "details of " + named(f), ["-c", "--format"]),
  file: (args) => args.some((x) => /^-[a-zA-Z]*C|^--compile/.test(x)) ? null : FILE_KIND(args),
  du: () => reads("check", "how much space files use"),
  df: () => reads("check", "free disk space"),
  free: () => reads("check", "free memory"),
  ps: () => reads("check", "which programs are running"),
  pgrep: () => reads("check", "which programs are running"),
  uptime: () => reads("check", "how long this computer has been on"),
  nproc: () => reads("check", "how many processors there are"),
  ss: (args) => (args.some((x) => /^-[a-zA-Z]*K|^--kill/.test(x)) ? changes("stop", "network connections") : reads("check", "which network ports are in use")),
  netstat: () => reads("check", "which network ports are in use"),
  date: (args) => (has(args, "-s", "--set") || plain(args, ["-d", "-r", "-f", "--date", "--reference", "--file"]).some((x) => !x.startsWith("+")) ? changes("set", "the clock") : reads("check", "the time")),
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
  rm: onFileArgs(0, "del", "rm", (f) => gone(f)),
  rmdir: onFileArgs(0, "del", "rm", (f) => gone(f)),
  mkdir: (args) => { const f = plain(args, ["-m"]); return f.length ? { ...onFiles(0, "make", "mkdir", f, (x) => (x.length > 1 ? x.length + " folders" : "the folder " + nameOfPath(x[0], "it needs"))), easy: true } : null; },
  touch: onFileArgs(0, "change", "touch", (f) => "the date of " + named(f) + ", or made it", ["-d", "-t"]),
  chmod: (args) => { const f = args.filter((x) => !x.startsWith("-")).slice(1); return f.length ? changes("change", "who may use " + named(f)) : null; },
  chown: (args) => { const f = plain(args).slice(1); return f.length ? changes("change", "who owns " + named(f)) : null; },
  ln: (args) => (plain(args).length ? changes("make", "a link to a file") : null),
  tee: (args) => { const f = plain(args).filter((x) => x !== "/dev/null"); return f.length ? changes(has(args, "-a") ? "change" : "wrote", named(f)) : null; },
  tar(args) {
    if (args.some((x) => /^--(to-command|checkpoint-action|use-compress-program|delete|append|update|concatenate)/.test(x))) return null;
    const mode = /^--/.test(args[0] || "") ? "" : args[0] || "", out = has(args, "--remove-files");
    if (/x/.test(mode) || has(args, "--extract", "--get")) return changes("make", "files by unpacking an archive");
    if (/c/.test(mode) || has(args, "--create")) return out ? hard(changes("make", "an archive of files and deleted the originals")) : changes("make", "an archive of files");
    return /t/.test(mode) || has(args, "--list") ? reads("list", "what is in an archive") : null;
  },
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
  journalctl: (args) => (args.some((x) => /^--vacuum/.test(x)) ? changes("del", "old entries of the system's log") : args.some((x) => /^--(rotate|flush|sync|relinquish|smart|setup|update)/.test(x)) ? null : reads("read", "the system's log")),
  "systemd-run": () => runs("a command as a background job"),
  tmux(args) {
    if (args.includes(";")) return null;      // several commands in one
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
  tsc: (args) => tool(["tsc", ...args]),
  eslint: (args) => tool(["eslint", ...args]),
  prettier: (args) => tool(["prettier", ...args]),
  cargo: (args) => (args[0] === "test" ? tests() : args[0] === "check" || args[0] === "clippy" ? has(args, "--fix") ? changes("change", "files to fix problems in the code") : reads("check", "that the code is sound") : args[0] === "build" ? runs("a build of the program") : null),
  make: (args) => (plain(args)[0] === "test" ? tests() : runs("a build step")),
  pip: (args) => (args[0] === "install" ? changes("install", "Python packages") : args[0] === "list" || args[0] === "show" ? reads("check", "the Python packages") : null),
  bash: shellScript, sh: shellScript, zsh: shellScript,
  ssh(args, o) {
    const { at, host } = sshHost(args); if (!host) return null;
    const where = /^[\w.-]{1,40}$/.test(host) ? "another computer (" + host + ")" : "another computer";
    return args.length > at + 1 ? hard(runs("a command on " + where)) : o.fed || o.piped ? hard(runs("commands on " + where)) : a(1, "open", "a connection to " + where);
  },
  scp: (args) => { const w = plain(args, ["-i", "-P", "-o", "-F", "-J"]), to = w.length > 1 && w[w.length - 1].includes(":"), x = changes("copy", "files " + (to ? "to" : "from") + " another computer"); return w.length > 1 ? (to ? hard(x) : x) : null; },
  rsync(args) {
    if (args.some((x) => /^-[a-zA-Z]*n[a-zA-Z]*$/.test(x)) || has(args, "--dry-run", "--list-only")) return reads("check", "which files a copy would change");
    const gone = args.some((x) => /^--del/.test(x)) ? ", deleting what the source does not have" : has(args, "--remove-source-files") ? ", deleting the originals" : "";
    const w = plain(args, ["-e", "--rsh"]), x = changes("copy", "files with rsync" + gone);
    return gone || /^[^/\\]{2,}:/.test(w[w.length - 1] || "") ? hard(x) : x;
  },
  curl(args) {
    const c = curlCall(args); if (!c) return null;
    const site = siteName(c.url);
    if (c.method && !/^[A-Z]+$/.test(c.method)) return null;
    if (c.method === "DELETE") return hard(changes("send", "a delete request to " + site));
    if (c.sends) return hard(changes("send", "data to " + site));
    if (c.method && !/^(GET|HEAD|OPTIONS)$/.test(c.method)) return hard(changes("send", "a " + c.method.replace(/[^A-Z]/g, "") + " request to " + site));
    return c.saves ? changes("get", "a file from " + site) : c.keeps ? changes("read", "from " + site + ", and saved part of the answer to a file") : reads("read", "from " + site);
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
  shopt: a(2, "set", "up the shell"), umask: a(2, "set", "up the shell"), ulimit: a(2, "set", "up the shell"), local: a(2, "set", "up values for later commands"), declare: a(2, "set", "up values for later commands"), read: a(2, "read", "some input"),
  true: null, false: null, ":": null, test: null, "[": null, "[[": null, "]]": null, exit: null, return: null, break: null, continue: null, shift: null,
};
// In a pipe these only shape the output of what came before.
const FILTERS = new Set(["head", "tail", "cut", "sort", "uniq", "wc", "tr", "column", "jq", "grep", "egrep", "fgrep", "rg", "sed", "awk", "cat", "less", "more", "nl", "tac", "rev", "fold", "paste", "base64",
  "select-object", "where-object", "sort-object", "measure-object", "out-string", "out-null", "format-table", "format-list", "convertfrom-json", "convertto-json", "foreach-object", "select-string"]);
// ... unless they write a file or run something themselves
function filterReads(name, args) {
  if (name === "sed") { const s = sedCall(args); return s.reads && !s.inPlace; }
  if (name === "awk") return awkCall(args).reads;
  if (name === "sort") return !args.some((x) => /^-[bdfghinrsuVzcCmM]*o|^--(output|compress-program)/.test(x));
  if (name === "uniq") return plain(args, ["-f", "-s", "-w"]).length < 2;
  if (name === "rg") return !has(args, "--pre", "--hostname-bin");
  if (name === "less") return lessReads(args);
  if (name === "foreach-object") return args.every((x) => /^-(process|begin|end|parallel)$/i.test(x));      // its { } are read as parts of their own; a bare name can be a method
  return true;
}
const READERS = new Set(["cat", "head", "tail", "wc"]);
const WRAPPERS = { nohup: 0, time: 0, command: 0, stdbuf: 0, setsid: 0, sudo: 0, nice: 0, ionice: 0, doas: 0, exec: 0, timeout: 1, env: 0, xargs: 0 };
const WRAPPER_VALUES = { sudo: ["-u", "-g", "-h", "-p", "-C", "--user", "--group", "--host", "--prompt"], doas: ["-u", "-C"], exec: ["-a"], nice: ["-n", "--adjustment"], ionice: ["-c", "-n", "-p"], timeout: ["-s", "-k", "--signal", "--kill-after"], env: ["-u", "--unset", "-C"], xargs: ["-I", "-n", "-P", "-L", "-d", "-E", "-s", "-a", "--max-args", "--max-procs", "--max-lines", "--delimiter", "--arg-file"], stdbuf: ["-i", "-o", "-e"] };
const KEYWORDS = new Set(["do", "then", "else", "elif", "if", "while", "until", "!", "{", "}", "done", "fi", "esac"]);
// What --help belongs to is not known behind these: they hand their arguments on to something else.
const RUNNERS = new Set(["ssh", "bash", "sh", "zsh", "node", "python", "python3", "py", "npx", "npm", "pnpm", "yarn", "docker", "podman", "kubectl", "xargs", "find", "cargo", "make", "git"]);
const PROGRAM = /^[A-Za-z][\w.+-]{0,24}$/;

// Settings that name a program another one runs (GIT_PAGER=x git log), unless the value is known to be harmless.
const PROGRAM_VAR = /^(?:\$env:)?(GIT_(?!TERMINAL_PROMPT|OPTIONAL_LOCKS|DIR|WORK_TREE|INDEX_FILE|AUTHOR|COMMITTER)\w*|\w*PAGER|LESSOPEN|LESSCLOSE|\w*EDITOR|VISUAL|LD_\w+|DYLD_\w+|BASH_ENV|PROMPT_COMMAND|RIPGREP_CONFIG_PATH|CURL_HOME)(?:=(?!(?:cat|true|:|0|1)?$)|$)/;
function one(seg, ps, depth) {
  const list = known(seg, ps, depth), lead = [];
  for (const [n, x] of seg.words.entries()) {
    if (/^\w+\+?=/.test(x)) lead.push(x);
    else if (n === 0 && /^\$env:/i.test(x)) { if (seg.words[1] !== "=" || !/^(cat|0|1)?$/.test(seg.words[2] || "")) lead.push(x.split("=")[0]); break; }
    else if (!KEYWORDS.has(x) && !/^(env|export|declare|local)$/.test(x) && !x.startsWith("-")) break;
  }
  const named_ = lead.map((x) => PROGRAM_VAR.exec(x)).find(Boolean);
  return named_ && list.every((x) => x.unknown === undefined && x.rank === 2) ? [{ unknown: "" }] : list;
}
function known(seg, ps, depth) {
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
  if (w[0] === "function" && w.includes("{")) w = w.slice(w.indexOf("{") + 1);
  if (w[0] === "for" || w[0] === "select" || w[0] === "function") return written([]);
  for (;;) {
    if (w.length && /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/.test(w[0])) w.shift();
    else if (ps && w.length && /^(\[[\w.\[\]]+\])?\$[\w:.]+$/.test(w[0]) && w[1] === "=") { w = w.slice(2); assigned = true; }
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
  if (ps && !seg.invoked && !args.length && /^(\.\w+|\[[\w.\[\]]+\](::\w+|\$[\w:.]+)?)$/.test(head)) return written([]);      // a property, a type: a value
  if (head.includes("$")) return ps && !args.length && !seg.invoked ? written([]) : ps && /^\$[\w:.]+$/.test(head) && /^-(eq|ne|like|match|gt|lt|ge|le|notlike|notmatch)$/i.test(args[0] || "") ? written([]) : written([{ unknown: "" }]);
  if (name === "eval") return args.length === 1 && args[0] === "env" ? [] : written([{ unknown: "eval" }]);
  if (name === "trap") return args.length < 2 || args[0] === "-" || args[0] === "" ? [] : written([{ unknown: "trap" }]);      // it runs that later
  if (name === "source" || name === ".") return /^(activate(\.\w+)?|nvm\.sh|env\.sh|[\w-]*\.env(\.\w+)?|\.?(bash|z)?_?(rc|profile))$/i.test(baseName(args[0])) ? written([{ ...a(2, "load", "settings for the shell"), setup: true }]) : written([args[0] ? runs("the script " + nameOfPath(args[0], "from a file")) : { unknown: "" }]);
  if (Object.hasOwn(SETUP, name)) return written(SETUP[name] ? [{ ...SETUP[name], setup: true }] : []);
  if (args.length === 1 && (args[0] === "--version" || args[0] === "-version") && PROGRAM.test(name)) return written([reads("check", "which version of " + name + " is installed")]);
  if (args.includes("--help") && PROGRAM.test(name) && (args.length === 1 || !RUNNERS.has(name))) return written([reads("read", "the help for " + name)]);
  const filter = ps && Object.hasOwn(PS_ALIAS, name) && FILTERS.has(PS_ALIAS[name]) ? PS_ALIAS[name] : name;
  if (seg.piped && !fromInput && FILTERS.has(filter) && filterReads(filter, args)) return written([]);
  if (name === "cat" && !plain(args).length) return written([]);      // it only passes on what it is given
  let rule = Object.hasOwn(ALIAS, name) ? ALIAS[name] : name, got = null;
  if (ps && Object.hasOwn(PS_ALIAS, rule)) rule = PS_ALIAS[rule];
  else if ((rule === "cat" || rule === "ls" || rule === "dir") && args.some((x) => /^-(path|literalpath|tail|totalcount|filter|recurse)$/i.test(x))) rule = PS_ALIAS[rule];
  if (name === "dir" && args.some((x) => /^\/[a-z?](:\S*)?$/i.test(x))) return written([{ unknown: "dir" }]);      // cmd's switches, not folders
  const o = { piped: seg.piped, fed: seg.fed, depth };
  if (has(args, "--dry-run") && rule !== "rsync") got = null;
  else if (Object.hasOwn(POWERSHELL, rule)) got = POWERSHELL[rule](args, o);
  else if (Object.hasOwn(COMMANDS, rule)) {
    got = COMMANDS[rule](args, o);
    if (!got && rule === "sed" && fromInput && sedCall(args).inPlace) got = changes("change", "text inside the files it was given");
    if (!got && fromInput && (rule === "rm" || rule === "rmdir")) got = changes("del", "the files it was given");
  }
  else if (/\.(sh|ps1|py|js|mjs|cjs)$/i.test(head) || /^(\.{1,2}|~)?[\\/]/.test(head)) got = SAFE.test(name) ? runs("the program " + baseName(head)) : null;
  if (!got) return written([{ unknown: PROGRAM.test(name) ? name : "" }]);
  return written([].concat(got));
}

function read(cmd, ps, depth) {
  const list = [];
  for (const seg of parts(cmd, ps)) {
    const text = [seg.words.join(" "), seg.text || "", seg.before ? seg.before.words.join(" ") + (seg.before.text || "") : ""].join(" ");
    for (const x of one(seg, ps, depth)) list.push(x.unknown !== undefined && RISKY.test(text) ? hard(x) : x);
  }
  return list;
}

/** The actions of a command; ps: it ran in PowerShell, null: it is not known which shell it was. Never empty for a command with text: what cannot be read is one unknown action. */
export function commandActions(cmd, ps = false) {
  if (ps === null) {      // the shells differ in what escapes a quote: only when both read it the same is it known
    const sh = commandActions(cmd, false);
    if (!/[`\\]|[$@<]['"#(]/.test(String(cmd || ""))) return sh;
    return JSON.stringify(sh) === JSON.stringify(commandActions(cmd, true)) ? sh : [{ unknown: "" }];
  }
  const text = String(cmd || "").trim();
  if (!text) return [];
  let list;
  try { list = text.length > 20000 ? [{ unknown: "" }] : read(text, ps, 0); } catch { list = [{ unknown: "" }]; }
  const work = list.filter((x) => !x.setup);
  if (work.length) return work;
  const real = list.filter((x) => x.v !== V.printed && x.v !== V.switch);
  return [real[0] || list.find((x) => x.v === V.printed) || list[0] || { unknown: "" }];
}
