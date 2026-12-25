// Settings > Accounts > Find Chrome browsers: asks each signed-in Claude account which Claude in Chrome browsers are connected. It only lists.
// For each account the official claude is started as the Chrome MCP server it ships (--claude-in-chrome-mcp, undocumented) for a few seconds, without a terminal, in that
// account's folder, and is asked for one tool: list_connected_browsers. No prompt is sent. claude talks to Anthropic with that account's login itself; Byx reads no token.
// Nothing is kept once a check ends, and nothing runs unless check() is called (a press in Settings).
// A helper claude started can outlive it: on Linux and macOS what is left of its process group is killed when claude exits. On Windows there is no group to signal once
// claude has gone, so such a helper can stay; the check still ends.
//   createChromeBrowsers({ accounts, dirOf, cwd, ... }) -> { check(), stop() }
//   check(id?) -> the same for that one account; its browsers then carry `key`, a hash of claude's device id, to tell them apart (never sent to a page)
//   check() -> [{ id, state, browsers: [{ name, os, local, connectedAt }] }] for each Claude account, state one of ChromeState
import cp from "node:child_process";
import crypto from "node:crypto";
import os from "node:os";
import path from "node:path";
import { cleanEnv } from "../terminals/env.ts";
import { findClaude } from "../terminals/agents/claude.ts";
import { killTree as platformKill } from "../platform/index.ts";
import type { Env } from "../platform/types.ts";

export type ChromeState = "ok" | "none" | "unreachable" | "auth" | "signed_out" | "skipped" | "timeout" | "unsupported" | "not_installed";
export interface ChromeBrowser { name: string; os: string; local: boolean | null; connectedAt: string; key?: string }
export interface ChromeRow { id: string; state: ChromeState; browsers: ChromeBrowser[] }
interface Account { id: string; kind: string; signedIn?: boolean | null; route?: unknown }
interface Limits { ms: number; bytes: number; browsers: number; atOnce: number; exitMs: number; drainMs: number; retries: number; retryMs: number }
export interface Options {
  accounts: () => Account[];
  /** the account's folder as a terminal gets it, "" or null for the default login (CLAUDE_CONFIG_DIR then stays unset) */
  dirOf: (id: string) => string | null | undefined;
  /** where claude is started: Byx's data folder, never the home folder (~/.claude/settings.json would be read there as another account's project settings) */
  cwd: string;
  find?: (env: Env) => string | null;
  env?: Env;
  ownKey?: (dir: string | null) => boolean;
  /** whether Byx runs under WSL (isWsl) */
  wsl?: boolean;
  spawn?: (program: string, args: string[], opts: cp.SpawnOptions) => cp.ChildProcess;
  killTree?: (pid: number, o?: { env?: Env }) => Promise<boolean>;
  limits?: Partial<Limits>;
  log?: (line: string) => void;
}

const FLAG = "--claude-in-chrome-mcp";
const TOOL = "list_connected_browsers";
// ms is per account: a cold start of claude.exe on Windows has taken 14 s, later ones under 1 s
export const LIMITS: Limits = { ms: 25000, bytes: 256 * 1024, browsers: 20, atOnce: 4, exitMs: 2000, drainMs: 500, retries: 3, retryMs: 1000 };
// What claude's Chrome server says instead of a list when it cannot get to Chrome (Claude Code 2.1.358). It may still be connecting right after its start, even with a
// browser connected, so the same call is made again a few times, within the account's time limit. An authentication error does not mend itself: it ends the check at once.
const UNREACHABLE = /^Browser extension is not connected\b/i;
const AUTH = /^Authentication error occurred\b/i;

/** Under WSL claude says Linux while Chrome on the same computer says Windows. */
export const isWsl = (env: Env = process.env, release: string = os.release(), platform: string = process.platform): boolean =>
  platform === "linux" && (!!env.WSL_DISTRO_NAME || /microsoft/i.test(release));

// Text from another program: no control or direction characters, and a length cap.
const clean = (v: unknown, n: number): string => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, "").trim().slice(0, n) : "");
const isoTime = (v: unknown): string => {
  if (typeof v !== "number" && typeof v !== "string") return "";
  const d = new Date(v); return Number.isFinite(d.getTime()) && d.getTime() > 0 ? d.toISOString() : "";
};

// The JSON array a text starts with (claude may add a sentence after it), else undefined.
function leadingArray(text: string): unknown {
  const s = text.trim(); if (s[0] !== "[") return undefined;
  let depth = 0, quoted = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quoted) { if (c === "\\") i++; else if (c === '"') quoted = false; }
    else if (c === '"') quoted = true;
    else if (c === "[" || c === "{") depth++;
    else if ((c === "]" || c === "}") && --depth === 0) { try { return JSON.parse(s.slice(0, i + 1)); } catch { return undefined; } }
  }
  return undefined;
}
const textsOf = (result: any): string[] =>
  (Array.isArray(result?.content) ? result.content : []).filter((c: any) => c && c.type === "text" && typeof c.text === "string").map((c: any) => c.text);
