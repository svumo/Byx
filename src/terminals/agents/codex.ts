// OpenAI Codex CLI (account kind "codex"). On Windows it is an npm .cmd shim (or a native codex.exe), which node-pty starts fine.
// Codex has no hooks either: it writes its own rollout file, which poll() translates the same way (codex-events.js). Codex picks the session id itself, so the file of a NEW
// terminal is looked for (once a second) until its first message creates it (codex-session.js); a resumed terminal knows its file from the start.
import cp from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import codexEvents from "../../../server/codex-events.js";
import CS from "../../../server/codex-session.js";
import jsonlTail from "../../../server/jsonl-tail.js";
import * as PLAT from "../../platform/index.ts";
import type { Env } from "../../platform/types.ts";
import { CLAUDE_ONLY_MODEL, emptyStats } from "./types.ts";
import type { Agent, Stats } from "./types.ts";

const { createTranslator } = codexEvents, { createTail } = jsonlTail;

export function findCodex(env: Env = process.env): string | null {
  if (env.BYX_CODEX_BIN && fs.existsSync(env.BYX_CODEX_BIN)) return env.BYX_CODEX_BIN;
  return PLAT.findBinary("codex", { env, shims: true });
}
// Byx never reads an OpenAI key or a Codex login and never passes one on. Every OPENAI_* and CODEX_* variable of the host is dropped (an OPENAI_API_KEY would outrank the ChatGPT
// sign-in the codex program already has, and a CODEX_HOME would put the terminal on another account's folder); CODEX_HOME is then set to the account's own folder, which Byx never opens.
export function codexEnv(base: Env | null | undefined): Record<string, string> {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(base || {})) { if (/^(?:OPENAI_|CODEX_)/i.test(k)) continue; if (v != null) e[k] = String(v); }
  return e;
}
// The sign-in screen codex draws when it has no login ("Welcome to Codex ... Choose how you want to use Codex. Sign in with ChatGPT ..."), captured from codex-cli 0.171.
export const CODEX_NOT_LOGGED = /Choose how you want to use Codex|Sign in with Device Code|Welcome to Codex, OpenAI/i;
// Codex is ready for a first message when its footer offers "for shortcuts" (or shows "N% context left") and no task is running ("esc to interrupt" is on screen while one does).
// (codex draws its input box under a "loading" splash before it knows whether anyone is signed in, so the splash is not "ready" either)
export const codexReady = (rows: string[]): boolean => { const s = rows.join("\n"); return /for shortcuts|\d+% context left/i.test(s) && !/esc to interrupt/i.test(s) && !CODEX_NOT_LOGGED.test(s) && !/^\s*loading\s*$/im.test(s); };
// `codex --no-daemon` keeps the terminal's agent inside its own process (and on its own CODEX_HOME). Older codex versions do not have the flag, so ask once per program; unknown = yes.
const NO_DAEMON = new Map<string, boolean>();
export function codexNoDaemon(bin: string): boolean {
  if (NO_DAEMON.has(bin)) return NO_DAEMON.get(bin)!;
  let ok = true;
  try {
    if (/\.(?:cmd|bat)$/i.test(bin)) throw new Error("an npm shim needs a shell to run; never start one just to ask");      // (no shell anywhere in Byx), so for a shim the answer is "assume yes"
    const r = cp.spawnSync(bin, ["--help"], { encoding: "utf8", timeout: 10000, windowsHide: true });
    if (!r.error && r.status === 0 && typeof r.stdout === "string" && r.stdout.length > 200) ok = r.stdout.includes("--no-daemon");
  } catch { /* unknown: assume it is there */ }
  NO_DAEMON.set(bin, ok); return ok;
}
// Tokens a Codex session used from `fromByte` on: token_count events carry running totals, so it is the last total in range minus the total just before it.
export function codexStats(file: string, fromByte = 0): Stats {
  const out = emptyStats();
  let raw: Buffer; try { raw = fs.readFileSync(file); } catch { return out; }
  const head = fromByte > 0 ? raw.subarray(0, fromByte).toString("utf8") : "", body = (fromByte > 0 ? raw.subarray(fromByte) : raw).toString("utf8");
  const totalOf = (text: string): Record<string, number> | null => { let last = null; for (const line of text.split("\n")) { if (line.indexOf("token_count") < 0) continue; try { const j = JSON.parse(line), u = j && j.payload && j.payload.info && j.payload.info.total_token_usage; if (u) last = u; } catch { /* partial line */ } } return last; };
  const before = totalOf(head) || {}, after = totalOf(body);
  for (const line of body.split("\n")) {
    if (line.indexOf("task_complete") < 0) continue;
    try { const j = JSON.parse(line); if (j && j.payload && j.payload.type === "task_complete" && typeof j.payload.last_agent_message === "string" && j.payload.last_agent_message.trim()) out.text = j.payload.last_agent_message; } catch { /* partial line */ }
  }
  if (after) {
    const d = (k: string) => Math.max(0, (+after[k]! || 0) - (+before[k]! || 0)), cached = d("cached_input_tokens");
    out.cacheRead = cached; out.input = Math.max(0, d("input_tokens") - cached); out.output = d("output_tokens");
  }
  out.tokens = out.input + out.output + out.cacheWrite; return out;
}

export interface CodexDeps { modes: () => string[]; bin: () => string; fail: (msg: string, extra?: { code?: string; noRetry?: boolean }) => Error }

