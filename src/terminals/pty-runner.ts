// The process side of a terminal: start the program in a pseudo-terminal, keep its output (a ring buffer for a reload to catch up, and the headless screen the chat
// reads dialogs from), resize it, type into it and stop it. Everything that touches the PTY goes through here, so another backend can take node-pty's place.
// Stopping: node-pty's kill() (on Linux a SIGHUP to the first process only), then what is left of the PTY's session and process group, so a background job or an
// MCP server does not outlive it (src/platform killPtyGroup; nothing more on Windows, where ConPTY closes the whole tree). A test that brings its own pty (fake pids) gets no
// group kill unless it passes killPtyGroup too: a fake pid must never be signalled for real. detach() without tmux (Byx exiting) also sends the group its signals
// synchronously (killPtyGroupSync), since no promise runs after process.exit.
// With the tmux backend (tmux.ts) the agent runs in a tmux session and the PTY here is a tmux client attached to it: pid is the agent's (the pane), stop() ends the
// session and the agent's process group, detach() only lets go of it (Byx stopping or restarting), and reattach() picks a running one up again after a restart.
// Windows: the ConPTY (src/platform conptyMode) is Windows' own from build 26100, else node-pty's conpty.dll, whose start-up query the engine answers (conpty.ts).
import { createRequire } from "node:module";
import MASK from "../../server/credential-mask.js";
import * as PLAT from "../platform/index.ts";
import SCREEN from "../../v2/screen.js";
import { fail } from "./text.ts";
import { createDaAnswer } from "./conpty.ts";
import type { ConptyMode } from "../platform/types.ts";
import type { Msg, Pty, PtyLib, Screen, Term } from "./types.ts";
import type { Pane, Tmux } from "./tmux.ts";

export const MAX_BUF = 256 * 1024;
// The ring buffer is cut back to MAX_BUF only once it is this much over: cutting copies the whole 256 KB string, and doing that on every chunk of a busy terminal
// was the single biggest piece of the server's own time in the load test (scripts/load-test.js). A reload so gets between 256 and 320 KB to catch up from.
export const BUF_SLACK = 64 * 1024;
const req = createRequire(import.meta.url);

export interface PtyRunnerOpts {
  /** a test's fake node-pty */
  pty?: PtyLib | null;
  killPtyGroup?: ((pid: number) => Promise<unknown>) | null;
  /** the exit path's group kill (synchronous: process.exit runs no promise); like killPtyGroup, a test pty gets none unless it passes its own */
  killPtyGroupSync?: ((pid: number) => unknown) | null;
  /** a test's fake screen emulator */
  screen?: ((cols: number, rows: number) => Screen) | null;
  notify: (t: Term, msg: Msg) => void;
  /** node-pty on Windows: the pid shows up a moment after spawn (status.ts syncPid) */
  syncPid: (t: Term) => boolean;
  /** the process ended (or was stopped): the core's cleanup, after the screen is gone */
  exited: (t: Term, e: { exitCode?: number | null } | undefined) => void;
  /** the tmux backend, or null: node-pty runs the program itself */
  tmux?: Tmux | null;
  /** Windows: which ConPTY to start terminals with (src/platform conptyMode); null elsewhere. Default: the platform's, none with a test's own pty */
  conpty?: ConptyMode | null;
  log?: (s: string) => void;
  /** a test's process.platform name (the Windows release after a natural exit) */
  platform?: string | null;
}

