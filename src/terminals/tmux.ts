// The tmux backend (Linux and macOS): each terminal's agent runs in a session of Byx's own tmux server, so a restart of Byx leaves it running and the next Byx re-attaches.
//   tmux -L <socket> -f <data>/tmux.conf new-session -d -s byx-<id> -- node tmux-exec.js <launch file>       the agent (the pane), started once
//   tmux -L <socket> attach-session -t byx-<id>                                                             the PTY Byx reads and types into (node-pty), any number of times
// Its own socket (-L byx, -L byx-desktop on the desktop profile, byx-desktop-<hash of its data folder> when that socket is outside <data>/tmux, and a Desktop goes back to whichever of its places (the one recorded in <data>/tmux-socket.json, or the other of the two) holds its live sessions, so a Desktop and a Server on one machine never see each other's sessions; BYX_TMUX_SOCKET for a second copy or a test) and its own minimal config (no user tmux.conf, no status bar, no prefix key, history limit set,
// remain-on-exit off), so a person's own tmux is never touched and every key goes to the agent.
// Never started twice: a lock file per terminal (session name, conversation id, pane pid and its start time) is checked before a re-attach, a session that is already
// there is attached to instead of started again, and the instance lock (<data>/byx.lock) keeps a second Byx off the same socket.
// On the systemd server profile the tmux server is started in its own user scope inside byx-terminals.slice, outside byx.service's control group: a restart of the
// service does not take the terminals with it. Every tmux and systemd-run call is execFile with an argument array and a small scrubbed environment.
// macOS: tmux comes from Homebrew (/opt/homebrew/bin on Apple Silicon, /usr/local/bin on Intel) or MacPorts (/opt/local/bin), which a launchd PATH may lack, so those
// folders are searched too; with none of them terminals run directly with node-pty (they stop when Byx restarts). tmux keeps its socket in $TMUX_TMPDIR/tmux-<uid>/,
// else /tmp, and macOS's periodic cleanup may remove old files from /private/tmp: on macOS the socket folder is <data>/tmux (owner-only), unless TMUX_TMPDIR is set
// already or that path is longer than a Unix socket path may be (104 bytes on macOS), when tmux's own /tmp is kept.
import cp from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import childEnv from "../../server/child-env.js";
import SF from "../../server/secure-file.js";
import * as PLAT from "../platform/index.ts";
import type { Env } from "../platform/types.ts";
import type { Pty, PtyLib } from "./types.ts";
import { underService } from "../service/profile.ts";
import { isDesktop } from "../profile.ts";

const { scrubEnv } = childEnv;
export const MIN_VERSION = [3, 2] as const;
const NAME = /^byx-(t\d{1,8})$/;
const EXEC = path.join(import.meta.dirname, "tmux-exec.js");

/** An agent's own memory limit (its scope's MemoryMax) unless BYX_TERMINAL_MEMORY_MAX says otherwise: one runaway is stopped before the machine runs out. */
export const AGENT_MEMORY_MAX = "40%";
/** A MemoryMax value systemd takes: a percentage, a size (K/M/G/T) or "infinity"; anything else is the default. */
export const memMax = (v: unknown): string => { const s = String(v == null ? "" : v).trim(); return /^(\d{1,2}%|100%|\d{1,9}[KMGT]?|infinity)$/.test(s) ? s : AGENT_MEMORY_MAX; };

export const CONF = [
  "# Byx's own tmux settings: only Byx's server reads them (tmux -L <socket> -f <this file>); your own ~/.tmux.conf is not read. Byx rewrites this file at every start.",
  "set -g status off",
  "set -g history-limit 10000",
  "set -g remain-on-exit off",
  "set -g exit-empty on",
  "set -g destroy-unattached off",
  "set -g escape-time 0",
  "set -g prefix None",
  "set -g prefix2 None",
  "unbind-key -a",
  "unbind-key -a -T root",
  "set -g mouse off",
  "set -g set-titles off",
  "set -g allow-rename off",
  "set -g window-size latest",
  "set -g bell-action none",
  "set -g visual-bell off",
  "",
].join("\n");

