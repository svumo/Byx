// The first program of a terminal's tmux pane (src/terminals/tmux.ts): reads the launch file Byx wrote for it (owner-only, removed at once), then becomes the agent CLI
// with process.execve, so the pane's pid is the agent's own and its environment is exactly the one Byx built (nothing of the tmux server's, no secret on a command line).
import fs from "node:fs";
import { spawn } from "node:child_process";
import net from "node:net";
import { scopeArgv } from "./scope-argv.js";

const file = process.argv[2];
let spec;
try { spec = JSON.parse(fs.readFileSync(file, "utf8")); } finally { try { fs.unlinkSync(file); } catch { /* already gone */ } }
if (!spec || typeof spec.file !== "string" || !Array.isArray(spec.args)) { process.stderr.write("byx: bad launch file\n"); process.exit(2); }
// Library > Credentials: the values this chat starts with come over Byx's one-time local socket (tmux.ts handOver), never through the launch file. The token proves this pane
// is the one Byx started; the answer is one JSON line of NAME -> value, added to the agent's own environment only. No answer within 20 s: the agent starts without them.
if (spec.secrets && typeof spec.secrets.sock === "string" && typeof spec.secrets.token === "string") {
  const got = await new Promise((resolve) => {
    let buf = "", ok = false;
    const c = net.createConnection(spec.secrets.sock);
    const t = setTimeout(() => { c.destroy(); resolve(null); }, 20000);
    c.on("connect", () => c.write(spec.secrets.token + "\n"));
    c.on("data", (d) => { buf += String(d); if (buf.length > (1 << 21)) c.destroy(); });
    c.on("end", () => { ok = true; });
    c.on("close", () => { clearTimeout(t); if (!ok) return resolve(null); try { resolve(JSON.parse(buf)); } catch { resolve(null); } });
    c.on("error", () => { /* close follows */ });
  });
  if (got && typeof got === "object") { for (const [k, v] of Object.entries(got)) if (/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(k) && typeof v === "string") spec.env[k] = v; }
  else process.stderr.write("byx: this chat's credentials did not arrive; it starts without them\r\n");
  delete spec.secrets;
}
process.chdir(spec.cwd);
// The server profile: the agent goes into a systemd user scope of its own (byx-terminals.slice) with its own MemoryMax, so the kernel stopping one runaway agent stops only
// that terminal. systemd-run --scope moves this very process there and then execs the agent, so the pane's pid stays the agent's. It needs the user manager's address,
// which the tmux server's environment has (not the agent's own); when it is not there, the agent runs in the tmux server's scope as before.
const SYSTEMD_RUN = ["/usr/bin/systemd-run", "/bin/systemd-run"].find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });
// The scope's own service markers are dropped with env -u (src/terminals/scope-argv.js): a chat is not the Byx service.
const ENV_BIN = ["/usr/bin/env", "/bin/env"].find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });
const sc = spec.scope;
if (sc && SYSTEMD_RUN && process.env.XDG_RUNTIME_DIR && typeof process.execve === "function" && /^byx-agent-[A-Za-z0-9_.-]{1,80}\.scope$/.test(String(sc.unit)) && /^[A-Za-z0-9_.-]{1,80}\.slice$/.test(String(sc.slice)) && /^[0-9A-Za-z%]{1,16}$/.test(String(sc.memoryMax))) {
  const env = { ...spec.env, XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, ...(process.env.DBUS_SESSION_BUS_ADDRESS ? { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS } : {}) };
  process.execve(SYSTEMD_RUN, scopeArgv(SYSTEMD_RUN, sc, ENV_BIN, spec.file, spec.args), env);
}
if (typeof process.execve === "function") process.execve(spec.file, [spec.file, ...spec.args], spec.env);
// (a Node without execve: run it as a child, the same terminal, and end with its code)
const c = spawn(spec.file, spec.args, { stdio: "inherit", env: spec.env });
c.on("exit", (code, sig) => process.exit(code == null ? (sig ? 1 : 0) : code));
