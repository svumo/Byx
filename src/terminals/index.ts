// Real terminals: the core behind terminals.js. Each terminal is an official, unmodified agent CLI (Claude Code, GitHub Copilot CLI or OpenAI Codex CLI) running
// interactively in a pseudo-terminal that Byx owns, under the user's own login, so you (from the phone) get exactly what typing in a terminal does. Nothing here runs an agent headless.
//
// Output / done detection does NOT scrape the screen: Claude Code's hooks (and the other CLIs' own session logs, translated into the same events) drive the status machine.
// The raw PTY stream is only for the human watching in the browser (xterm.js) and for a ring buffer so a reload can catch up.
//   session-store.ts  the records and terminals.json          pty-runner.ts  the process          status.ts  idle / busy / starting / needs-you
//   agents/*.ts       one adapter per CLI                      outside.ts     sessions outside Byx  input.ts   typing into the TUI
//
// Two behaviours that act on the person's behalf are OFF unless the host turns them on (env vars, read from the `env` option or process.env):
//   BYX_AUTO_TRUST=1   press Enter on Claude Code's one-time "Do you trust this folder?" dialog for the folder Byx itself listed. Off: the dialog is left for the person to answer in the Terminal tab.
//   BYX_ALLOW_BYPASS=1 start every terminal with --allow-dangerously-skip-permissions and offer the bypassPermissions mode in the mode picker. Off: the flag is not passed and the picker has no bypass.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import ACC from "../../server/accounts.js";
import OPS from "../../v2/term-ops.js";
import jsonlTail from "../../server/jsonl-tail.js";
import PERM from "../../server/terminal-perm.js";
import * as PLAT from "../platform/index.ts";
import type { Env, ProcRow } from "../platform/types.ts";
import { createClaude } from "./agents/claude.ts";
import type { BrowserGrant } from "./agents/claude.ts";
import { createCodex } from "./agents/codex.ts";
import { createCopilot } from "./agents/copilot.ts";
import type { Agent, Launch } from "./agents/types.ts";
import { cleanEnv } from "./env.ts";
import { createInput } from "./input.ts";
import { createOutsideGlue } from "./outside.ts";
import type { OutsideSource } from "./outside.ts";
import { createPtyRunner } from "./pty-runner.ts";
import { createSessionStore } from "./session-store.ts";
import { createStatus } from "./status.ts";
import { counts, fullMessage, idleSince, idleToClose, memState, memoryVerdict, MEM_SAMPLE_MS, noteBgWork, noteTranscript, pickRecycle, pressureMessage, readLimits, readMemLimits, sizeText } from "./capacity.ts";
import type { MemSample } from "./capacity.ts";
import { ptyMembers } from "../platform/posix-kill.ts";
import { createTmux, instanceLock, serverProfile, tmuxWanted } from "./tmux.ts";
import { isDesktop } from "../profile.ts";
import { createScheduler, slotOf } from "./scheduler.ts";
import type { Pane, Tmux } from "./tmux.ts";
import { fail } from "./text.ts";
import LISTS from "../../v2/model-lists.js";
import { applyModel, lastRun, pickModel, resumeChoice, settleNote } from "./bridge/model.ts";
import type { ModelEvent } from "./bridge/model.ts";
import { CLAUDE_ONLY_MODEL } from "./agents/types.ts";
import { imagesDirOf, removeChatImages } from "./imagesDir.ts";
import type { Core, Lazy, Msg, PtyLib, Screen, Term } from "./types.ts";

const { createTail } = jsonlTail;

const MODEL_NAME = /^(?!-)[\w.:\-\[\]\/@]{1,100}$/;

export const MODES = ["default", "acceptEdits", "plan", "auto", "dontAsk", "bypassPermissions"];       // bypassPermissions: interactive terminals only

export interface TerminalsOpts {
  dataDir: string;
  /** where chat images are saved (the bridge's <data>/term-images, src/terminals/imagesDir.ts); none: <dataDir>/term-images (a test's own folder) */
  imagesDir?: string;
  stateFile?: string;
  log?: (s: string) => void;
  env?: Env;
  nodeBin?: string;
  hookScript: string;
  permScript: string;
  /** false: never hold a permission prompt for the chat (screen reading only) */
  permHook?: boolean;
  /** BYX_MAX_TERMINALS (capacity.ts); maxLive is its old name */
  maxTerminals?: number; idleCloseMin?: number;
  /** the audit log (V2): a line for each terminal Byx closes by itself */
  audit?: (e: { kind: string; what: string; who?: string; res?: string }) => void;
  pollMs?: number; quietMs?: number; idleGoMs?: number; submitMs?: number; maxLive?: number; pasteWaitMs?: number; pasteQuietMs?: number; takeOverPollMs?: number;
  /** after Enter on a prompt: how long to look for it to leave Claude Code's input box before Enter is pressed once more (input.ts confirmEnter) */
  enterCheckMs?: number;
  /** outside-sessions.js: claude processes somebody else started on these accounts */
  outside?: OutsideSource | null;
  autoTrust?: boolean; allowBypass?: boolean;
  /** Byx Desktop's "Allow Bypass perms" switch (server/bypass-switch.js), read at each use; allowBypass and BYX_ALLOW_BYPASS=1 come first */
  allowBypassFn?: () => boolean;
  accountDir?: (name: string) => string | null;
  accountKnown?: (name: string) => boolean;
  accountEnv?: (name: string) => { env?: Record<string, string>; error?: string };
  /** after a sign-in terminal ends: does the account's folder now hold a login that no other account has (accounts.js identity)? Then the same chat goes on as a normal chat */
  loginReady?: (name: string) => boolean;
  /** an account has just signed in ("signin"), or started a chat ("start"): its model list is read again when it is still the built-in or a bundled one (tests replace it) */
  refreshModels?: (account: string, why?: "signin" | "start") => void;
  pty?: PtyLib | null;
  claudeBin?: string | null; copilotBin?: string | null; codexBin?: string | null;
  killPtyGroup?: ((pid: number) => Promise<unknown>) | null;
  killPtyGroupSync?: ((pid: number) => unknown) | null;
  killOutside?: (pid: number) => Promise<unknown>;
  screen?: ((cols: number, rows: number) => Screen) | null;
  /** Settings > Accounts > "Share my setup": the MCP servers every account gets, as launch flags (v2/shared-setup.js) */
  sharedArgs?: (x: { kind: string; account: string; id: string; cwd: string }) => unknown;
  /** the tmux backend: true / false over BYX_TMUX and the profile (tmux.ts tmuxWanted). Never with a test's own pty. */
  tmux?: boolean;
  /** the live browser's grant for one terminal (terminals.js) */
  browserGrant?: BrowserGrant | null;
  /**
   * Library > Credentials (credentials.js through v2/index.js credentialEnv): at a chat's start and resume only, the values of the credentials that apply to it with
   * "Load into the chat's environment" on, read now with the manager's CLI. They go into that one process's environment (pty-runner.ts secretEnv) and nowhere else: not the
   * launch file, not terminals.json, not a log. notes: one line for each that could not be read (the chat starts anyway). hint: what a new chat brings with it (create()).
   */
  credentials?: ((t: Term, x: { resume: boolean; hint: { project?: string | null; attach?: unknown[] } | null }) => { env?: Record<string, string>; notes?: string[] } | null) | null;
  /** the live browser forgets a chat's key file (v2/livebrowser.js forget): called when the chat exits or is removed */
  browserForget?: ((id: string) => void) | null;
  /** the memory watchdog (capacity.ts memoryVerdict): the process table and the kernel's pressure level (default the platform's; a test with its own pty gets
   *  neither unless it passes them, since its fake pids must never be matched with real processes), the machine's memory and how often to sample */
  processTable?: (() => ProcRow[]) | null;
  memoryPressure?: (() => number | null) | null;
  totalmem?: number;
  memSampleMs?: number;
}