/** "tmux 3.5a" -> [3, 5]; null when it is not a tmux version line. */
export function parseVersion(s: string): [number, number] | null { const m = /tmux\s+(?:next-)?(\d+)\.(\d+)/.exec(String(s || "")); return m ? [Number(m[1]), Number(m[2])] : null; }
export const versionOk = (v: [number, number] | null): boolean => !!v && (v[0] > MIN_VERSION[0] || (v[0] === MIN_VERSION[0] && v[1] >= MIN_VERSION[1]));

/** Where tmux is looked for after PATH: on macOS Homebrew (arm64, then Intel) and MacPorts; nowhere else. */
export function tmuxDirs(platform: string = process.platform): string[] { return platform === "darwin" ? ["/opt/homebrew/bin", "/usr/local/bin", "/opt/local/bin"] : []; }
/** tmux on PATH (BYX_TMUX_BIN first), then in tmuxDirs(platform), or null. */
export function findTmux(env: Env, platform: string = process.platform, dirs: string[] = tmuxDirs(platform)): string | null {
  if (env.BYX_TMUX_BIN && fs.existsSync(env.BYX_TMUX_BIN)) return env.BYX_TMUX_BIN;
  return PLAT.findBinary("tmux", { env, extraDirs: dirs });
}

/** The longest socket path the OS takes (sun_path, counting its closing NUL): 104 bytes on macOS and the BSDs, 108 on Linux. */
export const sunPathMax = (platform: string = process.platform): number => (platform === "linux" ? 108 : 104);
/** The path tmux gives its socket: <TMUX_TMPDIR or /tmp>/tmux-<uid>/<socket>. */
export const socketPath = (dir: string, uid: number, socket: string): string => path.join(dir, "tmux-" + uid, socket);
/**
 * The TMUX_TMPDIR Byx gives its tmux, or null to leave tmux on its own (TMUX_TMPDIR from the environment, else /tmp). Only macOS and the desktop profile get one: <dataDir>/tmux,
 * made owner-only through secure-file.js, and only while the socket path in it fits sun_path (the desktop profile: two Desktops with their own data folders never share a tmux server). -> { dir, why }
 */
/**
 * The desktop profile's socket name when its socket cannot live in <dataDir>/tmux (socketDir gave no folder: the path is too long, TMUX_TMPDIR is set, or the folder could not
 * be made owner-only), so it sits in a folder other Byx copies share: "byx-desktop-" plus 12 hex characters of the data folder's real path, so two Desktops never share a tmux server.
 */
export function desktopSocket(dataDir: string): string {
  let real = path.resolve(dataDir); try { real = fs.realpathSync(real); } catch { /* not made yet: the resolved path */ }
  return "byx-desktop-" + crypto.createHash("sha256").update(real).digest("hex").slice(0, 12);
}
/**
 * Where a Desktop's live sessions may already be, besides where createTmux would put them now: the two places it ever uses, each with its own fixed name, so the same data folder
 * always finds the same two sockets (byx-desktop in <dataDir>/tmux, desktopSocket(dataDir) in tmux's shared folder). createTmux also records the place it used in
 * <dataDir>/tmux-socket.json and looks there first, so a launch whose folder choice differs from the last one (TMUX_TMPDIR set, unset or changed, <dataDir>/tmux could not be made
 * owner-only that time) still finds the chats tmux kept. -> [{ socket, dir }] (dir null: tmux's shared folder, TMUX_TMPDIR or /tmp)
 */
