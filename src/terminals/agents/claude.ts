// Claude Code (the official, unmodified `claude` binary, interactive TUI). Output and done detection come from Claude Code's own hooks, not the screen: every terminal is
// started with a --settings overlay that registers them, terminal-hook.js appends each event as a JSON line to <dataDir>/<id>.events.jsonl, and poll() feeds that file to the
// status machine. The screen is read for three things only: the "Not logged in" line and the first-run sign-in screen (watch), and the one-time folder-trust dialog (trust, only with BYX_AUTO_TRUST=1; the chat card's buttons answer it too, only on a click: bridge/ops.ts).
import fs from "node:fs";
import path from "node:path";
import ACC from "../../../server/accounts.js";
import SP from "../../../v2/startup-prompt.js";
import * as PLAT from "../../platform/index.ts";
import type { Env } from "../../platform/types.ts";
import { lastRun } from "../bridge/model.ts";
import { fwd, sleep, stripAnsi } from "../text.ts";
import * as reader from "../transcript/claude.ts";
import { selectTrustRow, trustScreen, trustSel } from "../trust-keys.ts";
import type { Core, Term } from "../types.ts";
import { emptyStats } from "./types.ts";
import type { Agent, Cli, Launch, Stats } from "./types.ts";

export const HOOK_EVENTS = ["SessionStart", "UserPromptSubmit", "Stop", "StopFailure", "Notification", "SessionEnd"];

export function findClaude(env: Env = process.env): string | null {
  if (env.BYX_CLAUDE_BIN && fs.existsSync(env.BYX_CLAUDE_BIN)) return env.BYX_CLAUDE_BIN;
  const home = PLAT.homeDir(env);
  return PLAT.findBinary("claude", { env, extraDirs: [path.join(home, ".local", "bin"), path.join(home, ".claude", "local")] });
}

// Tokens used by Claude between `sinceMs` and now, from the session transcript (one usage block per assistant message id).
export function transcriptStats(file: string, sinceMs = 0, fromByte = 0): Stats {
  const out = emptyStats();
  let raw: string; try { const b = fs.readFileSync(file); raw = (fromByte > 0 ? b.subarray(fromByte) : b).toString("utf8"); } catch { return out; }
  const byId = new Map<string, Record<string, number>>(); let lastText = "";
  for (const line of raw.split("\n")) {
    if (!line || line.charCodeAt(0) !== 123) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    const m = j && j.message; if (!m || m.role !== "assistant") continue;
    const ts = Date.parse(j.timestamp || "") || 0; if (sinceMs && ts && ts < sinceMs) continue;
    if (m.usage) byId.set(m.id || j.uuid || String(byId.size), m.usage);
    const txt = Array.isArray(m.content) ? m.content.filter((b: { type?: string }) => b && b.type === "text").map((b: { text: string }) => b.text).join("\n") : "";
    if (txt.trim()) lastText = txt;
  }
  for (const u of byId.values()) { out.input += u.input_tokens || 0; out.output += u.output_tokens || 0; out.cacheWrite += u.cache_creation_input_tokens || 0; out.cacheRead += u.cache_read_input_tokens || 0; }
  out.tokens = out.input + out.output + out.cacheWrite;      // fresh work; cache reads are tracked but not budgeted
  out.text = lastText; return out;
}

// The model names a Claude terminal takes: Claude Code's own aliases and claude-* ids, each with or without "[1m]".
export const CLAUDE_MODEL = /^(?:(?:sonnet|opus|haiku|fable|opusplan|default)(?:\[1m\])?|claude-[\w.\-]{1,50}(?:\[1m\])?)$/;
const ALIAS = /^(?:sonnet|opus|haiku|fable|opusplan|default)$/;