// The list in a tools/call result: structuredContent or a text item, an array or { browsers: [...] }. null: an error answer or a shape we do not know.
function listOf(result: any): unknown[] | null {
  if (!result || typeof result !== "object" || result.isError) return null;
  const texts = textsOf(result);
  const tries: unknown[] = [result.structuredContent];
  for (const t of texts) { try { tries.push(JSON.parse(t)); } catch { tries.push(leadingArray(t)); } }
  for (const v of tries) {
    const list = Array.isArray(v) ? v : v && typeof v === "object" && Array.isArray((v as any).browsers) ? (v as any).browsers : null;
    if (list) return list;
  }
  return texts.some((t) => /^No (Chrome )?browsers (are )?connected\b/i.test(t.trim())) ? [] : null;
}
// Copied field by field, so nothing else in claude's answer (the device id, "in use") can pass.
function browserOf(b: any, wsl: boolean, keyed: boolean): ChromeBrowser | null {
  if (!b || typeof b !== "object" || (typeof b.name !== "string" && typeof b.deviceId !== "string")) return null;
  // onThisComputer is claude's own answer about this computer (2.1.358 does not send it); isLocal only compares the operating system, so it can rule this computer out but not in,
  // and under WSL not even out
  const local = typeof b.onThisComputer === "boolean" ? b.onThisComputer : b.isLocal === false && !wsl ? false : null;
  const key = keyed ? { key: crypto.createHash("sha256").update(String(b.deviceId ?? b.name)).digest("hex").slice(0, 16) } : {};
  return { name: clean(b.name, 80), os: clean(b.osPlatform ?? b.os, 40), local, connectedAt: isoTime(b.connectedAt), ...key };
}

