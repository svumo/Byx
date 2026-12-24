"use strict";
// A Check is a command the person typed. It must not itself start an AI tool, which would use a login on this computer. This reads the command line only:
// what a script inside it does cannot be policed (docs/COMPLIANCE.md says so). The Check also gets empty config folders for those tools (runner.js).
const AI = /^(claude|codex|copilot)$/i;
const PACKAGE = /^@(anthropic-ai\/claude-code|openai\/codex|github\/copilot)(@.*)?$/i;
// words that only run what follows them
const WRAPPER = /^(npx|bunx|pnpx|env|exec|command|builtin|call|start|time|nice|nohup|sudo|xargs|timeout|stdbuf|setsid|cmd|sh|bash|zsh|pwsh|powershell|npm|pnpm|yarn|bun|dlx|x|then|else|do|if|while|not|!)$/i;
// options of theirs that take the next word as their value
const VALUED = {
  npm: ["--prefix", "-w", "--workspace", "-C"], pnpm: ["--filter", "-F", "-C", "--dir"], yarn: ["--cwd"], env: ["-u", "--unset", "-C", "--chdir"],
  timeout: ["-s", "--signal", "-k", "--kill-after"], sudo: ["-u", "-g", "-C", "-h", "-p"], nice: ["-n"], xargs: ["-I", "-n", "-P", "-L", "-d", "-E", "-a"],
  powershell: ["-ExecutionPolicy"], pwsh: ["-ExecutionPolicy"], bun: ["--filter", "--cwd"],
};
const base = (w) => w.replace(/\\/g, "/").split("/").pop().replace(/\.(exe|cmd|bat|ps1|com)$/i, "");

const DEPTH = 5;      // each level of nesting doubles the work, and nobody types more than a few

/** The command line as commands of words. Only what is outside quotes splits; $( ) and backticks run inside double quotes too. */
function commandsIn(text, depth = 0) {
  const out = [], nested = [];
  let words = [], word = null, quote = "";
  const add = (c) => { word = (word || "") + c; };
  const endWord = () => { if (word !== null) words.push(word); word = null; };
  const endCommand = () => { endWord(); if (words.length) out.push(words); words = []; };
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quote === "'") { if (c === "'") quote = ""; else add(c); continue; }
    if (quote === '"') {
      if (c === '"') { quote = ""; continue; }
      if (c === "\\" && (text[i + 1] === '"' || text[i + 1] === "\\")) { add(text[++i]); continue; }
      const open = c === "`" ? "`" : c === "$" && text[i + 1] === "(" ? ")" : "";
      if (open) {
        const from = i + (open === ")" ? 2 : 1), to = text.indexOf(open, from);
        nested.push(text.slice(from, to < 0 ? text.length : to));
      }
      add(c); continue;
    }
    if (c === '"' || c === "'") { quote = c; add(""); continue; }
    if (c === "&" && (/[<>]$/.test(word || "") || text[i + 1] === ">")) { add(c); continue; }      // 2>&1 and &>file are redirects
    if (/[;|&\n\r()`{}]/.test(c)) { endCommand(); continue; }
    if (/\s/.test(c)) { endWord(); continue; }
    add(c);
  }
  endCommand();
  return depth < DEPTH ? [...out, ...nested.flatMap((inner) => commandsIn(inner, depth + 1))] : out;
}

/** The AI tool a command starts directly, or "". The usual ways only: the empty config folders (runner.js) are the real guard. */
function aiToolIn(command, depth = 0) {
  for (const words of commandsIn(String(command || ""), depth)) {
    let wrapper = "";
    for (let i = 0; i < words.length; i++) {
      const word = words[i];
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;                          // NAME=value before a command
      const redirect = /^(\d*|&)[<>]+&?(.*)$/.exec(word);
      if (redirect) { if (!redirect[2]) i++; continue; }
      if (wrapper) {                                                               // a wrapper's own options
        if ((VALUED[wrapper] || []).includes(word)) { i++; continue; }
        if (wrapper === "command" && /^-[vV]$/.test(word)) break;                  // only asks where it is
        if (wrapper === "start" && word === "") continue;                          // the window's title
        if (/^(-|\d+[smhd]?$)/.test(word) || /^\/[a-z?]$/i.test(word)) continue;
        if ((wrapper === "start" || wrapper === "cmd") && word.startsWith("/")) continue;      // /wait, /v:on
      }
      if (PACKAGE.test(word)) return word;
      const name = base(word);
      if (AI.test(name)) return name.toLowerCase();
      if (name.toLowerCase() === "gh" && words[i + 1] === "copilot") return "gh copilot";
      if (/\s/.test(word) && wrapper) { const inner = depth < DEPTH ? aiToolIn(word, depth + 1) : ""; if (inner) return inner; break; }
      if (!WRAPPER.test(name)) break;
      wrapper = name.toLowerCase();
    }
  }
  return "";
}
const refusal = (tool) => "A check cannot run " + tool + ": it would use a login on this computer. Use an AI step for that.";

module.exports = { aiToolIn, refusal };