/** What is known about Claude Code with nothing started (agents/types.ts Cli). */
export const CLAUDE: Cli = {
  kind: "claude",
  label: "claude",
  name: "Claude",
  product: "Claude",
  find: findClaude,
  notFound: "claude executable not found (npm i -g @anthropic-ai/claude-code, or set BYX_CLAUDE_BIN)",
  adoptsSid: true,
  interruptKey: "\x1b",
  readsBox: true,
  lockSid: (t) => t.sid,
  modes: null,      // every mode is a --permission-mode of its own
  modelIsFlag: false,      // typed into the running TUI as /model
  ignoresModel: () => false,
  modelId: (name) => name.replace(/\[1m\]$/, ""),
  // an alias is always taken; a claude-* id only when the account's list has it, unless that list can lack models
  refusesModel: (name, listed, open) => (!CLAUDE_MODEL.test(name) || (!open && !listed && !ALIAS.test(name.replace(/\[1m\]$/, ""))) ? name.slice(0, 40) + " is not a model a Claude terminal accepts" : ""),
  reader: (o) => reader.createNormalizer(o),
};

/** What the live browser adds to one Claude terminal (terminals.js owns that grant: SG-7). allowed: the tools pre-approved with it; args and env: its MCP server. */
/** keyFile: hand the address and key over in an owner-only file (only with the tmux backend, where a chat can outlive Byx; elsewhere, Windows included, the environment). */
export type BrowserGrant = (t: Term, ext: boolean, opts?: { keyFile?: boolean }) => { allowed: string[]; args: string[]; env: Record<string, string> | null; ask?: string[] };

export interface ClaudeDeps {
  nodeBin: string;
  hookScript: string;
  permScript: string;
  /** false: never hold a permission prompt for the chat (screen reading only) */
  permHook: boolean;
  permDir: (t: Term) => string;
  modes: () => string[];
  /** asked at each launch: Byx Desktop's switch can change while Byx runs */
  allowBypass: () => boolean;
  /** a provider added in Settings (account kind "api"): its extra environment */
  accountEnv: (name: string) => { env?: Record<string, string>; error?: string };
  browser: BrowserGrant | null;
  /** the home folder: Claude Code's default config folder is in it */
  home?: () => string;
  log: (s: string) => void;
  fail: (msg: string, extra?: { code?: string; noRetry?: boolean }) => Error;
}

/** Whether Claude Code is asking for a sign-in: the "Not logged in · Run /login" line at the end of its output, or the sign-in screen of its first-run setup
 *  on the screen as it is drawn now (the rendered rows when there are any, so the screen being gone after the sign-in clears it at once). The sign-in screen
 *  is only looked for before the session has started (started false): after that, "Select login method" or "Paste code here" on the screen is Claude's own
 *  output (a reply, a diff, v2/startup-prompt.js itself), and reading it would mark a working chat signed out and fail its next message with not_logged_in. */
export function claudeNeedsSignIn(tail: string, rows?: readonly string[] | null, started = false): boolean {
  if (/Notloggedin[·.\-•]*Run\/login/i.test(String(tail).replace(/\s+/g, ""))) return true;
  return !started && SP.isLoginScreen(rows ? [...rows] : tail);
}