export function createCodex(d: CodexDeps): Agent {
  return {
    kind: "codex",
    label: "codex",
    find: findCodex,
    notFound: "codex executable not found (npm i -g @openai/codex, or set BYX_CODEX_BIN)",
    adoptsSid: true,
    interruptKey: "\x1b",
    notLoggedMsg: () => "Codex is not signed in on this machine. Run `codex login` in a terminal (or sign in on this terminal's Terminal tab), then try again",
    // A Codex conversation that already has its rollout file (resume) is resumed by it; one that never had a first message starts a new conversation, whose real id is read from its file later.
    begin(t, l) {
      if (!l.dir) throw d.fail("unknown account: " + t.account, { noRetry: true });
      l.resumeFile = l.resume ? CS.findBySid(l.dir, t.sid) : null;
      if (!l.resumeFile) t.sid = crypto.randomUUID();
    },
    // Codex launch flags. Modes (a build choice, Codex has no mode flag of its own): plan -> read-only sandbox, asking before anything else; bypass -> no sandbox and no questions (only with
    // BYX_ALLOW_BYPASS=1); anything else -> workspace-write sandbox, asking when Codex wants more. The model is a flag (a change restarts the terminal); no model = whatever the person's own
    // Codex config says. `resume` is a subcommand with the session id Codex gave the conversation; a terminal with no rollout file yet starts a new one.
    args(t, l) {
      const resume = !!l.resumeFile, a = resume ? ["resume"] : [];
      a.push("-c", "check_for_update_on_startup=false");      // the update prompt would sit on the screen before the first message
      if (codexNoDaemon(d.bin())) a.push("--no-daemon");
      if (t.model && t.model !== "auto" && !CLAUDE_ONLY_MODEL.test(t.model)) { a.push("--model", t.model); l.model = t.model; }
      const mode = d.modes().includes(t.permissionMode) ? t.permissionMode : "default";
      if (mode === "plan") a.push("--sandbox", "read-only", "--ask-for-approval", "on-request");
      else if (mode === "bypassPermissions") a.push("--dangerously-bypass-approvals-and-sandbox");
      else {
        // No --add-dir: codex stops with "Ignoring --add-dir ... the effective permissions do not allow additional writable roots" when it has put a folder it does not trust yet
        // in a read-only sandbox (seen on codex 0.171). A pasted picture only has to be read, and the workspace-write sandbox can read the whole disk.
        a.push("--sandbox", "workspace-write", "--ask-for-approval", "on-request");
      }
      if (resume) a.push(t.sid);
      return a;
    },
    // `codex login` waits for the browser on this machine's port 1455; from another machine only the device code works (`--device-auth`)
    loginArgs: (l) => (l.remote ? ["login", "--device-auth"] : ["login"]),
    env: (base) => codexEnv(base),
    reattach(t, l) { if (!l.dir) return; l.resumeFile = CS.findBySid(l.dir, t.sid); if (t.model && t.model !== "auto") l.model = t.pinned || t.model; this.finish(t, {}, l); },
    finish(t, env, l) {
      const dir = l.dir!, file = l.resumeFile || null;
      try { fs.mkdirSync(dir, { recursive: true }); } catch { /* codex says so itself */ }      // codex stops with "CODEX_HOME points to ..., but that path does not exist" for a login folder it has not made yet; an empty folder is all this makes
      env.CODEX_HOME = dir;      // the folder the codex program keeps its own login and session files in; only the first line of a rollout file is read here, and the rollout file is tailed
      t.transcript = file; t.cdx = { tr: createTranslator({ model: l.model }), dir, found: !!file, nextLook: 0, loginChk: -1, tail: file ? createTail(file, { lastBytes: 0 }) : null };
    },
    poll(t, core, o) {
      const c = t.cdx; if (!c) return;
      if (!c.found && Date.now() >= c.nextLook) {
        c.nextLook = Date.now() + 1000;
        const claimed = new Set<string>(); for (const x of core.T.values()) if (x !== t && x.transcript) claimed.add(x.transcript);
        const hit = CS.discover(c.dir, { since: t.launchedAt, cwd: t.cwd, claimed } as Parameters<typeof CS.discover>[1]);
        if (hit) { c.found = true; t.transcript = hit.file; t.sid = hit.sid; c.tail = createTail(hit.file); core.persist(); }
      }
      if (c.tail) for (const l of c.tail.read(o).lines) for (const ev of c.tr.push(l)) { try { fs.appendFileSync(t.eventsFile, JSON.stringify(ev) + "\n"); } catch {} core.onEvent(t, ev); }
      // ready: the footer is up and the screen has been still for a moment (the sign-in screen can follow the splash)
      if (!t.sessionStarted && t.screen && Date.now() - (t.lastOutAt || 0) >= 1500 && codexReady(t.screen.lines())) { t.sessionStarted = true; t.idleSince = Date.now(); if (t.status === "starting") { t.status = "idle"; core.notify(t, { type: "state", info: core.info(t) }); } }
      if (t.screen && t.lastOutAt !== c.loginChk) { c.loginChk = t.lastOutAt; const now = CODEX_NOT_LOGGED.test(t.screen.lines().join("\n")); if (now !== t.needsLogin) { t.needsLogin = now; if (now && !c.found) { t.sessionStarted = false; if (t.status === "idle") t.status = "starting"; } core.notify(t, { type: "state", info: core.info(t) }); } }
    },
    stats: (t, _since, from) => codexStats(t.transcript || "", from),
  };
}
