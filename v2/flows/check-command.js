"use strict";
// A Check is a command the person typed. It must not itself start an AI tool, which would use a login on this computer. This reads the command line only:
// what a script inside it does cannot be policed (docs/COMPLIANCE.md says so). The Check also gets empty config folders for those tools (runner.js).
const AI = /^(claude|codex|copilot)$/i;
const PACKAGE = /^@(anthropic-ai\/claude-code|openai\/codex|github\/copilot)(@.*)?$/i;
// words that only run what follows them
const WRAPPER = /^(npx|bunx|pnpx|env|exec|command|builtin|call|start|time|nice|nohup|sudo|xargs|timeout|stdbuf|setsid|cmd|sh|bash|zsh|pwsh|powershell|npm|pnpm|yarn|bun|dlx|x|then|else|do|if|while|not)$/i;
const base = (w) => w.replace(/\\/g, "/").split("/").pop().replace(/\.(exe|cmd|bat|ps1|com)$/i, "");

/** The AI tool a command starts directly, or "". */
function aiToolIn(command) {
  for (const part of String(command || "").split(/&&|\|\||[;|&\n\r()`{}]|\$\(/)) {
    const words = (part.match(/"[^"]*"|'[^']*'|[^\s"']+/g) || []).map((w) => w.replace(/^["']|["']$/g, ""));
    let wrapped = false;
    for (const word of words) {
      if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(word)) continue;                          // NAME=value before a command
      if (wrapped && /^([-/]|\d+[smhd]?$)/.test(word)) continue;                      // a wrapper's own options
      if (PACKAGE.test(word)) return word;
      const name = base(word);
      if (AI.test(name)) return name.toLowerCase();
      if (name.toLowerCase() === "gh" && words[words.indexOf(word) + 1] === "copilot") return "gh copilot";
      if (/\s/.test(word) && wrapped) { const inner = aiToolIn(word); if (inner) return inner; break; }
      if (!WRAPPER.test(name)) break;
      wrapped = true;
    }
  }
  return "";
}
const refusal = (tool) => "A check cannot run " + tool + ": it would use a login on this computer. Use an AI step for that.";

module.exports = { aiToolIn, refusal };
