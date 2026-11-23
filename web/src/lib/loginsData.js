// Settings > Accounts: the words and the small pure helpers behind the screen (tested in node, test/v2-logins-web.test.js). The server checks everything again (v2/account-store.js).
import { termModel } from "./newChatModels.js";

/** The three tools an account can be a login of, in the order the add form offers them. */
export const TOOLS = [
  { kind: "claude", name: "Claude", full: "Claude Code", install: "Install Claude Code (https://claude.com/claude-code), then restart the server." },
  { kind: "copilot", name: "GitHub Copilot", full: "GitHub Copilot CLI", install: "Install it with: npm i -g @github/copilot, then restart the server." },
  { kind: "codex", name: "OpenAI Codex", full: "OpenAI Codex CLI", install: "Install it with: npm i -g @openai/codex, then restart the server." },
];
export const toolOf = (kind) => TOOLS.find((t) => t.kind === kind) || TOOLS[0];
export const toolName = (kind) => toolOf(kind).name;

/** Where an account came from, in words. */
export const SOURCE = { builtin: "Built in", env: "Set in BYX_ACCOUNTS", file: "Added here" };

/** What to do once the account exists: signing in is done in the tool itself, in the Terminal tab of a chat on that account. */
export function signInSteps(kind) {
  if (kind === "copilot") return ["The Terminal tab opens. Confirm the folder question if Copilot asks it.", "Type /login and follow the steps Copilot shows (a code to enter on github.com).", "When Copilot shows its prompt you are done: pick this account in New chat."];
  if (kind === "codex") return ["The Terminal tab opens on Codex's own sign-in screen.", "Pick \"Sign in with ChatGPT\" (or \"Sign in with Device Code\" if you are on your phone) and follow the steps.", "When Codex shows its prompt you are done: pick this account in New chat."];
  return ["The Terminal tab opens on Claude Code's first-run screens.", "Pick a text style, then sign in with the Claude account you want here (if it does not ask, type /login). The sign-in link opens on this PC; use the link it prints if you are on your phone.", "When Claude shows its prompt you are done: pick this account in New chat."];
}

/** "" when the add form can be sent, else a sentence. `rows` are the accounts already listed. */
export function addIssue({ kind, label } = {}, rows = []) {
  if (!TOOLS.some((t) => t.kind === kind)) return "Pick the tool first.";
  const l = String(label || "").replace(/\s+/g, " ").trim();
  if (!l) return "Give the account a name, for example Work.";
  if (l.length > 40) return "Keep the name to 40 characters.";
  if (rows.some((r) => r.kind === kind && String(r.label).toLowerCase() === l.toLowerCase())) return "You already have a " + toolName(kind) + " account called " + l + ". Pick another name so you can tell them apart.";
  return "";
}

/** The body of the add call. The folder is left out unless one was typed (Byx then makes its own). */
export function addBody({ kind, label, dir }) { const b = { op: "add", kind, label: String(label || "").trim() }; if (String(dir || "").trim()) b.dir = String(dir).trim(); return b; }

/** The ws message that opens a chat on an account just to sign in: the home folder, no first message. */
export function signInMessage({ id, kind, label, rid }) {
  return { type: "v2_term_create", account: id, model: termModel(kind, ""), permissionMode: "default", name: ("Sign in: " + String(label || id)).slice(0, 40), project: "~", rid };
}
/** Where that chat opens: its Terminal tab. */
export const signInHash = (terminalId) => "#/sessions/" + encodeURIComponent(terminalId) + "?tab=term";
