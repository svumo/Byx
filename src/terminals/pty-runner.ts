// The process side of a terminal: start the program in a pseudo-terminal, keep its output (a ring buffer for a reload to catch up, and the headless screen the chat
// reads dialogs from), resize it, type into it and stop it. Everything that touches the PTY goes through here, so another backend can take node-pty's place.
// Stopping: node-pty's kill() (on Linux a SIGHUP to the first process only), then what is left of the PTY's session and process group, so a background job or an
// MCP server does not outlive it (src/platform killPtyGroup; nothing more on Windows, where ConPTY closes the whole tree). A test that brings its own pty (fake pids) gets no
// group kill unless it passes killPtyGroup too: a fake pid must never be signalled for real.
import { createRequire } from "node:module";
import * as PLAT from "../platform/index.ts";
import SCREEN from "../../v2/screen.js";
import { fail } from "./text.ts";
import type { Msg, Pty, PtyLib, Screen, Term } from "./types.ts";

export const MAX_BUF = 256 * 1024;
const req = createRequire(import.meta.url);

export interface PtyRunnerOpts {
  /** a test's fake node-pty */
  pty?: PtyLib | null;
  killPtyGroup?: ((pid: number) => Promise<unknown>) | null;
  /** a test's fake screen emulator */
  screen?: ((cols: number, rows: number) => Screen) | null;
  notify: (t: Term, msg: Msg) => void;
  /** node-pty on Windows: the pid shows up a moment after spawn (status.ts syncPid) */
  syncPid: (t: Term) => boolean;
  /** the process ended (or was stopped): the core's cleanup, after the screen is gone */
  exited: (t: Term, e: { exitCode?: number | null } | undefined) => void;
}

export function createPtyRunner(o: PtyRunnerOpts) {
  let ptyLib: PtyLib | null = o.pty || null;
  const killPtyGroup = o.killPtyGroup || (o.pty ? null : PLAT.killPtyGroup);
  /** null when node-pty is there, else what to tell the person */
  function load(): string | null {
    try { if (!ptyLib) ptyLib = req("@lydell/node-pty") as PtyLib; } catch (e) { return "terminal support is not installed (npm i @lydell/node-pty): " + (e as Error).message; }
    return null;
  }
  function start(t: Term, file: string, args: string[], { cwd, env, label }: { cwd: string; env: Record<string, string>; label: string }): Pty {
    let p: Pty;
    try { p = ptyLib!.spawn(file, args, { name: "xterm-256color", cols: 120, rows: 36, cwd, env }); } catch (e) { t.status = "stopped"; throw fail("could not start " + label + ": " + (e as Error).message); }
    t.p = p; t.pid = p.pid > 0 ? p.pid : null;      // Windows: 0 at first, resolved by syncPid() in the next ticks
    if (!t.pid) { let n = 0; const retry = () => { if (t.p !== p) return; if (o.syncPid(t) || p.pid > 0 || ++n > 50) return; setTimeout(retry, 50); }; setTimeout(retry, 50); }
    if (t.screen) t.screen.dispose(); t.screen = (o.screen || SCREEN.createScreen)(120, 36); t.cols = 120; t.rows = 36;      // same size as the PTY above; resize() keeps them equal
    p.onData((d) => { if (t.screen) t.screen.write(d); t.lastOutAt = Date.now(); t.outTotal = (t.outTotal || 0) + d.length; t.buf += d; if (t.buf.length > MAX_BUF) t.buf = t.buf.slice(t.buf.length - MAX_BUF); o.notify(t, { type: "out", data: d }); });
    p.onExit((e) => {
      if (t.p !== p) return;      // a stale exit from an earlier process of this terminal must not clobber the new one
      if (t.screen) { t.screen.dispose(); t.screen = null; }
      o.exited(t, e);
    });
    return p;
  }
  function stop(t: Term): void {
    const p = t.p!, pid = p.pid; t.killed = true;
    try { p.kill(); } catch {}
    if (killPtyGroup && Number.isInteger(pid) && pid > 0) Promise.resolve().then(() => killPtyGroup(pid)).catch(() => {});
  }
  function resize(t: Term, cols: number, rows: number): void { if (t.p) { try { t.p.resize(cols, rows); t.cols = cols; t.rows = rows; if (t.screen) t.screen.resize(cols, rows); } catch {} } }
  return { load, start, stop, resize };
}