export function desktopPlaces(dataDir: string): { socket: string; dir: string | null }[] {
  return [{ socket: "byx-desktop", dir: path.join(dataDir, "tmux") }, { socket: desktopSocket(dataDir), dir: null }];
}
export function socketDir(o: { dataDir: string; socket: string; env: Env; platform?: string; uid?: number; lockDown?: (dir: string) => void }): { dir: string | null; why: string } {
  const platform = o.platform || process.platform;
  if (platform !== "darwin" && !isDesktop(o.env)) return { dir: null, why: "tmux's own folder" };
  if (o.env.TMUX_TMPDIR) return { dir: null, why: "TMUX_TMPDIR=" + o.env.TMUX_TMPDIR };
  const dir = path.join(o.dataDir, "tmux"), uid = o.uid != null ? o.uid : (process.getuid ? process.getuid() : 0), full = socketPath(dir, uid, o.socket);
  if (Buffer.byteLength(full) >= sunPathMax(platform)) return { dir: null, why: "/tmp: " + full + " is longer than a socket path may be (" + (sunPathMax(platform) - 1) + " bytes)" };
  try { fs.mkdirSync(dir, { recursive: true }); (o.lockDown || ((d: string) => SF.lockDownDir(d)))(dir); }
  catch (e) { return { dir: null, why: "/tmp: " + dir + " could not be made owner-only (" + (e as Error).message + ")" }; }
  return { dir, why: dir };
}

/** The tmux version found, or null (no tmux, or it does not answer). */
export function tmuxVersion(bin: string): [number, number] | null {
  try { return parseVersion(cp.execFileSync(bin, ["-V"], { encoding: "utf8", timeout: 5000, windowsHide: true, env: scrubEnv(process.env) })); } catch { return null; }
}

/** The server profile: the systemd unit and the launchd plist Byx installs set BYX_PROFILE=server (an older unit: systemd's INVOCATION_ID; Byx's launchd agent: XPC_SERVICE_NAME). */
export const serverProfile = (env: Env): boolean => env.BYX_PROFILE === "server" || underService(env);
/**
 * Whether terminals run under tmux. Windows: never (node-pty directly). Elsewhere BYX_TMUX=1 / 0 decides; unset, it is on for the systemd server profile (the unit sets
 * BYX_PROFILE=server) and the desktop profile (src/profile.ts: chats outlive an engine crash) when tmux 3.2 or newer is found. -> { on, why, bin }
 */
export function tmuxWanted(env: Env, platform: string = process.platform, dirs: string[] = tmuxDirs(platform)): { on: boolean; why: string; bin: string | null } {
  if (platform === "win32") return { on: false, why: "Windows runs terminals with node-pty directly", bin: null };
  const v = String(env.BYX_TMUX || "").trim();
  if (v === "0") return { on: false, why: "BYX_TMUX=0", bin: null };
  if (v !== "1" && !serverProfile(env) && !isDesktop(env)) return { on: false, why: "off outside the server profile (BYX_TMUX=1 turns it on)", bin: null };
  const bin = findTmux(env, platform, dirs); if (!bin) return { on: false, why: "tmux is not installed", bin: null };
  const ver = tmuxVersion(bin); if (!versionOk(ver)) return { on: false, why: "tmux " + (ver ? ver.join(".") : "?") + " is older than " + MIN_VERSION.join("."), bin };
  return { on: true, why: v === "1" ? "BYX_TMUX=1" : serverProfile(env) ? "the server profile" : "the desktop profile", bin };
}

export interface Pane { name: string; id: string | null; pid: number; cols: number; rows: number }
export interface Lock { session: string; sid: string; pid: number; procStart: string | null; at: number }

export interface TmuxOpts {
  bin: string;
  dataDir: string;
  socket?: string;
  env: Env;
  log: (s: string) => void;
  /** start the tmux server in its own systemd user scope (byx-terminals.slice), and each agent in a scope of its own there */
  scope?: boolean;
  /** each agent's scope: its MemoryMax (a percentage of the machine's memory or a size; default AGENT_MEMORY_MAX), so a runaway agent is the only one stopped */
  agentMemoryMax?: string | null;
  procStart?: (pid: number) => string | null;
  /** process.platform, for the socket folder (socketDir) */
  platform?: string;
  /** the user id tmux names its socket folder by (tmux-<uid>); process.getuid() by default */
  uid?: number;
}