export function createClaude(d: ClaudeDeps): Agent {
  const { log } = d;
  function settingsJson(t: Term, ask: string[] = []): string {
    const cmd = '"' + fwd(d.nodeBin) + '" "' + fwd(d.hookScript) + '" "' + fwd(t.eventsFile) + '"';       // forward slashes: hooks run under bash on Windows
    const hooks: Record<string, unknown> = {}; for (const e of HOOK_EVENTS) hooks[e] = [{ hooks: [{ type: "command", command: cmd, timeout: 10 }] }];
    if (d.permHook) hooks.PermissionRequest = [{ hooks: [{ type: "command", command: '"' + fwd(d.nodeBin) + '" "' + fwd(d.permScript) + '" "' + fwd(d.permDir(t)) + '"', timeout: 330 }] }];      // holds up to ~5 min for an answer from the chat, then lets Claude Code ask
    return JSON.stringify(ask.length ? { hooks, permissions: { ask } } : { hooks });
  }
  // A provider added in Settings (account kind "api"): a config folder that already counts as set up, so Claude Code starts with no sign-in or welcome screens.
  function prepareDir(account: string, dir: string | null): void {
    const r = ACC.get(account);
    if (!r || r.kind !== "api" || !dir) return;
    try {
      fs.mkdirSync(dir, { recursive: true });
      const f = path.join(dir, ".claude.json"); if (!fs.existsSync(f)) fs.writeFileSync(f, JSON.stringify({ hasCompletedOnboarding: true, numStartups: 1 }));
      // with bypass allowed (BYX_ALLOW_BYPASS=1 or Byx Desktop's switch) terminals start with --allow-dangerously-skip-permissions, which asks once to confirm unless the folder has already accepted it
      const s = path.join(dir, "settings.json"); if (d.allowBypass() && !fs.existsSync(s)) fs.writeFileSync(s, JSON.stringify({ skipDangerousModePermissionPrompt: true }, null, 2));
    } catch (e) { log("terminals: could not prepare " + dir + ": " + (e as Error).message); }
  }

  return {
    ...CLAUDE,
    notLoggedMsg: (t) => "account " + (t.account || "default") + " is not logged in on this machine. Open this terminal's Terminal tab, finish the sign-in there (type /login if it is not already asking you to sign in), then carry on",
    args(t, l) {
      // SG-7: of the live browser's tools only the READ-ONLY ones are pre-approved (terminals.js, browserGrant); the rest stay a permission prompt in the terminal.
      // The grant comes first: a tool that must ask every time brings its ask rule into the settings.
      const g = d.browser ? d.browser(t, false) : { allowed: [...(t.allowedTools || [])], args: [], env: null };
      const args = [l.resume ? "--resume" : "--session-id", t.sid, "--settings", settingsJson(t, g.ask)];
      if (t.model) args.push("--model", t.model);
      // always explicit: a profile's own defaultMode would otherwise make "ask me each time" a lie. A terminal saved in bypass mode starts in "default" while bypass is off.
      args.push("--permission-mode", d.modes().includes(t.permissionMode) ? t.permissionMode : "default");
      if (d.allowBypass()) args.push("--allow-dangerously-skip-permissions");      // BYX_ALLOW_BYPASS=1 or the Desktop switch: makes bypass mode reachable with Shift+Tab (same as launching `claude` yourself with the flag); it does not start in it
      if (g.allowed.length) args.push("--allowedTools", g.allowed.join(","));
      if (t.disallowedTools && t.disallowedTools.length) args.push("--disallowedTools", t.disallowedTools.join(","));      // deny rules beat allow rules
      for (const dir of t.addDirs || []) args.push("--add-dir", dir);      // extra folders Claude may read
      args.push(...g.args); l.browserEnv = g.env;      // the live browser: the byx-browser MCP server (alongside the person's own) and the environment it reads
      return args;
    },
    // `claude auth login`: the URL to open (it also tries to open the browser here) and a box to paste the code into, so it works from another machine too
    loginArgs: () => ["auth", "login"],
    env: (base) => base,
    // A chat tmux kept alive across a restart of Byx: nothing is started, but its live-browser grant is made again, so its key file holds this Byx's port and key (B13).
    reattach(t, l) { if (d.browser) { try { d.browser(t, false); } catch (e) { d.log("terminals: the live browser could not be renewed for " + t.id + ": " + (e as Error).message); } } this.finish(t, {}, l); },
    finish(t, env, l) {
      if (l.dir) env.CLAUDE_CONFIG_DIR = l.dir;
      if (t.account) { const ae = d.accountEnv(t.account); if (ae.error) throw d.fail(ae.error, { noRetry: true }); Object.assign(env, ae.env); prepareDir(t.account, l.dir); }
    },
    // The session starting ends the first-run sign-in screen's say: a "signed out" read off that screen is read again at once. The watch below holds back while output
    // streams, and a waiting message would meanwhile see a started session still marked signed out and fail with not_logged_in.
    poll(t, core, o) {
      for (const l of t.events.read(o).lines) {
        let ev; try { ev = JSON.parse(l); } catch { continue; }
        const started = t.sessionStarted; core.onEvent(t, ev);
        if (!started && t.sessionStarted && t.needsLogin) { t.needsChk = 0; t.needsChkAt = 0; this.watch!(t, core); }
      }
    },
    // A terminal whose Claude says "Not logged in · Run /login", or shows its first-run sign-in screen ("Select login method", "Paste code here"), gets a Log in button.
    // While output streams (a busy turn) it looks at most once a second; once the output stops, at once.
    watch(t, core) {
      if (t.needsChk === t.lastOutAt) return;
      const now0 = Date.now(); if (now0 - (t.needsChkAt || 0) < 1000 && now0 - t.lastOutAt < 300) return;
      t.needsChk = t.lastOutAt; t.needsChkAt = now0;
      let rows: readonly string[] | null = null; try { rows = t.screen ? t.screen.lines() : null; } catch { rows = null; }
      const now = claudeNeedsSignIn(stripAnsi(t.buf.slice(-3000)), rows, !!t.sessionStarted);
      core.signedOut(t, now);
    },
    signInScreen: true,      // "Select login method", the link and "Paste code here" (v2/startup-prompt.js reads it)
    // Where Claude Code keeps a conversation: <config dir>/projects/<the folder, every character but a letter or a digit as "-">/<sid>.jsonl, when that file is there.
    // Otherwise a row's session file is only known from its hook events, so a row imported from another machine (no events) or carried over from another OS (events that
    // name a path that does not exist here) would show no history until it is resumed. Claude Code shortens a folder name over 200 characters with a hash: not guessed.
    sessionFile(t, dir) {
      if (!/^[0-9a-f-]{36}$/i.test(String(t.sid || "")) || !t.cwd) return null;
      const slug = String(t.cwd).replace(/[^A-Za-z0-9]/g, "-"); if (slug.length > 200) return null;
      const f = path.join(dir || path.join(d.home ? d.home() : PLAT.homeDir(process.env), ".claude"), "projects", slug, t.sid + ".jsonl");
      try { return fs.statSync(f).isFile() ? f : null; } catch { return null; }
    },
    // A Claude chat saved by an earlier Byx has no record of the model it ran: read from the end of its session file (256 KB, then 4 MB) before its first resume.
    recallModel(t, dir) {
      if (t.modelAt || t.pinned || t.running || t.waitLabel || !t.model) return;
      let fd = -1;
      try {
        const file = t.transcript || this.sessionFile!(t, dir); if (!file) return;
        fd = fs.openSync(file, "r"); const size = fs.fstatSync(fd).size;
        for (const max of [256 << 10, 4 << 20]) {
          const b = Buffer.alloc(Math.min(size, max)), n = fs.readSync(fd, b, 0, b.length, size - b.length);
          if (lastRun(t, b.toString("utf8", 0, n)) || size <= max) return;
        }
      } catch { /* not readable: the saved choice, as it is */ }
      finally { if (fd >= 0) try { fs.closeSync(fd); } catch { /* closed */ } }
    },
    // The one-time folder-trust dialog (only before the session starts; the folder is one Byx itself listed, never a client path).
    // Spaces are cursor moves in the TUI, so the screen is compared with all whitespace removed. Newer versions highlight "No, exit"
    // first, so Enter alone would decline: move to "Yes" first and only press Enter once "Yes" is the highlighted line.
    async trust(t) {
      if (t.sessionStarted || t.trustTaps >= 5 || !t.p || Date.now() - t.lastOutAt <= 1000) return false;
      const scr = trustScreen(t);
      // Claude Code also asks about each --add-dir folder ("Adding a new directory: <path> … Yes, add it"). Only folders Byx itself passed
      // (t.addDirs) are accepted; any other folder named there is left for a person.
      const addDir = /addinganewdirectory/i.test(scr);
      if (addDir) { const squash = (p: string) => String(p).replace(/\s+/g, "").toLowerCase(), low = scr.toLowerCase(); if (!(t.addDirs || []).some((x) => low.includes(squash(x)))) return false; }
      else if (!/trustthefiles|doyoutrust|trustthisfolder/i.test(scr)) return false;
      t.trustTaps++;
      if (trustSel(t) === "no") log("terminal " + t.id + ": folder-trust dialog has 'No' highlighted, moving to 'Yes' (" + t.cwd + ")");
      // one Down at most per tick (tries 1); still on "No" afterwards: never Enter, look again on the next tick. An unreadable highlight is "Yes" here (older versions draw no cursor mark and start on it).
      const p = t.p, r = await selectTrustRow(t, "yes", (k) => p.write(k), sleep, { tries: 1, unknownIsYes: true });
      t.lastOutAt = Date.now();
      if (r.ok) log("terminal " + t.id + ": accepted the " + (addDir ? "add-directory dialog for its own folder" : "folder-trust dialog for " + t.cwd));
      return true;
    },
    stats: (t, since, from) => transcriptStats(t.transcript || "", since, from),
  };
}
