// Settings > Crosstalk: install, update and remove the Crosstalk plugin (github.com/svumo/claude-crosstalk) in each Claude account, with the official `claude plugin`
// commands, and nothing else. Nothing runs unless a method is called (a press); no prompt is ever sent; a question the CLI would ask is never answered for the person.
// An install, update or remove is started (start) and runs on; the page reads how it went from view(), so no request has to stay open for minutes.
// Each command runs without a terminal, in the account's folder, from Byx's data folder, with the environment a terminal gets. The usage guard is in crosstalk-guard.ts.
//   createCrosstalk({ accounts, dirOf, cwd, ... }) -> { view(), check(), start(op, id), install(id), update(id), remove(id), guard(id, on), stop() }
import cp from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { cleanEnv } from "../terminals/env.ts";
import { findClaude } from "../terminals/agents/claude.ts";
import { killTree as platformKill } from "../platform/index.ts";
import type { Env } from "../platform/types.ts";
import { FIRST_SETUP, firstSetup, guardOf, perAccount, profileOf, readSetup, sharedDir, writeGuard, type Guard } from "./crosstalk-guard.ts";

export type CrosstalkState = "unchecked" | "not_installed" | "installed" | "other_copy" | "signed_out" | "no_claude" | "timeout" | "unsupported" | "unknown";
export type CrosstalkOp = "install" | "update" | "remove";
/** The last install, update or remove of an account. already: it was there, nothing was run. */
export interface CrosstalkChange { seq: number; op: CrosstalkOp; running: boolean; ok: boolean; error: string; already: boolean }
export interface CrosstalkRow { id: string; label: string; billed: boolean; state: CrosstalkState; version: string; enabled: boolean; guard: Guard | null; change: CrosstalkChange | null }
type Outcome = { ok: boolean; error?: string; already?: boolean };
interface Account { id: string; kind: string; label?: string; signedIn?: boolean | null; route?: unknown; ownAccess?: boolean }
interface Limits { statusMs: number; changeMs: number; keepMs: number; bytes: number; atOnce: number }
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
export const LIMITS: Limits = { statusMs: 25000, changeMs: 120000, keepMs: 10000, bytes: 256 * 1024, atOnce: 4 };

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
  const jobs = new Map<string, CrosstalkChange>();
  const ended = new Map<string, number>();      // account -> when its last change ended
  const replaced = new Set<string>();      // accounts checked since their last change ended: its result goes once keepMs has passed
  const stamps = new Map<string, number>();      // how many times a change of the account started or ended
  const stamp = (id: string): void => { stamps.set(id, (stamps.get(id) || 0) + 1); };
  const ownStop = new Map<string, number>();      // profile -> the percentage the switch replaced with 0, put back when it is turned on again (until Byx restarts)
  let seq = Date.now();      // tells one change from another, also across a restart
  // "new" only while setup.json is exactly what Byx writes on a first setup: nothing more can be known after a restart
  let setupKind: "new" | "" = "";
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
        else finish();
      };
      const timer = setTimeout(() => end(false, true), ms);
      live.set(child, () => end(false));
      const take = (which: "out" | "err") => (d: Buffer) => {
        if (which === "out") out += d; else err += d;
        if (out.length + err.length > limits.bytes) end(false);
      };
      child.stdout!.on("data", take("out")); child.stderr!.on("data", take("err"));
      child.on("error", () => end(false));
      child.on("exit", (code) => { killGroup(child!); setTimeout(() => end(code === 0), 500); });      // a helper can hold the pipes open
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
    const read = readSetup(sharedDir(env, home)), all = accounts();
    setupKind = read.text === FIRST_SETUP ? "new" : "";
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

  const rowOf = (a: Account): CrosstalkRow => ({ id: a.id, label: a.label || a.id, billed: billed(a), ...(last.get(a.id) || found("unchecked")), guard: guards.get(a.id) || null, change: jobs.get(a.id) || null });
  const dropOld = (): void => { for (const id of replaced) if (Date.now() - (ended.get(id) || 0) >= limits.keepMs) { jobs.delete(id); replaced.delete(id); } };
  const view = () => { dropOld(); return viewNow(); };
  const viewNow = () => ({ accounts: accounts().map(rowOf), checkedAt, folder: sharedDir(env, home), setup: setupKind });

  async function checkAll(): Promise<void> {
    stopped = false;
    // a new check replaces what was said before, but the page that started a change may still have to read how it went
    for (const [id, job] of jobs) if (!job.running) replaced.add(id);
    dropOld();
    const rows = accounts(), bin = find(env);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(limits.atOnce, rows.length) }, async () => {
      while (next < rows.length) {
        const a = rows[next++]!, why = blocked(a, bin), at = stamps.get(a.id);
        const now = why ? found(why) : await statusOf(a, bin!);
        if (stamps.get(a.id) === at) last.set(a.id, now);      // a change started or ended meanwhile: what it read is newer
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

  async function act(op: CrosstalkOp, a: Account): Promise<Outcome> {
    const bin = find(env), why = blocked(a, bin);
    if (why) { last.set(a.id, found(why)); return { ok: false, error: why === "signed_out" ? "Sign in to this account first." : "Claude Code was not found." }; }
    // what is there now, not at the last check: another copy, or one for a single project, is left alone
    const before = await statusOf(a, bin!);
    const wanted = op === "install" ? "not_installed" : "installed";
    if (before.state !== wanted) {
      last.set(a.id, before); readGuards();
      if (op !== "install") return { ok: false, error: before.state === "not_installed" || before.state === "other_copy" ? "Crosstalk from Byx's source is not installed in this account." : "Byx could not read what is in this account, so nothing was changed. Check again." };
      if (before.state === "installed") return { ok: true, already: true };
      return { ok: false, error: before.state === "other_copy" ? "Another copy of Crosstalk is installed in this account. It was left alone." : "Byx could not read what is in this account, so nothing was installed. Check again." };
    }
    const folder = sharedDir(env, home);
    const first = op === "install" ? firstSetup(folder) : null;
    let ran: Ran = { ok: true, timedOut: false, out: "", err: "" };
    for (const args of COMMANDS[op]) { ran = await run(bin!, dirOf(a), args, limits.changeMs); if (!ran.ok) break; }
    const after = await statusOf(a, bin!);      // what it says now, whatever the exit code suggested
    last.set(a.id, after);
    if (first && !ran.ok && !ran.timedOut && after.state === "not_installed") first.takeBack();
    readGuards();
    // a removed user copy can leave one for a single project behind, which the list then shows
    const done = op === "remove" ? after.state === "not_installed" || after.state === "other_copy" : after.state === "installed";
    // The list decides for an install or remove, whatever the exit code said. It cannot show whether an update happened, so there the exit code counts too.
    const ok = done && (op !== "update" || ran.ok);
    const left = op === "install" && !!first && !ok && fs.existsSync(path.join(folder, "setup.json"));      // written before this install and not taken back
    log("crosstalk " + op + ": " + a.id + " " + (ok ? "ok" : "failed, " + after.state));
    if (ok) return { ok };
    const error = ran.timedOut ? "claude did not finish in time. Check again to see what is there." : (!ran.ok && clean(ran.err || ran.out, 300)) || "The change could not be confirmed. Check again.";
    return { ok, error: error + (left ? " Crosstalk's settings folder was made and left in place, with Stop near limit off." : "") };
  }

  async function follow(a: Account, job: CrosstalkChange): Promise<Outcome & { id: string }> {
    try {
      const res = await act(job.op, a);
      Object.assign(job, res);
      return { id: a.id, ...res };
    } catch (e) {
      job.error = "The change could not be confirmed. Check again.";
      throw e;
    } finally { job.running = false; changing = false; ended.set(a.id, Date.now()); stamp(a.id); }
  }

  // Throws at once for an unknown account or a running change. done: how it went; view() tells the same.
  function begin(op: CrosstalkOp, id: string) {
    const a = accountOf(id);
    if (changing) throw fail("busy", "Another Crosstalk change is still running. Try again when it has finished.");
    changing = true; stopped = false; stamp(id);
    const job: CrosstalkChange = { seq: ++seq, op, running: true, ok: false, error: "", already: false };
    jobs.set(id, job); replaced.delete(id);
    return { seq: job.seq, done: follow(a, job) };
  }

  return {
    view,
    async check() {
      checking ||= checkAll().finally(() => { checking = null; });
      await checking;
      const v = view();
      return { ...v, accounts: v.accounts.map((a) => (a.change && !a.change.running ? { ...a, change: null } : a)) };      // the one who pressed Check again sees the row, not an older result
    },
    start: begin,
    install: async (id: string) => begin("install", id).done,
    update: async (id: string) => begin("update", id).done,
    remove: async (id: string) => begin("remove", id).done,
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
      const profile = profileOf(dirOf(accountOf(id)), readSetup(folder).setup, env, home);
      const was = writeGuard(folder, profile, on, ownStop.get(profile));
      if (replaced.delete(id)) jobs.delete(id);      // the row was checked since: no older result beside the switch
      if (on) ownStop.delete(profile); else if (was) ownStop.set(profile, was);
      readGuards();
      return { id, ok: true };
    },
    // also at process exit: the groups are killed here and now
    stop(): void {
      stopped = true;
      for (const [child, end] of [...live]) { if (child.exitCode === null && child.signalCode === null) killGroup(child); end(); }
    },
  };
}
