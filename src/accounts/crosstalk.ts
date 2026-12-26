// Settings > Crosstalk: install, update and remove the Crosstalk plugin (github.com/svumo/claude-crosstalk) in each Claude account, with the official `claude plugin`
// commands, and nothing else. Nothing runs unless a method is called (a press); no prompt is ever sent; a question the CLI would ask is never answered for the person.
// Each command runs without a terminal, in the account's folder, from Byx's data folder, with the environment a terminal gets. The usage guard is in crosstalk-guard.ts.
//   createCrosstalk({ accounts, dirOf, cwd, ... }) -> { view(), check(), install(id), update(id), remove(id), guard(id, on), stop() }
import cp from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanEnv } from "../terminals/env.ts";
import { findClaude } from "../terminals/agents/claude.ts";
import { killTree as platformKill } from "../platform/index.ts";
import type { Env } from "../platform/types.ts";
import { FIRST_SETUP, envStop, firstSetup, guardOf, perAccount, profileOf, readSetup, sharedDir, writeGuard, type Guard } from "./crosstalk-guard.ts";

export type CrosstalkState = "unchecked" | "not_installed" | "installed" | "other_copy" | "signed_out" | "no_claude" | "timeout" | "unsupported" | "unknown";
export interface CrosstalkRow { id: string; label: string; billed: boolean; state: CrosstalkState; version: string; enabled: boolean; guard: Guard | null }
interface Account { id: string; kind: string; label?: string; signedIn?: boolean | null; route?: unknown; ownAccess?: boolean }
interface Limits { statusMs: number; changeMs: number; bytes: number; atOnce: number }
export interface Options {
  accounts: () => Account[];
  /** the account's folder as a terminal gets it, "" or null for the default login */
  dirOf: (id: string) => string | null | undefined;
  ownKey?: (dir: string | null) => boolean;
  cwd: string;
  env?: Env;
  home?: string;
  find?: (env: Env) => string | null;
  spawn?: (program: string, args: string[], opts: cp.SpawnOptions) => cp.ChildProcess;
  killTree?: (pid: number, o?: { env?: Env }) => Promise<boolean>;
  limits?: Partial<Limits>;
  log?: (line: string) => void;
}

const PLUGIN = "crosstalk@claude-crosstalk";
const STATUS = ["plugin", "list", "--json"];
const COMMANDS = {
  install: [["plugin", "install", "crosstalk", "--marketplace", "svumo/claude-crosstalk", "--scope", "user"]],
  update: [["plugin", "marketplace", "update", "claude-crosstalk"], ["plugin", "update", PLUGIN, "--scope", "user"]],
  remove: [["plugin", "uninstall", PLUGIN, "--scope", "user", "--keep-data"]],
};
export const LIMITS: Limits = { statusMs: 25000, changeMs: 120000, bytes: 256 * 1024, atOnce: 4 };