export function createPtyRunner(o: PtyRunnerOpts) {
  let ptyLib: PtyLib | null = o.pty || null;
  const killPtyGroup = o.killPtyGroup || (o.pty ? null : PLAT.killPtyGroup);
  const killPtyGroupSync = o.killPtyGroupSync || (o.pty ? null : PLAT.killPtyGroupSync);
  /** null when node-pty is there, else what to tell the person */
  function load(): string | null {
    try { if (!ptyLib) ptyLib = req("@lydell/node-pty") as PtyLib; } catch (e) { return "terminal support is not installed (npm i @lydell/node-pty): " + (e as Error).message; }
    return null;
  }
  const tmux = o.tmux || null;
  const conpty = o.conpty !== undefined ? o.conpty : (o.pty ? null : PLAT.conptyMode());
  const win = (o.platform || PLAT.name) === "win32";
  // secretEnv: Library > Credentials' values for this one process (src/terminals/index.ts launch). With node-pty they are merged into the spawn's environment only here;
  // with tmux they go to the pane over a one-time local socket (tmux.ts start), never into the launch file, the tmux command line or tmux's environment.
  function start(t: Term, file: string, args: string[], { cwd, env, label, secretEnv }: { cwd: string; env: Record<string, string>; label: string; secretEnv?: Record<string, string> }): Pty {
    let p: Pty, dll = !tmux && conpty === "dll";
    const secret = secretEnv && Object.keys(secretEnv).length ? secretEnv : null;
    try {
      if (tmux) { const pane = tmux.start(t.id, t.sid, file, args, { cwd, env, cols: 120, rows: 36, ...(secret ? { secretEnv: secret } : {}) }); p = tmux.attach(ptyLib!, pane, { cols: 120, rows: 36 }); }
      else {
        const spawn = (dll: boolean | null) => ptyLib!.spawn(file, args, { name: "xterm-256color", cols: 120, rows: 36, cwd, env: secret ? { ...env, ...secret } : env, ...(dll === null ? {} : { useConptyDll: dll }) });
        // the DLL starts OpenConsole.exe from node-pty's folder; where that is blocked (a policy, an antivirus) the inbox ConPTY still runs the terminal
        try { p = spawn(conpty ? conpty === "dll" : null); }
        catch (e) { if (conpty !== "dll") throw e; o.log?.("terminal " + t.id + ": conpty.dll could not start it (" + (e as Error).message + "), using the ConPTY built into Windows"); p = spawn(false); dll = false; }
      }
    } catch (e) { t.status = "stopped"; throw fail("could not start " + label + ": " + (e as Error).message); }
    return wire(t, p, 120, 36, "", dll);
  }
  /** A tmux session that outlived the Byx that started it: its screen (scrollback and colours, from capture-pane) seeds the buffer and the emulator, then a client attaches. */
  function reattach(t: Term, pane: Pane): Pty {
    const err = load(); if (err) throw new Error(err);
    const p = tmux!.attach(ptyLib!, pane, { cols: pane.cols, rows: pane.rows });
    return wire(t, p, pane.cols, pane.rows, tmux!.capture(pane.name));
  }
  /** answerDa: the conpty.dll's start-up query is answered here (conpty.ts) */
  function wire(t: Term, p: Pty, cols: number, rows: number, seed: string, answerDa = false): Pty {
    t.p = p; t.pid = p.pid > 0 ? p.pid : null;      // Windows: 0 at first, resolved by syncPid() in the next ticks
    if (!t.pid) { let n = 0; const retry = () => { if (t.p !== p) return; if (o.syncPid(t) || p.pid > 0 || ++n > 50) return; setTimeout(retry, 50); }; setTimeout(retry, 50); }
    if (t.screen) t.screen.dispose(); t.screen = (o.screen || SCREEN.createScreen)(cols, rows); t.cols = cols; t.rows = rows;      // same size as the PTY; resize() keeps them equal
    t.left = null;      // a new program has an empty input box (input.ts)
    if (seed) { seed = MASK.maskTerminal(seed); t.buf = seed.length > MAX_BUF ? seed.slice(seed.length - MAX_BUF) : seed; t.screen!.write(seed); t.outTotal = (t.outTotal || 0) + seed.length; }
    const out = (d: string) => { if (t.screen) t.screen.write(d); t.lastOutAt = Date.now(); t.outTotal = (t.outTotal || 0) + d.length; t.buf += d; if (t.buf.length > MAX_BUF + BUF_SLACK) t.buf = t.buf.slice(t.buf.length - MAX_BUF); o.notify(t, { type: "out", data: d }); };
    // Library > Credentials: a value Byx loaded is shown as "[credential <name>]" in the stream, the ring buffer and the screen alike (credential-mask.js). The end of a chunk
    // that could be the start of a value waits for the next chunk (at most 300 ms when 4 or more characters of a value are held, else 40 ms), so a value cut in two by the
    // PTY is still caught. No value known: the chunk goes straight on.
    const sm = MASK.streamMasker(); let held: ReturnType<typeof setTimeout> | null = null;
    const shown = (d: string) => {
      if (!MASK.active() && !sm.pending()) { out(d); return; }
      if (held) { clearTimeout(held); held = null; }
      const now = sm.push(d); if (now) out(now);
      if (sm.pending()) held = setTimeout(() => { held = null; const rest = sm.flush(); if (rest && t.p === p) out(rest); }, sm.heldLength() >= 4 ? 300 : 40);
    };
    const da = answerDa ? createDaAnswer({ write: (d) => p.write(d), emit: shown }) : null;
    p.onData(da ? da.feed : shown);
    let ended = false;
    p.onExit((e) => {
      if (ended) return; ended = true;      // once per PTY: the Windows release below must not run the cleanup a second time
      if (da) da.close(t.p !== p);
      if (t.p !== p) return;      // a stale exit from an earlier process of this terminal must not clobber the new one
      if (t.screen) { t.screen.dispose(); t.screen = null; }
      const stopped = t.killed;      // stop() has called kill() already
      o.exited(t, e);
      // Windows: a program that ends on its own leaves node-pty's ConPTY handles, a thread and about 16 MB in Byx per session until kill() (node-pty #965), so the
      // PTY is let go here too. Not t.killed and not stop(): the exit stays a natural one. Never on Unix, where the pid may already belong to another process.
      if (win && !stopped) { try { p.kill(); } catch {} }
    });
    return p;
  }
  function stop(t: Term): void {
    const p = t.p!, pid = p.pid; t.killed = true;
    try { p.kill(); } catch {}
    if (killPtyGroup && Number.isInteger(pid) && pid > 0) Promise.resolve().then(() => killPtyGroup(pid)).catch(() => {});
  }
  /** Let go of a running terminal without stopping it (tmux only; without tmux the process cannot outlive Byx, so it is stopped).
   *  This runs on Byx's way out (server.js's exit handler), where the promise stop() queues for the group kill never runs: so the group also gets its signals
   *  synchronously here, or background jobs and MCP servers would outlive Byx (Linux outside systemd, macOS). */
  function detach(t: Term): void {
    const p = t.p as (Pty & { detach?: () => void }) | null; if (!p) return;
    if (tmux && p.detach) { p.detach(); return; }
    const pid = p.pid;
    stop(t);
    if (killPtyGroupSync && Number.isInteger(pid) && pid > 0) { try { killPtyGroupSync(pid); } catch {} }
  }
  // The same size again (a viewer telling its size when it is looked at again) changes nothing: no PTY resize, so ConPTY and the CLI do not repaint
  function resize(t: Term, cols: number, rows: number): void { if (t.p && (t.cols !== cols || t.rows !== rows)) { try { t.p.resize(cols, rows); t.cols = cols; t.rows = rows; if (t.screen) t.screen.resize(cols, rows); } catch {} } }
  return { load, start, reattach, stop, detach, resize, tmux, conpty };
}