export function createTmux(o: TmuxOpts) {
  const named = /^[A-Za-z0-9_.-]{1,40}$/.test(String(o.socket || ""));
  let socket = named ? String(o.socket) : isDesktop(o.env) ? "byx-desktop" : "byx";
  const conf = path.join(o.dataDir, "tmux.conf"), log = o.log;
  fs.mkdirSync(o.dataDir, { recursive: true });
  const uid = o.uid != null ? o.uid : (process.getuid ? process.getuid() : 0);
  let sock = socketDir({ dataDir: o.dataDir, socket, env: o.env, platform: o.platform, uid });
  // The desktop profile outside its own socket folder: a name of its own data folder, so another Desktop in the same shared folder is never the same tmux server.
  if (!named && isDesktop(o.env) && !sock.dir) socket = desktopSocket(o.dataDir);
  // The environment tmux itself runs with: enough to find its socket and draw, nothing else (an agent's own environment reaches it through its launch file).
  const envFor = (dir: string | null): Record<string, string> => {
    const e: Record<string, string> = {}, src = scrubEnv(o.env) as Env;
    for (const k of ["PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TMPDIR", "TMUX_TMPDIR", "XDG_RUNTIME_DIR", "DBUS_SESSION_BUS_ADDRESS"]) if (src[k]) e[k] = String(src[k]);
    if (dir) e.TMUX_TMPDIR = dir;
    e.TERM = "xterm-256color"; return e;
  };
  // A Desktop whose live sessions sit in another of its places (the one the last launch recorded, or desktopPlaces) goes back to them instead of starting an empty server here.
  // No tmux call at all unless the other place has a socket file; a place in <data>/tmux is only taken again once it is owner-only again.
  if (!named && isDesktop(o.env)) {
    const shared = String(o.env.TMUX_TMPDIR || "/tmp"), own = path.join(o.dataDir, "tmux"), recFile = path.join(o.dataDir, "tmux-socket.json");
    type Place = { socket: string; dir: string };
    const live = (p: Place): boolean => {
      if (!fs.existsSync(socketPath(p.dir, uid, p.socket))) return false;
      try { return /^byx-/m.test(cp.execFileSync(o.bin, ["-L", p.socket, "list-sessions", "-F", "#{session_name}"], { encoding: "utf8", timeout: 1500, windowsHide: true, env: envFor(p.dir), stdio: ["ignore", "pipe", "ignore"] })); } catch { return false; }
    };
    const here: Place = { socket, dir: sock.dir || shared }, same = (a: Place, b: Place) => a.socket === b.socket && path.resolve(a.dir) === path.resolve(b.dir);
    let rec: Place | null = null;
    try { const j = JSON.parse(fs.readFileSync(recFile, "utf8")); if (j && /^byx-desktop(-[0-9a-f]{12})?$/.test(j.socket) && typeof j.dir === "string" && path.isAbsolute(j.dir)) rec = { socket: j.socket, dir: j.dir }; } catch { /* none yet */ }
    const others: Place[] = [];
    for (const p of [rec, ...desktopPlaces(o.dataDir).map((q) => ({ socket: q.socket, dir: q.dir || shared }))]) if (p && !same(p, here) && !others.some((q) => same(q, p))) others.push(p);
    const found = others.find((p) => live(p));
    if (found && live(here)) log("terminals: tmux sessions are live on socket " + here.socket + " in " + here.dir + " and on " + found.socket + " in " + found.dir + "; only the first are re-attached");
    else if (found) {
      let ok = true;
      if (path.resolve(found.dir) === path.resolve(own)) { try { SF.lockDownDir(own); } catch (e) { ok = false; log("terminals: the chats tmux kept are on socket " + found.socket + " in " + own + ", which could not be made owner-only again (" + (e as Error).message + "); not using it"); } }
      if (ok) {
        log("terminals: the chats tmux kept are on socket " + found.socket + " in " + found.dir + " (an earlier launch put them there); using it");
        socket = found.socket; sock = { dir: path.resolve(found.dir) === path.resolve(shared) ? null : found.dir, why: found.dir };
      }
    }
    try { fs.writeFileSync(recFile, JSON.stringify({ socket, dir: sock.dir || shared }) + "\n"); } catch (e) { log("terminals: could not record the tmux socket in " + recFile + ": " + (e as Error).message); }
  }
  if (!sock.dir && /^\/tmp: /.test(sock.why)) log("terminals: the tmux socket stays in tmux's own folder, " + sock.why);
  const procStart = o.procStart || ((pid: number) => { const v = PLAT.procStartTime.sync(pid); return v && /^\d+$/.test(v) ? v : null; });
  const clientEnv = (): Record<string, string> => envFor(sock.dir);
  const base = () => ["-L", socket, "-f", conf];
  const run = (args: string[]): string => cp.execFileSync(o.bin, [...base(), ...args], { encoding: "utf8", timeout: 10000, windowsHide: true, env: clientEnv(), stdio: ["ignore", "pipe", "pipe"] });
  const tryRun = (args: string[]): string | null => { try { return run(args); } catch { return null; } };
  fs.writeFileSync(conf, CONF);
  const lockFile = (id: string) => path.join(o.dataDir, id + ".tmux.lock");

  /** Byx's panes on this socket now (one per session: Byx makes one window and one pane). The fields are split on "|" (tmux prints a tab in a format as "_"); a byx-tN name never holds one. */
  function list(): Pane[] {
    const out = tryRun(["list-panes", "-a", "-F", "#{session_name}|#{pane_pid}|#{window_width}|#{window_height}"]); if (!out) return [];
    const rows: Pane[] = [];
    for (const l of out.split("\n")) { const [name, pid, w, h] = l.split("|"); if (!name || !/^byx-/.test(name) || rows.some((r) => r.name === name)) continue; const m = NAME.exec(name); rows.push({ name, id: m ? m[1]! : null, pid: Number(pid) || 0, cols: Number(w) || 120, rows: Number(h) || 36 }); }
    return rows;
  }
  const pane = (name: string): Pane | null => list().find((p) => p.name === name) || null;
  const alive = (name: string): boolean => tryRun(["has-session", "-t", "=" + name]) !== null;
  function readLock(id: string): Lock | null { try { const j = JSON.parse(fs.readFileSync(lockFile(id), "utf8")); return j && typeof j.session === "string" ? j : null; } catch { return null; } }
  function writeLock(id: string, l: Lock): void { try { SF.writeSecretFile(lockFile(id), JSON.stringify(l)); } catch (e) { log("terminals: could not write the lock of " + id + ": " + (e as Error).message); } }
  const dropLock = (id: string): void => { try { fs.unlinkSync(lockFile(id)); } catch { /* none */ } };
  /** The same agent the lock was written for: the pane's pid, started at the same moment (a reused pid has another start time). That is enough: the conversation may be
   *  another one by now (/clear and /resume give a running Claude Code a new id). The conversation is compared only when a start time cannot be read. */
  function lockMatches(p: Pane, l: Lock | null, sid: string | null): boolean {
    if (!l || l.session !== p.name || l.pid !== p.pid) return false;
    const now = procStart(p.pid); if (l.procStart && now) return l.procStart === now;
    return !(sid && l.sid && l.sid !== sid);
  }

  // The first session starts the tmux server. On the server profile that happens inside a user scope of byx-terminals.slice, so the server (and every pane it forks)
  // lives outside byx.service: systemd-run --user --scope runs the tmux client there, the server it forks stays. If systemd-run is not usable, tmux starts plainly.
  function newSession(args: string[]): void {
    const running = tryRun(["list-sessions"]) !== null;
    if (o.scope && !running) {
      // OOMPolicy=continue: when the kernel kills one agent for memory, systemd leaves the scope (the tmux server and every other terminal) running; its default stops it all
      try { cp.execFileSync("systemd-run", ["--user", "--scope", "--quiet", "--collect", "--slice=byx-terminals.slice", "--property=OOMPolicy=continue", "--unit=byx-tmux-" + socket + "-" + Date.now().toString(36), "--", o.bin, ...base(), ...args], { encoding: "utf8", timeout: 15000, windowsHide: true, env: clientEnv(), stdio: ["ignore", "pipe", "pipe"] }); return; }
      catch (e) { log("terminals: systemd-run did not start the tmux server in byx-terminals.slice (" + String((e as { stderr?: string }).stderr || (e as Error).message).trim().split("\n")[0] + "); starting it plainly"); }
    }
    run(args);
  }

  /**
   * Library > Credentials: the values a chat starts with never touch the disk, the tmux command line or tmux's environment. Byx opens a one-time local socket (owner-only folder,
   * a random name) and writes only its address and a random token into the launch file; the pane (tmux-exec.js) connects, sends the token, gets the values once and adds them to
   * the agent's own environment. A wrong token gets nothing; after one hand-over, or 30 s, the socket is closed and removed. Byx cannot answer before start() returns (it runs
   * synchronously): the pane waits for the answer, then starts the agent with or without them.
   */
  function handOver(id: string, values: Record<string, string>): { sock: string; token: string } | null {
    const rand = crypto.randomBytes(9).toString("hex"), token = crypto.randomBytes(32).toString("hex");
    let sock = path.join(o.dataDir, id + ".cred." + rand + ".sock");
    if (Buffer.byteLength(sock) >= sunPathMax(o.platform) - 1) sock = path.join(os.tmpdir(), "byx-cred-" + rand + ".sock");      // the token still guards it there
    const want = Buffer.from(token);
    let done = false;
    const srv = net.createServer((c) => {
      let got = "";
      c.setTimeout(10000, () => c.destroy());
      c.on("error", () => { /* the pane went away */ });
      c.on("data", (d) => {
        got += String(d); if (got.length > 200) { c.destroy(); return; }
        const nl = got.indexOf("\n"); if (nl < 0) return;
        const have = Buffer.from(got.slice(0, nl));
        if (done || have.length !== want.length || !crypto.timingSafeEqual(have, want)) { c.destroy(); return; }
        done = true; c.end(JSON.stringify(values) + "\n"); close();
      });
    });
    const timer = setTimeout(() => { if (!done) log("terminals: " + id + ": its credentials were not collected within 30 s (the agent started without them)"); close(); }, 30000);
    if (timer.unref) timer.unref();
    function close() { clearTimeout(timer); try { srv.close(); } catch { /* closed */ } try { fs.unlinkSync(sock); } catch { /* gone */ } }
    srv.on("error", (e) => { log("terminals: " + id + ": the credential hand-over socket failed (" + (e as Error).message + "); the agent starts without them"); close(); });
    try { srv.listen(sock); } catch (e) { log("terminals: " + id + ": no credential hand-over socket (" + (e as Error).message + ")"); close(); return null; }
    srv.unref();
    return { sock, token };
  }

  /** Start the agent in a new session (or find the one already there). The launch file is owner-only and the pane removes it before anything else runs. secretEnv: handOver above. */
  function start(id: string, sid: string, file: string, args: string[], s: { cwd: string; env: Record<string, string>; cols: number; rows: number; secretEnv?: Record<string, string> }): Pane {
    const name = "byx-" + id;
    if (alive(name)) { const p = pane(name); if (p) { log("terminals: " + name + " is already running in tmux; attaching to it instead of starting it again"); return p; } }
    const spec = path.join(o.dataDir, id + ".launch." + process.pid + "." + Date.now().toString(36) + ".json");
    const scope = o.scope ? { unit: "byx-agent-" + socket + "-" + id + "-" + Date.now().toString(36) + ".scope", slice: "byx-terminals.slice", memoryMax: memMax(o.agentMemoryMax) } : null;
    const secrets = s.secretEnv && Object.keys(s.secretEnv).length ? handOver(id, s.secretEnv) : null;
    SF.writeSecretFile(spec, JSON.stringify({ file, args, cwd: s.cwd, env: s.env, scope, ...(secrets ? { secrets } : {}) }));
    try { newSession(["new-session", "-d", "-s", name, "-x", String(s.cols), "-y", String(s.rows), "-c", s.cwd, "--", process.execPath, "--no-warnings", EXEC, spec]); }
    catch (e) { try { fs.unlinkSync(spec); } catch { /* the pane took it */ } throw new Error("tmux could not start the session: " + String((e as { stderr?: string }).stderr || (e as Error).message).trim().split("\n")[0]); }
    const p = pane(name); if (!p) { try { fs.unlinkSync(spec); } catch { /* gone */ } throw new Error("the tmux session ended at once (the program could not start)"); }
    writeLock(id, { session: name, sid, pid: p.pid, procStart: procStart(p.pid), at: Date.now() });
    return p;
  }
  /** The scrollback and screen of a session, with its colours, for a fresh emulator. */
  const capture = (name: string): string => (tryRun(["capture-pane", "-ep", "-S", "-", "-t", "=" + name + ":"]) || "").replace(/\n+$/, "").replace(/\n/g, "\r\n");
  /** End a session (tmux sends its pane SIGHUP). */
  const kill = (name: string): void => { tryRun(["kill-session", "-t", "=" + name]); };

  /**
   * The PTY Byx reads: a tmux client attached to the session, wrapped so that pid is the agent's own (the pane), kill() ends the session, and the exit is the session's:
   * a client that drops while the session lives is attached again (at most 3 times in a row). detach() ends only the client (Byx stopping: the agent runs on).
   */
  function attach(pty: PtyLib, p: Pane, size: { cols: number; rows: number }): Pty & { detach(): void } {
    const exitCbs: ((e: { exitCode?: number | null } | undefined) => void)[] = [], dataCbs: ((d: string) => void)[] = [];
    let client: Pty, killed = false, detached = false, tries = 0, cols = size.cols, rows = size.rows;
    const open = () => {
      client = pty.spawn(o.bin, [...base(), "attach-session", "-t", "=" + p.name], { name: "xterm-256color", cols, rows, cwd: o.dataDir, env: clientEnv() });
      client.onData((d) => { tries = 0; for (const f of dataCbs) f(d); });
      client.onExit(() => {
        if (detached) return;
        if (!killed && alive(p.name) && ++tries <= 3) { setTimeout(() => { if (!killed && !detached) open(); }, 300 * tries); return; }
        dropLock(p.id || "");
        for (const f of exitCbs) f({ exitCode: null });
      });
    };
    open();
    return {
      pid: p.pid,
      onData: (cb) => { dataCbs.push(cb); },
      onExit: (cb) => { exitCbs.push(cb); },
      write: (d) => client.write(d),
      resize: (c, r) => { cols = c; rows = r; client.resize(c, r); },
      kill: () => { killed = true; kill(p.name); try { client.kill(); } catch { /* gone */ } },
      detach: () => { detached = true; try { client.kill(); } catch { /* gone */ } },
    };
  }
  return { socket, socketDir: sock.dir, conf, list, pane, alive, start, attach, capture, kill, readLock, lockMatches, dropLock, run };
}
export type Tmux = ReturnType<typeof createTmux>;