// Text from another program: no control or direction characters, and a length cap.
const clean = (v: unknown, n: number): string => (typeof v === "string" ? v.replace(/\u001b\[[0-9;]*m/g, "").replace(/[\u0000-\u001f\u007f-\u009f\u200e\u200f\u2028-\u202e\u2066-\u2069]/g, " ").replace(/ +/g, " ").trim().slice(0, n) : "");
const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
interface Ran { ok: boolean; timedOut: boolean; out: string; err: string }
type Found = { state: CrosstalkState; version: string; enabled: boolean };
const found = (state: CrosstalkState, version = "", enabled = false): Found => ({ state, version, enabled });

// `claude plugin list --json`: [{ id: "name@marketplace", version, scope, enabled }]
function readList(r: Ran): Found {
  if (r.timedOut) return found("timeout");
  if (!r.ok) return found(/unknown (command|option)/i.test(r.err) ? "unsupported" : "unknown");
  let list: any; try { list = JSON.parse(r.out); } catch { return found("unknown"); }
  if (!Array.isArray(list)) return found("unknown");
  const copies = list.filter((p) => p && typeof p.id === "string" && p.id.split("@")[0] === "crosstalk");
  const mine = copies.find((p) => p.id === PLUGIN && (p.scope === undefined || p.scope === "user"));
  if (mine) return found("installed", clean(mine.version, 20), mine.enabled !== false);
  return copies.length ? found("other_copy", clean(copies[0].version, 20), copies[0].enabled !== false) : found("not_installed");
}

export function createCrosstalk(o: Options) {
  const env = o.env || process.env, home = o.home || os.homedir(), limits = { ...LIMITS, ...o.limits };
  const find = o.find || findClaude, ownKey = o.ownKey || (() => false), log = o.log || (() => {});
  const spawn = o.spawn || ((program, args, opts) => cp.spawn(program, args, opts));
  const killTree = o.killTree || platformKill;
  const killGroup = (child: cp.ChildProcess): void => { if (process.platform !== "win32" && child.pid) try { process.kill(-child.pid, "SIGKILL"); } catch { /* nothing left in it */ } };
  const live = new Map<cp.ChildProcess, () => void>();
  const last = new Map<string, Found>();      // the last check, in memory
  const guards = new Map<string, Guard>();
  // "new": the guard is as Byx starts it (or will); "yours": somebody else's setting, which Byx has not touched; "": a switch was used
  let setupKind: "new" | "yours" | "" = "", wroteFirst = false, switched = false;
  let checkedAt = 0, changing = false, checking: Promise<void> | null = null, stopped = false;

  const accounts = () => o.accounts().filter((a) => a.kind === "claude" || (a.kind === "api" && !!o.dirOf(a.id)));
  const dirOf = (a: Account) => o.dirOf(a.id) || "";
  const billed = (a: Account) => { try { return a.kind === "api" || !!a.route || !!a.ownAccess || ownKey(dirOf(a) || null); } catch { return false; } };

  function start(bin: string, args: string[], childEnv: Record<string, string>): cp.ChildProcess | null {
    const opts: cp.SpawnOptions = { cwd: o.cwd, env: childEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: process.platform !== "win32" };
    if (process.platform === "win32" && /\.(cmd|bat)$/i.test(bin)) {
      // a .cmd needs cmd.exe: the path quoted and fixed arguments, nothing else. These characters could change what cmd.exe runs.
      if (/["%\r\n]/.test(bin)) return null;
      const cmd = path.join(env.SystemRoot || "C:\\Windows", "System32", "cmd.exe"), line = '""' + bin + '" ' + args.join(" ") + '"';
      return spawn(cmd, ["/d", "/s", "/c", line], { ...opts, windowsVerbatimArguments: true });
    }
    return spawn(bin, args, opts);
  }

  // One command. Never rejects.
  function run(bin: string, dir: string, args: string[], ms: number): Promise<Ran> {
    return new Promise((resolve) => {
      const childEnv = cleanEnv(env); if (dir) childEnv.CLAUDE_CONFIG_DIR = dir;
      childEnv.GIT_TERMINAL_PROMPT = "0";
      let child: cp.ChildProcess | null = null;
      try { if (!stopped) child = start(bin, args, childEnv); } catch { child = null; }
      if (!child) return resolve({ ok: false, timedOut: false, out: "", err: "claude could not be started" });
      let out = "", err = "", done = false;
      const end = (ok: boolean, timedOut = false) => {
        if (done) return; done = true; clearTimeout(timer); live.delete(child!);
        const finish = () => { child!.stdout?.destroy(); child!.stderr?.destroy(); resolve({ ok, timedOut, out, err }); };
        if (child!.exitCode === null && child!.signalCode === null && child!.pid) killTree(child!.pid, { env }).catch(() => false).then(() => { killGroup(child!); finish(); });
        else { killGroup(child!); finish(); }
      };
      const timer = setTimeout(() => end(false, true), ms);
      live.set(child, () => end(false));
      const take = (which: "out" | "err") => (d: Buffer) => {
        if (which === "out") out += d; else err += d;
        if (out.length + err.length > limits.bytes) end(false);
      };
      child.stdout!.on("data", take("out")); child.stderr!.on("data", take("err"));
      child.on("error", () => end(false));
      child.on("exit", (code) => { setTimeout(() => end(code === 0), 500); });      // a helper can hold the pipes open
      child.on("close", (code) => end(code === 0));
    });
  }

  // Why nothing is started for an account, or null
  function blocked(a: Account, bin: string | null): CrosstalkState | null {
    if (!billed(a) && a.signedIn !== true) return "signed_out";
    return bin ? null : "no_claude";
  }
  const statusOf = async (a: Account, bin: string) => readList(await run(bin, dirOf(a), STATUS, limits.statusMs));

  function readGuards(): void {
    const folder = sharedDir(env, home), read = readSetup(folder), all = accounts();
    setupKind = switched ? "" : wroteFirst || read.text === FIRST_SETUP || !fs.existsSync(folder) ? "new" : "yours";
    const names = new Map(all.map((a) => [a.id, profileOf(dirOf(a), read.setup, env, home)]));
    guards.clear();
    for (const a of all) {
      const s = last.get(a.id);
      if (!s || s.state !== "installed") continue;
      const g = guardOf(read, names.get(a.id)!, s.version, env);
      if (g.scope === "account" && !g.locked && all.some((b) => b.id !== a.id && names.get(b.id) === names.get(a.id))) g.locked = "shared_name";
      guards.set(a.id, g);
    }
  }

  const rowOf = (a: Account): CrosstalkRow => ({ id: a.id, label: a.label || a.id, billed: billed(a), ...(last.get(a.id) || found("unchecked")), guard: guards.get(a.id) || null });
  const view = () => ({ accounts: accounts().map(rowOf), checkedAt, folder: sharedDir(env, home), setup: setupKind, envStop: envStop(env) });

  async function checkAll(): Promise<void> {
    stopped = false;
    const rows = accounts(), bin = find(env);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limits.atOnce, rows.length) }, async () => {
      while (next < rows.length) {
        const a = rows[next++]!, why = blocked(a, bin);
        last.set(a.id, why ? found(why) : await statusOf(a, bin!));
      }
    }));
    checkedAt = Date.now();
    readGuards();
  }

  function accountOf(id: string): Account {
    const a = accounts().find((x) => x.id === id);
    if (!a) throw fail("unknown", "unknown account");
    return a;
  }

  async function change(op: "install" | "update" | "remove", id: string): Promise<{ id: string; ok: boolean; error?: string }> {
    const a = accountOf(id);
    if (changing) throw fail("busy", "Another Crosstalk change is still running. Try again when it has finished.");
    changing = true; stopped = false;
    try {
      const bin = find(env), why = blocked(a, bin);
      if (why) { last.set(id, found(why)); return { id, ok: false, error: why === "signed_out" ? "Sign in to this account first." : "Claude Code was not found." }; }
      // another copy, or one for a single project, is left alone
      if (op !== "install") {
        const before = await statusOf(a, bin!);
        if (before.state !== "installed") { last.set(id, before); readGuards(); return { id, ok: false, error: "Crosstalk from Byx's source is not installed in this account." }; }
      }
      const first = op === "install" ? firstSetup(sharedDir(env, home)) : null;
      if (first) wroteFirst = true;
      let ran: Ran = { ok: true, timedOut: false, out: "", err: "" };
      for (const args of COMMANDS[op]) { ran = await run(bin!, dirOf(a), args, limits.changeMs); if (!ran.ok) break; }
      const after = await statusOf(a, bin!);      // what it says now, whatever the exit code suggested
      last.set(id, after);
      if (first && !ran.ok && !ran.timedOut && after.state === "not_installed") first.takeBack() && (wroteFirst = false);
      readGuards();
      const done = op === "remove" ? after.state === "not_installed" : after.state === "installed";
      const ok = ran.ok && done;
      log("crosstalk " + op + ": " + id + " " + (ok ? "ok" : "failed, " + after.state));
      if (ok) return { id, ok };
      return { id, ok, error: ran.timedOut ? "claude did not finish in time. Check again to see what is there." : clean(ran.err || ran.out, 300) || "The change could not be confirmed. Check again." };
    } finally { changing = false; }
  }

  return {
    view,
    async check() {
      checking ||= checkAll().finally(() => { checking = null; });
      await checking;
      return view();
    },
    install: (id: string) => change("install", id),
    update: (id: string) => change("update", id),
    remove: (id: string) => change("remove", id),
    guard(id: string, on: boolean): { id: string; ok: boolean } {
      accountOf(id);
      if (changing) throw fail("busy", "Another Crosstalk change is still running. Try again when it has finished.");
      const s = last.get(id);
      if (!s || s.state !== "installed") throw fail("not_installed", "Check again first: Crosstalk is not known to be installed in this account.");
      if (!perAccount(s.version)) throw fail("older", "This version of Crosstalk has one guard setting for all accounts. Update it first.");
      readGuards();      // names and locks as they are now
      const g = guards.get(id)!;
      if (g.locked === "env") throw fail("env", "CLAUDE_CROSSTALK_USAGE_STOP is set for Byx, and it wins over the switch.");
      if (g.locked === "shared_name") throw fail("shared_name", "Another account has the same Crosstalk name, so one switch would change both.");
      const folder = sharedDir(env, home);
      writeGuard(folder, profileOf(dirOf(accountOf(id)), readSetup(folder).setup, env, home), on);
      switched = true;
      readGuards();
      return { id, ok: true };
    },
    // also at process exit: the groups are killed here and now
    stop(): void {
      stopped = true;
      for (const [child, end] of [...live]) { killGroup(child); end(); }
    },
  };
}