// What a terminal view sends by itself (focus in and out, device and cursor reports, colour answers, mouse moves: button numbers 32 to 63): not the person answering anything. A click or the wheel is the person's.
const AUTO_REPLY = /^(?:\x1b\[[IO]|\x1b\[[?>]?[\d;]*[Rcn]|\x1b\[<(?:3[2-9]|[45]\d|6[0-3]);\d+;\d+[Mm]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\))+$/;

/** The log line when tmux was asked for (BYX_TMUX=1 or the server profile) and is not used: terminals run directly, and what to install. */
export function fallbackText(why: string, bin: string | null, platform: string): string {
  const install = bin ? "" : platform === "darwin" ? " (brew install tmux, or MacPorts: sudo port install tmux)" : platform === "linux" ? " (sudo apt install tmux)" : "";
  return "terminals: tmux backend off: " + why + install + "; terminals run directly with node-pty and stop when Byx stops or restarts";
}

export function createTerminals(o: TerminalsOpts) {
  const log: (s: string) => void = o.log || (() => {});
  const dataDir = o.dataDir, stateFile = o.stateFile || path.join(dataDir, "terminals.json");
  const nodeBin = o.nodeBin || process.execPath, hookScript = o.hookScript, permScript = o.permScript, permHook = o.permHook !== false;
  const pollMs = o.pollMs || 200, quietMs = o.quietMs != null ? o.quietMs : 900, idleGoMs = o.idleGoMs || 5000, pasteWaitMs = o.pasteWaitMs != null ? o.pasteWaitMs : 60000, pasteQuietMs = o.pasteQuietMs != null ? o.pasteQuietMs : 250, enterCheckMs = o.enterCheckMs != null ? o.enterCheckMs : 3000;
  const OUT = o.outside || null;      // outside-sessions.js: claude processes somebody else started on these accounts (see runningOutside below)
  const envOf = (): Env => o.env || process.env;
  const baseEnv = () => cleanEnv(envOf());
  const on = (name: string, over: unknown) => (over != null ? !!over : String(envOf()[name] || "") === "1");
  const autoTrustDefault = on("BYX_AUTO_TRUST", o.autoTrust);
  // read at each use, so Byx Desktop's switch takes effect without a restart
  const bypassOn = (): boolean => on("BYX_ALLOW_BYPASS", o.allowBypass) || (o.allowBypass == null && !!o.allowBypassFn && o.allowBypassFn() === true);
  const modes = () => MODES.filter((m) => bypassOn() || m !== "bypassPermissions");      // the permission modes a terminal may be in
  const envHome = () => PLAT.homeDir(envOf());
  // The Claude config folder of one of the user's own accounts (accounts.js), or null for the default login (claude is then left on its own default). An unknown name is refused in launch().
  const accountDir = o.accountDir || ((name: string) => ACC.terminalDir(name, envHome(), envOf()));
  const accountKnown = o.accountKnown || ((name: string) => ACC.isKnown(name));
  // A provider added in Settings (account kind "api"): the extra environment (its endpoint, key and model map) and a config folder that already counts as set up, so Claude Code starts with no sign-in or welcome screens.
  const accountEnv = o.accountEnv || ((name: string) => ACC.terminalEnv(name) as { env?: Record<string, string>; error?: string });
  // The cap and idle closing (capacity.ts). queued: does the bridge have text waiting to be typed into this terminal (it says so through setQueued).
  const limits = readLimits(envOf(), { max: o.maxTerminals != null ? o.maxTerminals : o.maxLive, idleCloseMin: o.idleCloseMin });
  let queued: (id: string) => boolean = () => false, idleCheckAt = 0, stopped = false;
  const audit = o.audit || (() => {});
  const bins: Record<string, string | null> = { claude: o.claudeBin || null, copilot: o.copilotBin || null, codex: o.codexBin || null };

  // Where Claude Code keeps a conversation: <config dir>/projects/<the folder, every character but a letter or a digit as "-">/<sid>.jsonl, when that file is there.
  // Otherwise a row's session file is only known from its hook events, so a row imported from another machine (no events) or carried over from another OS (events that
  // name a path that does not exist here) would show no history until it is resumed. Claude Code shortens a folder name over 200 characters with a hash: not guessed.
  function claudeTranscript(t: Term): string | null {
    if (agentFor(t.account).kind !== "claude" || !/^[0-9a-f-]{36}$/i.test(String(t.sid || "")) || !t.cwd) return null;
    const slug = String(t.cwd).replace(/[^A-Za-z0-9]/g, "-"); if (slug.length > 200) return null;
    const dir = accountDir(t.account || ACC.defaultId()) || path.join(envHome(), ".claude");
    const f = path.join(dir, "projects", slug, t.sid + ".jsonl");
    try { return fs.statSync(f).isFile() ? f : null; } catch { return null; }
  }
  const store = createSessionStore({ dataDir, stateFile, log, transcriptOf: claudeTranscript });
  const credHints = new Map<string, { project?: string | null; attach?: unknown[] }>();      // a new chat's project and own ticks until its first launch has read them (Library > Credentials); memory only
  // ---- the tmux backend (tmux.ts): Linux and macOS, never with a test's own pty, and only for the one Byx that holds the instance lock of this data folder
  let tmux: Tmux | null = null, instance: { release(): void } | null = null, inSlice = false;
  if (!o.pty && o.tmux !== false) {
    const e = envOf(), w = o.tmux === true ? tmuxWanted({ ...e, BYX_TMUX: "1" }) : tmuxWanted(e);
    if (w.on && w.bin) {
      instance = instanceLock(path.join(dataDir, "byx.lock"));
      if (!instance) log("terminals: another Byx holds " + path.join(dataDir, "byx.lock") + " (the same data folder and tmux socket): terminals run without tmux here");
      // scope (systemd-run, byx-terminals.slice) stays Linux-only: macOS has no systemd, and its tmux server leaves launchd's process group by itself (daemon() calls setsid)
      else { inSlice = serverProfile(e) && process.platform === "linux" && !!e.XDG_RUNTIME_DIR; tmux = createTmux({ bin: w.bin, dataDir, socket: e.BYX_TMUX_SOCKET, env: e, log, scope: inSlice, agentMemoryMax: e.BYX_TERMINAL_MEMORY_MAX || null }); log("terminals: tmux backend on (" + w.why + ", socket " + tmux.socket + (tmux.socketDir ? " in " + tmux.socketDir : "") + ")"); }
    } else if (String(e.BYX_TMUX || "") === "1" || o.tmux === true || ((serverProfile(e) || isDesktop(e)) && String(e.BYX_TMUX || "") !== "0")) log(fallbackText(w.why, w.bin, process.platform));
  }
  // ---- the memory watchdog (capacity.ts): one read of the process table every 15 s where the platform has one (Linux, macOS) and no cgroup holds the terminals.
  // inSlice: the Linux service, where each agent's scope (BYX_TERMINAL_MEMORY_MAX) and byx-terminals.slice are the limits, so the watchdog stays off and never stops a chat the kernel already does.
  const memLimits = readMemLimits(envOf(), { server: serverProfile(envOf()), totalmem: o.totalmem || os.totalmem(), slice: inSlice, platform: process.platform });
  const procTable = o.processTable !== undefined ? o.processTable : o.pty ? null : PLAT.processTable || null;
  const pressureOf = o.memoryPressure !== undefined ? o.memoryPressure : o.pty ? null : PLAT.memoryPressure || null;
  const memOn = !!procTable && (memLimits.perTerminal > 0 || memLimits.total > 0 || !!pressureOf), memEvery = o.memSampleMs || MEM_SAMPLE_MS;
  let memAt = 0, memSt = memState(), memRefuse = false;
  if (inSlice) log("terminals: memory watchdog off (each agent's systemd scope and byx-terminals.slice hold the memory limits)");
  if (memOn) log("terminals: memory watchdog on (per terminal " + (memLimits.perTerminal ? sizeText(memLimits.perTerminal) : "off") + ", together " + (memLimits.total ? sizeText(memLimits.total) : "off") + ", every " + Math.round(memEvery / 1000) + " s)");
  const { T, persist, blank, get } = store;
  // One timer for the per-terminal work (scheduler.ts), shared with the chat bridge (it reads scheduler off this object): a 100 ms tick (pollMs when shorter) does the terminals whose slot it is
  const scheduler = createScheduler({ sliceMs: Math.min(100, pollMs), log });
  let timer: (() => void) | null = null;

  const permDir = (t: Term) => path.join(dataDir, t.id + ".perm");
  const imagesDir = o.imagesDir || imagesDirOf(dataDir);
  const agents: Record<string, Agent> = {
    claude: createClaude({ nodeBin, hookScript, permScript, permHook, permDir, modes, allowBypass: bypassOn, accountEnv, browser: o.browserGrant ? (t: Term, ext: boolean) => o.browserGrant!(t, ext, { keyFile: !!tmux }) : null, log, fail }),
    copilot: createCopilot({ imagesDir, modes, fail }),
    codex: createCodex({ modes, bin: () => bins.codex!, fail }),
  };
  const agentFor = (account: string): Agent => (account && ACC.isCodex(account) ? agents.codex! : account && ACC.isCopilot(account) ? agents.copilot! : agents.claude!);
  const agentOf = (t: Term): Agent => agentFor(t.account);

  const available = (account?: string) => {
    const e = runner.load(); if (e) return { ok: false, error: e };
    const a = agentFor(account || "");
    if (!bins[a.kind]) bins[a.kind] = a.find(envOf());
    return bins[a.kind] ? { ok: true } : { ok: false, error: a.notFound };
  };

  const info = (t: Term) => { const x = glue.runningOutside(t); return { id: t.id, name: t.name, cwd: t.cwd, status: t.status, needsInput: t.needsInput, model: t.model, permissionMode: t.permissionMode, account: t.account, pid: t.p ? (t.p.pid > 0 ? t.p.pid : t.pid) || null : null, source: t.source,
    createdAt: t.createdAt, lastActiveAt: t.lastActiveAt, turns: t.turns, sid: t.sid, exitCode: t.exitCode, error: t.lastError, live: !!t.p, needsLogin: !!t.needsLogin && !signedInNow(t.account), ...(t.signedInAt ? { signedInAt: t.signedInAt } : {}),
    outside: x ? { pid: x.pid, account: x.account, since: x.startedAt } : null, ...(t.closedIdle ? { closedIdle: t.closedIdle } : {}), ...(t.memWarn && t.p ? { memWarn: t.memWarn } : {}), ...(t.browserRestart && t.p ? { browserRestart: true } : {}), ...(t.credNotes && t.credNotes.length ? { credentialNotes: t.credNotes.slice() } : {}) }; };
  const notify = (t: Term, msg: Msg) => { for (const s of t.subs) { try { s(msg); } catch {} } };

  const status = createStatus({ get, agentOf, notify, info, persist, log });
  // The account's own model list is read when it has just signed in (convertLogin) or a chat of it starts its session, and only while it still has the built-in one or
  // a bundled Codex one (v2/model-lists.js): a read tried before the sign-in found nothing, and Claude Code writes its catalogue once it runs. A sign-in reads at once
  // ("signin": also the first session of the chat the sign-in turned into, since the read at the sign-in came before the catalogue was there); any other chat start ("start")
  // goes through the list's own start() check, which leaves a list alone that is being read, or failed to be read in the last 10 minutes. Neither asks the CLI for its
  // version (null), so a chat start never runs the CLI a second time. Events replayed from the file at start-up or on a re-attach are not a start.
  const refreshModels = o.refreshModels || ((account: string, why: "signin" | "start" = "start") => {
    try { const l = LISTS.lists(), now = l.peek(account) as { source: string; bundled?: boolean }; if (now.source !== "builtin" && !now.bundled) return; if (why === "signin") void l.refresh(account, null); else l.start(account); } catch { /* the list stays as it is */ }
  });
  let replaying = false;      // reattach() reads a running chat's old events again
  const onEvent: Core["onEvent"] = (t, ev) => {
    const was = t.sessionStarted; status.onEvent(t, ev);
    if (!was && t.sessionStarted && t.p && !replaying && (!ev.t || Date.now() - Number(ev.t) < 60000)) refreshModels(t.account, t.signedInAt && !t.turns ? "signin" : "start");
  };
  let signedIn: (account: string) => void = () => {};      // the host tells the open pages (setSignedIn): a sign-in terminal ended, whatever came of it
  const core: Core = { T, dataDir, env: envOf, log, notify, info, persist, onEvent, modes, get allowBypass() { return bypassOn(); } };
  const pollEvents = (t: Term, o?: Lazy) => agentOf(t).poll(t, core, o);
  const input = createInput({ core, get, agentOf, pollEvents, pasteWaitMs, pasteQuietMs, quietMs, idleGoMs, autoTrust: autoTrustDefault, enterCheckMs });

  const runner = createPtyRunner({ pty: o.pty, killPtyGroup: o.killPtyGroup, killPtyGroupSync: o.killPtyGroupSync, screen: o.screen, notify, syncPid: status.syncPid, tmux, log,
    conpty: o.pty ? null : PLAT.conptyMode(envOf()),
    exited(t, e) {
      pollEvents(t); if (t.perm) { try { t.perm.releaseAll(); } catch {} } t.permReq = null; t.p = null; t.pid = null; t.exitCode = e && e.exitCode != null ? e.exitCode : null; t.status = t.killed ? "stopped" : "exited"; t.needsInput = null; t.memWarn = null;
      try { fs.unlinkSync(path.join(dataDir, t.id + ".browser.key.json")); } catch {}      // its live-browser key goes with it (written again at the next start or re-attach)
      t.browserRestart = false; if (o.browserForget) { try { o.browserForget(t.id); } catch {} }
      notify(t, { type: "exit", info: info(t) }); persist(); log("terminal " + t.id + " exited code=" + t.exitCode);
      if (t.source === "login" && t.killed) { log("terminal " + t.id + ": the sign-in for " + t.account + " was stopped before it finished"); if (!stopped) tellSignIn(t.account); }
      if (t.source === "login" && !t.killed) setTimeout(() => loginDone(t), 0);
    } });

  // A sign-in terminal whose login is now in the account's folder, and is not the login another account already has: the same chat goes on as a normal chat on that account
  // (its CLI in its folder, a new conversation), named after the account, so the person can type straight away. A sign-in that did not finish, or the same login as another
  // account, stays as it is: the web says so and offers Sign in again. Only which login it is (accounts.js identity: never a token) is read.
  const loginReady = o.loginReady || ((name: string) => {
    const me = ACC.identity(name, envHome(), envOf()); if (!me || !me.signedIn) return false;
    if (!me.key) return true;      // Codex: no identity to compare (its auth.json is never opened)
    return !ACC.terminalIds().some((id: string) => { if (id === name) return false; try { return ACC.identity(id, envHome(), envOf()).key === me.key; } catch { return false; } });
  });
  // start: also start the account's CLI in the chat (when the sign-in just ended, or the person opens or resumes it). At engine start an old sign-in chat that ended
  // before this existed is only turned into a chat (named, "You're set up"), so a restart never starts CLIs nobody asked for: the web offers Start chat on it.
  function convertLogin(t: Term, { start }: { start: boolean }): boolean {
    if (stopped || t.p || T.get(t.id) !== t || t.source !== "login") return false;
    let ok = false; try { ok = !!loginReady(t.account); } catch (e) { log("terminals: could not check the login of " + t.id + ": " + (e as Error).message); }
    if (!ok) return false;
    t.source = "ui"; t.signedInAt = Date.now(); t.needsLogin = false;
    t.name = String(ACC.label(t.account) || t.account || "chat").slice(0, 60);
    persist(); log("terminal " + t.id + " signed in: going on as a chat" + (start ? "" : " (not started)"));
    if (start) refreshModels(t.account, "signin");      // not at engine start: nothing is read then
    tellSignIn(t.account);
    if (!start) { notify(t, { type: "state", info: info(t) }); return true; }
    try { launch(t, { resume: false }); notify(t, { type: "state", info: info(t) }); } catch (e) { t.lastError = (e as Error).message; notify(t, { type: "exit", info: info(t) }); persist(); }
    return true;
  }
  // The sign-in command ended and the folder holds no login a chat can go on with: one line, so a sign-in that came to nothing can be told from one never tried.
  // (the open pages hear of every sign-in that ended, also one that came to nothing or landed on another account's login: their rows and warnings follow)
  const tellSignIn = (account: string) => { try { signedIn(account); } catch { /* a closed socket */ } };
  const loginDone = (t: Term) => {
    if (!convertLogin(t, { start: true }) && !stopped && T.get(t.id) === t && t.source === "login" && !t.p) { tellSignIn(t.account); log("terminal " + t.id + ": the sign-in for " + t.account + " ended without a login it can use (not signed in, or the same login as another account)"); }
  };
  // A chat whose CLI showed "Not logged in" (the screen, or a turn that failed on its login) while the account's folder does hold a login: that is stale, not shown.
  const signedInNow = (account: string) => { try { return !!ACC.identity(account || ACC.defaultId(), envHome(), envOf()).signedIn; } catch { return false; } };
  if (runner.conpty) log("terminals: ConPTY " + (runner.conpty === "dll" ? "node-pty's conpty.dll" : "built into Windows") + " (" + os.release() + ", BYX_CONPTY=" + (envOf().BYX_CONPTY || "auto") + ")");

  // lazy: the timer's tick, whose reads skip the files the OS reported no change to (src/lib/file-changes.ts, at least one full read every 2 s); _poll() reads everything
  // slice / slices: the scheduler's tick does only the terminals in its slot (and the idle check on slot 0); _poll() does them all
  function tick(lazy = false, slice = 0, slices = 1) {
    const o = { lazy };
    for (const t of T.values()) if (t.p && (slices <= 1 || slotOf(t.id, slices) === slice)) {
      status.syncPid(t);
      if (t.source === "login") continue;      // a sign-in terminal has no session to read: only its process is watched
      pollEvents(t, o);
      status.permPoll(t, o);
      const a = agentOf(t); if (a.watch) a.watch(t, core);
    }
    if (slice === 0 && limits.idleCloseMs > 0 && Date.now() >= idleCheckAt) { idleCheckAt = Date.now() + 15000; noteBackground(); for (const t of idleToClose(T.values(), { now: Date.now(), idleCloseMs: limits.idleCloseMs, queued })) closeIdle(t, "idle"); }
    if (slice === 0 && memOn && Date.now() >= memAt) { memAt = Date.now() + memEvery; memWatch(); }
  }
  const tell = (what: string) => { log("terminals: " + what); try { audit({ kind: "terminal", what, who: "byx", res: "ok" }); } catch { /* the audit tap must never break a close */ } };
  // Byx closes a terminal by itself (idle too long, to make room for a new chat, or for memory): the process goes, the row stays and says so ("closed (idle), resume to continue"), and the audit log gets a line.
  function closeBy(t: Term, why: "idle" | "recycled" | "memory", what: string) {
    t.closedIdle = { at: Date.now(), why }; t.memWarn = null; runner.stop(t); persist(); notify(t, { type: "state", info: info(t) });
    tell(what);
  }
  // Also each idle terminal's session file time (transcriptAt). Background agents of an idle Claude terminal: the newest write under <transcript without .jsonl>/subagents (subagent and workflow transcripts). A bounded walk
  // (3 levels; folders first, then only the .jsonl files, at most 1000 of them and folders together), for idle terminals with a transcript, when idle closing, a recycle
  // or the memory watchdog asks (every 15 s at most); a folder that is not there means none. The meta files next to each transcript are not looked at.
  function noteBackground() {
    for (const t of T.values()) {
      noteTranscript(t, fs); // the session file's own last write (capacity.ts transcriptBusy): a turn a Stop hook kept going still writes there
      if (!counts(t) || t.status !== "idle" || !t.transcript || !/\.jsonl$/.test(t.transcript)) continue;
      const newest = newestWrite(t.transcript.slice(0, -6) + path.sep + "subagents", 3, { left: 1000 });
      if (newest > (t.bgActiveAt || 0)) t.bgActiveAt = newest;
    }
  }
  function newestWrite(dir: string, depth: number, budget: { left: number }): number {
    let best = 0, ents: fs.Dirent[] = [];
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return 0; }
    // readdir order is not creation order: folders (workflows/) go first so a long flat list of agents cannot use the budget up before them
    ents.sort((x, y) => Number(y.isDirectory()) - Number(x.isDirectory()));
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth > 1 && --budget.left >= 0) best = Math.max(best, newestWrite(p, depth - 1, budget)); continue; }
      if (!e.name.endsWith(".jsonl")) continue;
      if (--budget.left < 0) break;
      try { best = Math.max(best, fs.statSync(p).mtimeMs); } catch { /* gone meanwhile */ }
    }
    return best;
  }
  function closeIdle(t: Term, why: "idle" | "recycled") {
    const mins = Math.max(0, Math.round((Date.now() - idleSince(t)) / 60000));
    closeBy(t, why, "Closed terminal " + t.id + " (" + t.name + ") after " + mins + " minute" + (mins === 1 ? "" : "s") + " idle" + (why === "recycled" ? ", to make room for a new chat (" + limits.max + " may run at once)" : "") + ". Resume it to continue");
  }
  // One sample: each running terminal's resident memory is the sum over its PTY's group, its tty and its descendants (ptyMembers, the same members a Stop signals),
  // then memoryVerdict decides. A warning is a banner (memWarn in info) and one audit line when it starts; a stop goes through runner.stop (killPtyGroup).
  function memWatch() {
    let rows: ProcRow[] = [];
    try { rows = procTable!() || []; } catch (e) { log("terminals: memory watchdog: the process table could not be read: " + (e as Error).message); return; }
    noteBackground(); // keepReason (the total-memory stop and the critical-pressure close) holds back a terminal whose background agents just wrote, so bgActiveAt must be current here too
    const samples: MemSample[] = [];
    for (const t of T.values()) if (counts(t) && t.pid && t.pid > 0) samples.push({ t, rss: ptyMembers(rows, t.pid).reduce((a, r) => a + (r.rss > 0 ? r.rss : 0), 0) * 1024 });
    let pressure: number | null = null; try { pressure = pressureOf ? pressureOf() : null; } catch { pressure = null; }
    const v = memoryVerdict(samples, memLimits, pressure, { prev: memSt, queued, now: Date.now() });
    memSt = v.state;
    if (v.refuseNew !== memRefuse) { memRefuse = v.refuseNew; tell(memRefuse ? "The machine's memory pressure is critical: new chats are refused until it eases" : "The machine's memory pressure is no longer critical: new chats can start again"); }
    const warned = new Set(v.warn);
    for (const s of samples) {
      const t = s.t, was = t.memWarn || null;
      if (warned.has(t.id)) {
        if (!was) tell("Terminal " + t.id + " (" + t.name + ") uses " + sizeText(s.rss) + ", near its memory limit of " + sizeText(memLimits.perTerminal) + " (BYX_WATCHDOG_RSS_MAX): Byx closes it if it goes over");
        // (the figure is only changed when its text would change, so the chat list is not re-sent on every sample)
        if (!was || sizeText(was.rss) !== sizeText(s.rss)) { t.memWarn = { rss: s.rss, max: memLimits.perTerminal }; notify(t, { type: "state", info: info(t) }); }
      } else if (was) { t.memWarn = null; notify(t, { type: "state", info: info(t) }); }
    }
    for (const x of v.stop) {
      const t = T.get(x.id); if (!t || !counts(t)) continue;
      closeBy(t, "memory", "Closed terminal " + t.id + " (" + t.name + "): " + (x.why === "terminal"
        ? "it used " + sizeText(x.rss) + ", over its memory limit of " + sizeText(memLimits.perTerminal) + " (BYX_WATCHDOG_RSS_MAX), on two samples in a row"
        : "the terminals together used more than their limit of " + sizeText(memLimits.total) + " (BYX_WATCHDOG_TOTAL_RSS_MAX) on two samples in a row, and it was the biggest one that could give way (" + sizeText(x.rss) + ")") + ". Resume it to continue");
    }
    for (const id of v.close) {
      const t = T.get(id); if (!t || !counts(t)) continue;
      closeBy(t, "memory", "Closed terminal " + t.id + " (" + t.name + "): the machine's memory pressure is critical and it was idle (" + sizeText(samples.find((s) => s.t === t)?.rss || 0) + "). Resume it to continue");
    }
  }
  const ensureTimer = () => { if (!timer) timer = scheduler.add(pollMs, (slice, slices) => tick(true, slice, slices)); };

  // ---- process
  // A Claude chat saved by an earlier Byx has no record of the model it ran: read from the end of its session file (256 KB, then 4 MB) before its first resume.
  function readLastRun(t: Term) {
    if (t.modelAt || t.pinned || t.running || t.waitLabel || !t.model || agentOf(t).kind !== "claude") return;
    let fd = -1;
    try {
      const file = t.transcript || claudeTranscript(t); if (!file) return;
      fd = fs.openSync(file, "r"); const size = fs.fstatSync(fd).size;
      for (const max of [256 << 10, 4 << 20]) {
        const b = Buffer.alloc(Math.min(size, max)), n = fs.readSync(fd, b, 0, b.length, size - b.length);
        if (lastRun(t, b.toString("utf8", 0, n)) || size <= max) return;
      }
    } catch { /* not readable: the saved choice, as it is */ }
    finally { if (fd >= 0) try { fs.closeSync(fd); } catch { /* closed */ } }
  }

  function launch(t: Term, { resume, made }: { resume: boolean; made?: boolean }) {      // made: just created here, so its model was asked for now and no running session can be its own
    const ag = agentOf(t);
    const a = available(t.account); if (!a.ok) throw fail(a.error!, { noRetry: true });
    if (t.p) throw fail("terminal is already running");
    if (t.account && !accountKnown(t.account)) throw fail("unknown account: " + t.account, { noRetry: true });
    // tmux: a session of this terminal that is still running is picked up, never started a second time; one that is not this terminal's own (its lock does not match) is refused.
    if (tmux && tmux.alive("byx-" + t.id)) {
      const p = tmux.pane("byx-" + t.id);
      if (p && !made && tmux.lockMatches(p, tmux.readLock(t.id), ag.kind === "codex" ? null : t.sid)) { reattach(t, p); return; }
      throw fail("a tmux session byx-" + t.id + " is still running and is not this terminal's own; stop it in Fleet first", { code: "running_tmux", noRetry: true });
    }
    // Every way of starting or resuming a conversation ends here (the Fleet and chat buttons, a take-over, a restart in another mode), so this is the one place
    // that keeps two processes off one conversation. It reads the session files fresh: the person may have opened it in a terminal a moment ago.
    const ox = glue.runningOutside(t, { fresh: true });
    if (ox) throw fail("this conversation is open in a Claude Code terminal outside Byx (" + (ox.account || "an account") + ", pid " + ox.pid + "). Close it there first, then resume it here.", { code: "running_outside", noRetry: true, pid: ox.pid });
    if (!fs.existsSync(t.cwd) || !fs.statSync(t.cwd).isDirectory()) throw fail("folder does not exist: " + t.cwd, { noRetry: true });
    // The cap: when every slot is taken, the terminal idle longest gives way (capacity.ts); when none may, the new one is refused.
    if (memRefuse) throw fail(pressureMessage(), { code: "memory_pressure" });
    const others = [...T.values()].filter((x) => x !== t && counts(x));
    if (others.length >= limits.max) { noteBackground(); const v = pickRecycle(others, queued); if (!v) throw fail(fullMessage(others.length, limits.max), { code: "at_capacity" }); closeIdle(v, "recycled"); }
    t.closedIdle = null;
    try { fs.writeFileSync(t.eventsFile, ""); } catch {}
    if (permHook) { t.perm = PERM.createPermBroker({ dir: permDir(t), log } as Parameters<typeof PERM.createPermBroker>[0]) as unknown as Term["perm"]; t.perm!.prepare(); } t.permReq = null;
    t.events = createTail(t.eventsFile); t.sessionStarted = false; t.ready = false; t.killed = false; t.status = "starting"; t.needsInput = null; t.exitCode = null; t.lastError = null; t.trustTaps = 0; t.trustMark = 0; t.buf = ""; t.lastOutAt = Date.now(); t.needsLogin = false; t.needsChk = 0;
    // A sign-in terminal (source "login", Settings > Accounts > Sign in): the CLI's own sign-in command in the account's folder instead of a chat, so the sign-in starts by
    // itself and lands in that folder only. It exits when the sign-in is done; nothing of it is read but the screen the person watches.
    const login = t.source === "login";
    if (login && ACC.kindOf(t.account) === "api") throw fail("a provider added in Settings has no sign-in of its own: its key is its login", { noRetry: true });
    const l: Launch = { resume, dir: t.account ? accountDir(t.account) : null, remote: !isDesktop(envOf()) };
    if (ag.begin) ag.begin(t, l);
    // a resume uses the version the pick ran on (bridge/model.ts); one the tool no longer offers gives way to the family's current default, and the chat says so
    if (resume && !login && !made) readLastRun(t);
    settleNote(t);
    let model = t.waitLabel ? "" : t.model;      // a /model name not matched to an id yet: no flag, or the pick before it would come back
    if (resume && !login && t.pinned) { const r = resumeChoice(t, LISTS.lists().forResume(t.account)); model = r.model; if (r.note) { pickModel(t, r.model); t.resumeNote = r.note; } }
    const args = login ? ag.loginArgs(l) : ag.args(model === t.model ? t : { ...t, model }, l);
    // Settings > Accounts > "Share my setup": the MCP servers every account gets, as launch flags (v2/shared-setup.js). Nothing is written into a tool's folder.
    if (!login && typeof o.sharedArgs === "function") { try { const x = o.sharedArgs({ kind: ag.kind, account: t.account, id: t.id, cwd: t.cwd }); if (Array.isArray(x)) args.push(...x); } catch (e) { log("terminals: shared setup flags not added to " + t.id + ": " + (e as Error).message); } }
    const env = ag.env(baseEnv()); env.TERM = "xterm-256color";
    if (l.browserEnv) Object.assign(env, l.browserEnv);
    t.launchedAt = Date.now();
    ag.finish(t, env, l);
    // Library > Credentials: the values are read now (no cache) and handed to the runner apart from env, so only the process itself ever holds them (pty-runner.ts).
    const hint = credHints.get(t.id) || null; credHints.delete(t.id);
    let secretEnv: Record<string, string> = {}; t.credNotes = [];
    if (!login && typeof o.credentials === "function") {
      try { const r = o.credentials(t, { resume, hint }); if (r && r.env) secretEnv = r.env; t.credNotes = (r && Array.isArray(r.notes) ? r.notes : []).map((x) => String(x).slice(0, 300)).slice(0, 10); }
      catch (e) { t.credNotes = ["Credentials were not loaded: " + String((e as Error).message || e).slice(0, 160)]; log("terminals: " + t.id + ": credentials were not loaded: " + String((e as Error).message || e).slice(0, 160)); }
    }
    runner.start(t, bins[ag.kind]!, args, { cwd: t.cwd, env, label: ag.label, secretEnv });
    ensureTimer();
    persist(); log("terminal " + t.id + " started" + (t.pid ? " pid=" + t.pid : " (pid follows)") + " cwd=" + t.cwd + " model=" + (t.model || "default") + " mode=" + t.permissionMode + (t.account ? " account=" + t.account : ""));
  }

  // A terminal whose tmux session outlived the Byx that started it (tmux.ts): its CLI's own reading state is set up again (nothing is started), the permission folder is
  // kept as it is (a request may be waiting in it), the screen is seeded from the session, and its hook events are read again from the start so the status is what it is now.
  function reattach(t: Term, p: Pane) {
    const ag = agentOf(t), lock = tmux!.readLock(t.id), l: Launch = { resume: true, dir: t.account ? accountDir(t.account) : null };
    t.launchedAt = (lock && lock.at) || Date.now(); t.sessionStarted = false; t.ready = false; t.killed = false; t.status = "starting"; t.needsInput = null; t.exitCode = null; t.lastError = null; t.trustTaps = 5; t.lastOutAt = Date.now(); t.needsLogin = false; t.needsChk = 0; t.closedIdle = null;
    // A chat started by a Byx from before the key file (B13) has its old key in its environment, which this Byx refuses: the re-attach writes a key file it never reads.
    // So a key file that only appears now marks a chat that must be restarted to use its browser again (info.browserRestart, a banner in the chat).
    const keyFile = path.join(dataDir, t.id + ".browser.key.json"), hadKey = fs.existsSync(keyFile);
    try { if (ag.reattach) ag.reattach(t, l); else ag.finish(t, {}, l); } catch (e) { log("terminals: " + t.id + ": " + (e as Error).message); }
    t.browserRestart = !hadKey && fs.existsSync(keyFile);
    if (t.browserRestart) log("terminals: " + t.id + " was started by an older Byx: its live browser works again once the chat is restarted");
    if (permHook) { t.perm = PERM.createPermBroker({ dir: permDir(t), log } as Parameters<typeof PERM.createPermBroker>[0]) as unknown as Term["perm"]; try { t.perm!.touch(); } catch {} } t.permReq = null;
    t.events = createTail(t.eventsFile);
    runner.reattach(t, p);
    const turns = t.turns, last = t.lastActiveAt; replaying = true; try { pollEvents(t); } finally { replaying = false; } t.turns = turns; t.lastActiveAt = last;      // (the replayed Stop lines are turns already counted)
    ensureTimer(); persist(); log("terminal " + t.id + " re-attached to its tmux session (pid " + p.pid + ")");
  }
  // At start: every tmux session of ours is matched with terminals.json. A live one with a matching lock is re-attached; one without (no row, a reused pid, or another
  // conversation where no start time can be read) is an orphan, listed in Fleet with Stop. A row whose session is gone stays stopped and can be resumed.
  function adopt() {
    if (!tmux) return;
    for (const p of tmux.list()) {
      const t = p.id ? T.get(p.id) : null;
      if (t && !t.p && tmux.lockMatches(p, tmux.readLock(t.id), agentOf(t).kind === "codex" ? null : t.sid)) { try { reattach(t, p); } catch (e) { t.status = "stopped"; t.p = null; log("terminals: could not re-attach " + p.name + ": " + (e as Error).message); } }
      else log("terminals: tmux session " + p.name + " (pid " + p.pid + ") has no terminal of its own here: listed as an orphan");
    }
  }
  /** tmux sessions of ours with no terminal attached to them. */
  const orphans = () => { if (!tmux) return []; return tmux.list().filter((p) => { const t = p.id ? T.get(p.id) : null; return !(t && t.p && t.pid === p.pid); }).map((p) => ({ name: p.name, pid: p.pid, id: p.id })); };
  /** Stop: an orphan's whole session and its process group. */
  function stopOrphan(name: unknown) {
    const p = orphans().find((x) => x.name === name); if (!p) return false;
    tmux!.kill(p.name); if (p.id) tmux!.dropLock(p.id);
    const kg = o.killPtyGroup || PLAT.killPtyGroup; if (p.pid > 0) Promise.resolve().then(() => kg(p.pid)).catch(() => {});
    log("terminals: stopped the orphan tmux session " + p.name + " (pid " + p.pid + ")"); return true;
  }

  // ---- public
  function create(c: Record<string, unknown> = {}) {
    const cwd = path.resolve(String(c.cwd || "")); if (!c.cwd) throw fail("a folder is required", { noRetry: true });
    const model = c.model ? String(c.model) : ""; if (model && !MODEL_NAME.test(model)) throw fail("bad model name", { noRetry: true });
    const asked = (c.permissionMode as string) || "default"; if (!modes().includes(asked)) throw fail("permission mode must be one of " + modes().join(", "), { noRetry: true });
    // A real mode the account cannot have (Auto on a Copilot, Codex, provider or routed account; Edits allowed on Copilot or Codex) starts in "default", the mode that CLI really starts in, whichever
    // door asked (the console's New chat, POST /api/terminals/new, POST /api/new): the record and the chip then never say a mode the terminal does not have. Not-modes were refused above.
    const account = c.account ? String(c.account).slice(0, 20) : "";
    const mode = (OPS.MODES as string[]).includes(asked) && !OPS.checkMode(asked, true, account).ok ? "default" : asked;
    const denied = (Array.isArray(c.disallowedTools) ? c.disallowedTools : []).map(String).filter((x) => x && x.length < 200 && !/[\r\n,]/.test(x)).slice(0, 40);
    const tools = (Array.isArray(c.allowedTools) ? c.allowedTools : []).map(String).filter((x) => x && x.length < 200 && !/[\r\n,]/.test(x)).slice(0, 40);
    const addDirs = (Array.isArray(c.addDirs) ? c.addDirs : []).map((d) => path.resolve(String(d))).filter((d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } }).slice(0, 4);
    const resumeSid = c.resumeSid && /^[0-9a-f-]{36}$/i.test(String(c.resumeSid)) ? String(c.resumeSid) : null;      // continue an existing conversation (a take-over of one running outside Byx)
    // the one model check, against the account's own list. A Claude alias on a Copilot or Codex chat is left out at launch, so it is not refused here.
    if (model && c.login !== true && !resumeSid && !(CLAUDE_ONLY_MODEL.test(model) && ["copilot", "codex"].includes(OPS.kindOf(account)))) { const r = OPS.checkModel(model, account); if (!r.ok) throw fail((r as { error: string }).error, { noRetry: true }); }
    const t = blank({ id: store.nextId((id) => !!tmux && tmux.alive("byx-" + id)), name: String(c.name || path.basename(cwd) || "claude").slice(0, 60), cwd, sid: resumeSid || crypto.randomUUID(), model, permissionMode: mode, account, allowedTools: tools, disallowedTools: denied, addDirs, source: c.login === true ? "login" : "ui" });
    T.set(t.id, t);
    if (c.credHint && typeof c.credHint === "object") credHints.set(t.id, c.credHint as { project?: string | null; attach?: unknown[] });      // the project and own ticks of a new chat, before they are saved (Library > Credentials)
    try { launch(t, { resume: !!resumeSid, made: true }); } catch (e) { T.delete(t.id); credHints.delete(t.id); throw e; }
    return t;
  }
  const glue = createOutsideGlue({ OUT, T, get, env: envOf, log, killOutside: o.killOutside, takeOverPollMs: o.takeOverPollMs, launch, create });

  // opts.fresh: start the same terminal (same session id) as a new conversation: for a terminal that never got a first message, so there is nothing to resume.
  // A sign-in chat that ended on a good login (also one from before this existed): Resume turns it into a chat on that account and starts it. A chat that began as a
  // sign-in and has had no turn yet has no conversation to resume: it starts fresh.
  // One sign-in at a time per account: resuming an ended sign-in chat while another sign-in of its account runs gives that one back and starts nothing.
  // opts.signIn: Sign in was pressed for the account (bridge/create.ts opSignIn), so the sign-in runs again in this chat even when the folder holds a login by now.
  function resume(id: unknown, opts: { fresh?: boolean; signIn?: boolean } = {}) {
    const t = get(id); if (!t) throw fail("no such terminal"); if (t.p) return t;
    if (t.source === "login") { const open = [...T.values()].find((x) => x !== t && x.source === "login" && !!x.p && x.account === t.account); if (open) return open; }
    if (t.source === "login" && !(opts && opts.signIn) && convertLogin(t, { start: true })) return t;
    launch(t, { resume: !(opts && opts.fresh) && !(t.signedInAt && !t.turns) }); return t;
  }
  // What the next launch (a resume) starts with, and what the chips show. The running process is not touched here: a model change is typed into it
  // (typeLine "/model ..."), a permission-mode change is a restart (the mode is a launch flag), done by the caller (v2/terminal-bridge.js).
  function setModel(id: unknown, model: unknown) {
    const t = get(id); if (!t) throw fail("no such terminal");
    model = model ? String(model) : ""; if (model && !MODEL_NAME.test(model as string)) throw fail("bad model name", { noRetry: true });
    pickModel(t, model as string); notify(t, { type: "state", info: info(t) }); persist(); return true;
  }
  /** What the chat's session says about its model (a /model typed in the terminal, the model that answered). */
  function noteModel(id: unknown, ev: ModelEvent) {
    const t = get(id); if (!t || !applyModel(t, ev)) return false;
    notify(t, { type: "state", info: info(t) }); persist(); return true;
  }
  function setPermissionMode(id: unknown, mode: unknown) {
    const t = get(id); if (!t) throw fail("no such terminal");
    mode = String(mode || ""); if (!modes().includes(mode as string)) throw fail("permission mode must be one of " + modes().join(", "), { noRetry: true });
    t.permissionMode = mode as string; notify(t, { type: "state", info: info(t) }); persist(); return true;
  }
  // The mode a RUNNING terminal is really in, seen by the bridge (screen footer, hooks): record it for the chips and the next launch. No restart. Any known mode, bypass
  // included: it only says what is true, and a launch still starts in "default" for a mode modes() does not allow.
  function noteMode(id: unknown, mode: string) {
    const t = get(id); if (!t || !t.p || !MODES.includes(mode) || t.permissionMode === mode) return false;
    t.permissionMode = mode; notify(t, { type: "state", info: info(t) }); persist(); return true;
  }
  function kill(id: unknown) { const t = get(id); if (!t) return false; if (t.p) runner.stop(t); return true; }
  function remove(id: unknown) { const t = get(id); if (!t) return false; if (t.p) runner.stop(t); for (const s of t.subs) { try { s({ type: "gone" }); } catch {} } T.delete(t.id); try { fs.unlinkSync(t.eventsFile); } catch {} for (const x of [".browser.key.json", ".browser.mcp.json", ".byx.mcp.json"]) { try { fs.unlinkSync(path.join(dataDir, t.id + x)); } catch {} } if (o.browserForget) { try { o.browserForget(t.id); } catch {} } try { fs.rmSync(permDir(t), { recursive: true, force: true }); } catch {} removeChatImages(imagesDir, t.id); persist(); return true; }
  // Keystrokes to the TUI. A write clears the needs-input flag (typing is an answer), unless keepNeeds: the bridge pressing keys inside a form it is
  // still filling in. person: it is the human typing in the raw Terminal tab, so the bridge never pastes an attachment note over a half-typed draft.
  const write = (id: unknown, data: unknown, { keepNeeds = false, person = false } = {}) => { const t = get(id); if (!t || !t.p) return false; if (!keepNeeds && !AUTO_REPLY.test(String(data))) t.needsInput = null; if (person) t.lastInputAt = Date.now(); t.p.write(String(data).slice(0, 65536)); return true; };
  const resize = (id: unknown, cols: number, rows: number) => { const t = get(id); cols = Math.max(20, Math.min(400, cols | 0)); rows = Math.max(5, Math.min(200, rows | 0)); if (t && t.p) runner.resize(t, cols, rows); };
  /** The bridge's count of a Claude chat's background work (sub-agents, background jobs, monitors: src/terminals/bridge/activity.ts): keepReason holds such a chat open. */
  const noteWork = (id: unknown, n: number) => { const t = get(id); if (t) noteBgWork(t, n); };      // its end restarts the idle clock (capacity.ts)
  const screenLines = (id: unknown) => { const t = get(id); return t && t.screen ? t.screen.lines() : null; };      // null: no emulator (not running, or @xterm/headless missing)
  // The raw Terminal tab: a viewer while it is open (so idle closing leaves the terminal alone, and for 5 minutes after).
  function attach(id: unknown, send: (m: Msg) => unknown) { const t = get(id); if (!t) return null; if (t.p) status.syncPid(t); t.subs.add(send); t.viewers = (t.viewers || 0) + 1; t.viewedAt = Date.now(); send({ type: "hello", info: info(t) }); if (t.buf) send({ type: "out", data: t.buf }); let on = true; return () => { if (on) { on = false; t.viewers = Math.max(0, (t.viewers || 1) - 1); t.viewedAt = Date.now(); } return t.subs.delete(send); }; }
  /** The chat page has this terminal open (the bridge says so while it does). */
  const viewed = (id: unknown) => { const t = get(id); if (t) t.viewedAt = Date.now(); };
  /** How many run now, of how many may. */
  const capacity = () => ({ running: [...T.values()].filter(counts).length, max: limits.max, tmux: !!tmux, ...(memRefuse ? { memoryLow: true } : {}) });
  const statsOf = (t: Term, since: number, from: number) => agentOf(t).stats(t, since, from);
  // exiting: Byx's exit handler, where no promise runs any more, so runner.detach() also sends each group its signals synchronously (pty-runner.ts)
  function stopAll(exiting: boolean) { stopped = true; if (timer) timer(); timer = null; for (const t of T.values()) if (t.p) { if (t.perm) { try { t.perm.releaseAll(); } catch {} } if (exiting) runner.detach(t); else runner.stop(t); } if (instance) instance.release(); }
  function stop() { stopAll(false); }
  // Byx is going away (an exit or a restart): with tmux the terminals keep running and the next Byx re-attaches; without, they stop as before.
  function detach() { if (!tmux) return stopAll(true); if (timer) timer(); timer = null; for (const t of T.values()) if (t.p) runner.detach(t); if (instance) instance.release(); }
  store.load(); adopt(); if (T.size) ensureTimer();
  for (const t of [...T.values()]) if (t.source === "login" && !t.p) convertLogin(t, { start: false });      // sign-in chats that ended under an older Byx
  const { liveOwn, outside, takeOver, closeOutside } = glue;
  const { typeLine, waitReady, submit, blocked, known } = input;
  const { interrupt, flagNeeds, clearNeeds, answerPermission, permRequest, settleNeeds, settleInterrupted, setChanging, takeInterrupted } = status;
  return { detach, orphans, stopOrphan, capacity, viewed, setQueued: (fn: (id: string) => boolean) => { queued = typeof fn === "function" ? fn : () => false; }, /** fn(account): a sign-in terminal's account now holds a login */ setSignedIn: (fn: (account: string) => void) => { signedIn = typeof fn === "function" ? fn : () => {}; }, limits, modes, get allowBypass() { return bypassOn(); }, liveOwn, outside, takeOver, closeOutside, available, create, setModel, noteModel, setPermissionMode, noteMode, typeLine, interrupt, flagNeeds, clearNeeds, answerPermission, permRequest, settleNeeds, settleInterrupted, setChanging, takeInterrupted, get, list: () => [...T.values()].map(info), info, resume, kill, remove, write, resize, screenLines, noteWork, attach, waitReady, submit, blocked, known, stats: (id: unknown) => { const t = get(id); return t && t.transcript ? statsOf(t, 0, 0) : null; }, stop, scheduler, _poll: () => tick(false), _T: T };
}