export function createChromeBrowsers(o: Options) {
  const env = o.env || process.env, limits = { ...LIMITS, ...o.limits };
  const find = o.find || findClaude, ownKey = o.ownKey || (() => false), log = o.log || (() => {});
  const spawn = o.spawn || ((program, args, opts) => cp.spawn(program, args, opts));
  const killTree = o.killTree || platformKill, wsl = o.wsl ?? isWsl(env);
  // Linux and macOS: claude leads a process group of its own (detached). Only call this while that id is surely still its: before claude is reaped, or directly at its exit event.
  const killGroup = (child: cp.ChildProcess): void => { if (process.platform !== "win32" && child.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* nothing left in it */ } };
  const procs = new Set<cp.ChildProcess>();      // every claude that has not exited yet
  const live = new Set<(state: ChromeState) => void>();      // one stopper per claude that runs
  const running = new Map<string, Promise<ChromeRow[]>>();
  let stopped = false;

  function start(bin: string, childEnv: Record<string, string>): cp.ChildProcess | null {
    const opts: cp.SpawnOptions = { cwd: o.cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" };
    if (process.platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
      // a .cmd needs cmd.exe: the path quoted and the fixed flag, nothing else. These characters could change what cmd.exe runs.
      if (/["%\r\n]/.test(bin)) return null;
      const cmd = path.join(env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"), line = '""' + bin + '" ' + FLAG + '"';
      return spawn(cmd, ["/d", "/s", "/c", line], { ...opts, windowsVerbatimArguments: true });
    }
    return spawn(bin, [FLAG], opts);
  }

  // One claude, one question. Never rejects.
  function ask(bin: string, dir: string | null, keyed: boolean): Promise<{ state: ChromeState; browsers: ChromeBrowser[] }> {
    return new Promise((resolve) => {
      const failed = (state: ChromeState) => ({ state, browsers: [] as ChromeBrowser[] });
      const childEnv = cleanEnv(env); if (dir) childEnv.CLAUDE_CONFIG_DIR = dir;
      let child: cp.ChildProcess | null;
      try { child = start(bin, childEnv); } catch { child = null; }
      if (!child) return resolve(failed("unsupported"));
      let done = false, out = "", bytes = 0, step = 1, exited = false, retried = 0;
      const left = () => new Promise<void>((res) => { if (exited) return res(); const t = setTimeout(res, limits.exitMs); child.once("exit", () => { clearTimeout(t); res(); }); });
      // waits for the exit too: a process already killed (stop()) is done for killTree before it is collected
      const kill = async () => { if (child.pid && !exited) { await killTree(child.pid, { env }).catch(() => false); try { child.kill("SIGKILL"); } catch { /* gone */ } await left(); } };
      const send = (m: object) => { try { child.stdin!.write(JSON.stringify({ jsonrpc: "2.0", ...m }) + "\n"); } catch { /* closed: the exit or the timeout answers */ } };
      // graceful: claude answered, so it gets its input closed and a moment to leave by itself
      const end = async (r: { state: ChromeState; browsers: ChromeBrowser[] }, graceful = false) => {
        if (done) return; done = true; clearTimeout(timer); live.delete(stopper);
        if (graceful && !exited) {
          try { child.stdin!.end(); } catch { /* closed */ }
          await left();
        }
        await kill();
        // a helper can still hold the other end: let go of the pipes
        for (const s of [child.stdin, child.stdout, child.stderr]) s?.destroy();
        resolve(r);
      };
      const stopper = (state: ChromeState) => { end(failed(state)); };
      const timer = setTimeout(() => stopper(retried ? "unreachable" : "timeout"), limits.ms);
      const call = () => send({ id: step, method: "tools/call", params: { name: TOOL, arguments: {} } });
      live.add(stopper);
      if (child.pid) procs.add(child);
      const line = (text: string) => {
        if (!text.trim()) return;
        let m: any; try { m = JSON.parse(text); } catch { return stopper("unsupported"); }
        if (!m || typeof m !== "object" || m.method || m.id !== step) return;      // a notification or a request of claude's own
        if (step === 1) {
          if (!m.result || typeof m.result !== "object") return stopper("unsupported");      // no proper hello: nothing more is sent, an older claude might take it for a prompt
          step = 2;
          send({ method: "notifications/initialized" });
          return call();
        }
        if (textsOf(m.result).some((t) => AUTH.test(t.trim()))) return void end(failed("auth"), true);
        if (textsOf(m.result).some((t) => UNREACHABLE.test(t.trim()))) {
          if (retried >= limits.retries) return void end(failed("unreachable"), true);
          retried++; step++;
          return void setTimeout(() => { if (!done) call(); }, limits.retryMs);
        }
        const list = listOf(m.result); if (!list) return stopper("unsupported");
        const browsers = list.slice(0, limits.browsers).map((b) => browserOf(b, wsl, keyed));
        if (browsers.some((b) => !b)) return stopper("unsupported");
        end({ state: browsers.length ? "ok" : "none", browsers: browsers as ChromeBrowser[] }, true);
      };
      child.on("error", (e: NodeJS.ErrnoException) => { exited = !child.pid; stopper(e && e.code === "ENOENT" ? "not_installed" : "unsupported"); });
      child.on("exit", () => {
        exited = true; procs.delete(child); killGroup(child);
        // "close" waits for every holder of the output, a helper too: give what claude wrote a moment to be read, then settle
        if (!done) setTimeout(() => stopper("unsupported"), limits.drainMs);
      });
      child.on("close", () => stopper("unsupported"));      // gone without an answer
      child.stdin!.on("error", () => { /* EPIPE: the close above answers */ });
      child.stderr!.on("data", () => { /* drained and dropped */ });
      child.stdout!.setEncoding("utf8");
      child.stdout!.on("data", (d: string) => {
        if (done) return;
        bytes += Buffer.byteLength(d); if (bytes > limits.bytes) return stopper("unsupported");
        out += d;
        for (let i; !done && (i = out.indexOf("\n")) >= 0;) { const l = out.slice(0, i); out = out.slice(i + 1); line(l); }
      });
      send({ id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "byx", version: "1" } } });
    });
  }

  async function one(a: Account, bin: () => string | null, keyed: boolean): Promise<ChromeRow> {
    const none = (state: ChromeState): ChromeRow => ({ id: a.id, state, browsers: [] });
    try {
      const dir = o.dirOf(a.id) || null;
      if (a.route || ownKey(dir)) return none("skipped");
      if (a.signedIn !== true) return none("signed_out");
      const program = bin(); if (!program) return none("not_installed");
      if (stopped) return none("unsupported");
      const r = await ask(program, dir, keyed);
      log("chrome browsers: " + a.id + " " + r.state);
      return { id: a.id, ...r };
    } catch { return none("unsupported"); }
  }

  async function run(rows: Account[], keyed: boolean): Promise<ChromeRow[]> {
    const out: ChromeRow[] = new Array(rows.length);
    let found: string | null | undefined, next = 0;
    const bin = () => (found === undefined ? (found = find(env)) : found);
    await Promise.all(Array.from({ length: Math.min(limits.atOnce, rows.length) }, async () => {
      while (next < rows.length) { const n = next++; out[n] = await one(rows[n]!, bin, keyed); }
    }));
    return out;
  }

  return {
    // Callers share a running check only while it asks the same accounts, so one that comes after an account was added or signed in gets an answer for it.
    async check(id?: string): Promise<ChromeRow[]> {
      const rows = o.accounts().filter((a) => a.kind === "claude" && (id === undefined || a.id === id));
      const list = JSON.stringify([id !== undefined, rows.map((a) => [a.id, a.signedIn === true, !!a.route, o.dirOf(a.id) || ""])]);
      let mine = running.get(list);
      if (!mine) {
        stopped = false;
        const started: Promise<ChromeRow[]> = run(rows, id !== undefined).finally(() => { if (running.get(list) === started) running.delete(list); });
        running.set(list, (mine = started));
      }
      return mine;
    },
    // Also at process exit, where nothing asynchronous runs any more: the groups are killed here and now (there is nothing for claude to save).
    stop(): void {
      stopped = true;
      for (const c of procs) killGroup(c);
      for (const s of [...live]) s("unsupported");
    },
  };
}
