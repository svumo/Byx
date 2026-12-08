// A tiny logger: one line per call, "<ISO time> <level> <scope>: <message>". info and debug go to stdout, warn and error to stderr.
//   const LOG = require("./src/lib/log.ts");
//   LOG.log("terminals", "started", id)          LOG.warn("push", "send failed:", e.message)          const log = LOG.scoped("servers"); log("checked " + host)
// Under systemd, when a stream is connected straight to the journal (JOURNAL_STREAM names that stream's device and inode), each line also starts with the
// syslog priority ("<6>", "<4>", "<3>", "<7>"), so journalctl -p filters by level. A stream that is a pipe or a file (a supervisor, a test) never gets it.
// debug lines are printed only when BYX_LOG_LEVEL=debug. Arguments are joined with spaces: a string as it is (a % in it is never read as a format), anything else
// through util.inspect, so an Error shows its stack.
import fs from "node:fs";
import util from "node:util";
import MASK from "../../server/credential-mask.js";      // Library > Credentials: a value Byx loaded never reaches the log as it is ("[credential <name>]")

export type Level = "debug" | "info" | "warn" | "error";
export interface Sink { write(s: string): unknown }
export interface LoggerOptions {
  /** where info and debug go (default process.stdout) and where warn and error go (default process.stderr) */
  out?: Sink; err?: Sink;
  /** the clock (default Date.now) */
  now?: () => number;
  /** the environment read for BYX_LOG_LEVEL and JOURNAL_STREAM (default process.env) */
  env?: Record<string, string | undefined>;
  /** whether a stream is the journal: true / false for both, or left out to check each stream's fd against JOURNAL_STREAM */
  journal?: boolean;
}
export type Scoped = ((...args: unknown[]) => void) & { warn: (...args: unknown[]) => void; error: (...args: unknown[]) => void; debug: (...args: unknown[]) => void };
export interface Logger {
  log(scope: string, ...args: unknown[]): void;
  info(scope: string, ...args: unknown[]): void;
  warn(scope: string, ...args: unknown[]): void;
  error(scope: string, ...args: unknown[]): void;
  debug(scope: string, ...args: unknown[]): void;
  /** log bound to one scope, for the log: option the server hands each module */
  scoped(scope: string): Scoped;
}

const PRIORITY: Record<Level, number> = { error: 3, warn: 4, info: 6, debug: 7 };

/** True when the file descriptor is the journal stream systemd connected (JOURNAL_STREAM is "<device>:<inode>"). */
export function isJournal(fd: number, env: Record<string, string | undefined> = process.env): boolean {
  const m = /^(\d+):(\d+)$/.exec(String(env.JOURNAL_STREAM || ""));
  if (!m) return false;
  try { const st = fs.fstatSync(fd); return String(st.dev) === m[1] && String(st.ino) === m[2]; } catch { return false; }
}

export function createLogger(o: LoggerOptions = {}): Logger {
  const env = () => o.env || process.env, now = o.now || Date.now;
  const outOf = (level: Level): Sink => (level === "warn" || level === "error" ? o.err || process.stderr : o.out || process.stdout);
  const journal = new Map<string, boolean>();          // per stream, worked out on its first line
  const toJournal = (level: Level): boolean => {
    if (o.journal !== undefined) return o.journal;
    const k = level === "warn" || level === "error" ? "err" : "out";
    let j = journal.get(k);
    if (j === undefined) { j = (k === "err" ? !o.err : !o.out) && isJournal(k === "err" ? 2 : 1, env()); journal.set(k, j); }
    return j;
  };
  function write(level: Level, scope: string, args: unknown[]): void {
    if (level === "debug" && env().BYX_LOG_LEVEL !== "debug") return;
    const text = MASK.mask(new Date(now()).toISOString() + " " + level + " " + String(scope) + ": " + args.map((a) => (typeof a === "string" ? a : util.inspect(a))).join(" "));
    const line = toJournal(level) ? text.split("\n").map((l) => "<" + PRIORITY[level] + ">" + l).join("\n") : text;
    try { outOf(level).write(line + "\n"); } catch { /* a closed stream must never break the caller */ }
  }
  const api: Logger = {
    log: (scope, ...args) => write("info", scope, args),
    info: (scope, ...args) => write("info", scope, args),
    warn: (scope, ...args) => write("warn", scope, args),
    error: (scope, ...args) => write("error", scope, args),
    debug: (scope, ...args) => write("debug", scope, args),
    scoped(scope) {
      const f = ((...args: unknown[]) => write("info", scope, args)) as Scoped;
      f.warn = (...args) => write("warn", scope, args); f.error = (...args) => write("error", scope, args); f.debug = (...args) => write("debug", scope, args);
      return f;
    },
  };
  return api;
}

const DEFAULT = createLogger();
export const { log, info, warn, error, debug, scoped } = DEFAULT;
