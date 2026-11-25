// The first program of a terminal's tmux pane (src/terminals/tmux.ts): reads the launch file Byx wrote for it (owner-only, removed at once), then becomes the agent CLI
// with process.execve, so the pane's pid is the agent's own and its environment is exactly the one Byx built (nothing of the tmux server's, no secret on a command line).
import fs from "node:fs";
import { spawn } from "node:child_process";

const file = process.argv[2];
let spec;
try { spec = JSON.parse(fs.readFileSync(file, "utf8")); } finally { try { fs.unlinkSync(file); } catch { /* already gone */ } }
if (!spec || typeof spec.file !== "string" || !Array.isArray(spec.args)) { process.stderr.write("byx: bad launch file\n"); process.exit(2); }
process.chdir(spec.cwd);
if (typeof process.execve === "function") process.execve(spec.file, [spec.file, ...spec.args], spec.env);
// (a Node without execve: run it as a child, the same terminal, and end with its code)
const c = spawn(spec.file, spec.args, { stdio: "inherit", env: spec.env });
c.on("exit", (code, sig) => process.exit(code == null ? (sig ? 1 : 0) : code));