/**
 * The instance lock: one Byx per tmux socket and data folder. An exclusive file holding Byx's pid and its start time; a file left by a Byx that is gone (or a pid that now
 * belongs to another process) is taken over. -> release(), or null when another live Byx holds it.
 */
export function instanceLock(file: string, o: { procStart?: (pid: number) => string | null } = {}): { release(): void } | null {
  const ps = o.procStart || ((pid: number) => { const v = PLAT.procStartTime.sync(pid); return v && /^\d+$/.test(v) ? v : null; });
  const me = JSON.stringify({ pid: process.pid, procStart: ps(process.pid) });
  for (let i = 0; i < 2; i++) {
    if (SF.createLockedFile(file)) { fs.writeFileSync(file, me); return { release() { try { if (fs.readFileSync(file, "utf8") === me) fs.unlinkSync(file); } catch { /* gone */ } } }; }
    let j: { pid?: number; procStart?: string | null } | null = null; try { j = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* empty or half written */ }
    const pid = j && Number.isInteger(j.pid) ? j.pid! : 0;
    let live = false; if (pid > 0 && pid !== process.pid) { try { process.kill(pid, 0); live = true; } catch (e) { live = !!e && (e as { code?: string }).code === "EPERM"; } }
    if (live && (!j!.procStart || !ps(pid) || ps(pid) === j!.procStart)) return null;
    try { fs.unlinkSync(file); } catch { /* raced */ }
  }
  return null;
}
