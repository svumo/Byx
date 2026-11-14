// SSH servers: the Host entries in ~/.ssh/config, with a connection check, a one-click Claude Code install and a one-shot command runner.
// Safety model: the client only ever names a Host ALIAS that exists in the config; the ssh argv is fixed (never built from client text
// except the alias, which is validated, and the remote command, which is either a constant or goes to the remote shell as ONE argument).
// ssh runs BatchMode with the host-key check ON, so it can never prompt, hang for a password, or silently trust an unknown host.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { spawn: realSpawn } = require("child_process");

const ALIAS = /^[A-Za-z][\w.-]{0,63}$/;
const MAX_OUT = 64 * 1024;

function parseConfig(text) {
  const hosts = new Map(); let cur = [];
  for (let raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/^\s+/, "");
    if (!line || line[0] === "#") continue;
    const m = /^(\w+)\s*[=\s]\s*(.*?)\s*$/.exec(line); if (!m) continue;
    const key = m[1].toLowerCase(), val = m[2].replace(/^"(.*)"$/, "$1").trim();
    if (key === "host") {
      cur = val.split(/\s+/).filter((p) => p && !/[*?!]/.test(p) && ALIAS.test(p)).map((alias) => { if (!hosts.has(alias)) hosts.set(alias, { alias, host: alias, port: 22, user: "", key: "", proxied: false }); return hosts.get(alias); });
    } else if (key === "match") { cur = []; }
    else for (const h of cur) {
      if (key === "hostname") h.host = val; else if (key === "user") h.user = val; else if (key === "port") h.port = +val || 22;
      else if (key === "identityfile" && !h.key) h.key = path.basename(val.replace(/\\/g, "/")); // file NAME only, never the path or contents
      else if (key === "proxyjump" || key === "proxycommand") h.proxied = true;
    }
  }
  return [...hosts.values()];
}

const psEncoded = (script) => "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + Buffer.from(script, "utf16le").toString("base64");
const CMD = {
  posixProbe: "uname -s && ((~/.local/bin/claude --version || claude --version) 2>/dev/null || echo NOCLAUDE)",
  winProbe: psEncoded("$p = Join-Path $env:USERPROFILE '.local\\bin\\claude.exe'; if (Test-Path $p) { & $p --version } elseif (Get-Command claude -ErrorAction SilentlyContinue) { claude --version } else { 'NOCLAUDE' }"),
  posixInstall: "command -v curl >/dev/null 2>&1 || { echo 'curl is not installed on this server; install curl first'; exit 1; }; curl -fsSL https://claude.ai/install.sh | bash",
  winInstall: psEncoded("irm https://claude.ai/install.ps1 | iex"),
};
const INSTALL_SHOWN = { posix: "curl -fsSL https://claude.ai/install.sh | bash", windows: "irm https://claude.ai/install.ps1 | iex" };

function classify(stderr) {
  const s = String(stderr || "");
  if (/permission denied|no more authentication|too many authentication/i.test(s)) return "Key rejected, or it needs a passphrase";
  if (/host key verification failed|remote host identification/i.test(s)) return "Host key not trusted";
  if (/timed out|timeout/i.test(s)) return "Unreachable (timed out)";
  if (/refused|no route|unreachable|could not resolve|name or service/i.test(s)) return "Unreachable";
  return (s.trim().split(/\n/).pop() || "ssh failed").slice(0, 160);
}

function createServers({ sshDir, sshBin, spawnFn, stub, log = () => {} }) {
  const spawn = spawnFn || realSpawn, bin = sshBin || "ssh";
  const status = new Map(), jobs = new Map(), running = new Set();
  const list = () => { try { return parseConfig(fs.readFileSync(path.join(sshDir, "config"), "utf8")); } catch { return []; } };
  const find = (alias) => (ALIAS.test(String(alias || "")) ? list().find((h) => h.alias === alias) : null);

  // one ssh invocation; resolves { code, out, err, timedOut }. onData gets live output (for jobs).
  function runSsh(alias, remoteCmd, { timeoutMs = 25000, onData } = {}) {
    return new Promise((resolve) => {
      const argv = ["-n", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "StrictHostKeyChecking=yes", "-o", "ServerAliveInterval=15", alias, remoteCmd];
      const child = stub ? spawn(process.execPath, [stub, ...argv], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] }) : spawn(bin, argv, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      let out = "", err = "", done = false, timedOut = false;
      const add = (which, d) => { const t = d.toString("utf8"); if (which === "o") out = (out + t).slice(-MAX_OUT); else err = (err + t).slice(-MAX_OUT); if (onData) onData(t); };
      child.stdout.on("data", (d) => add("o", d)); child.stderr.on("data", (d) => add("e", d));
      const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch {} }, timeoutMs);
      const fin = (code) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out, err, timedOut }); };
      child.on("error", (e) => { err += String(e.message); fin(-1); });
      child.on("close", (code) => fin(code));
    });
  }

  async function check(alias) {
    const h = find(alias); if (!h) return { ok: false, error: "unknown server" };
    let r = await runSsh(alias, CMD.posixProbe), os = "", claudeLine = "";
    if (r.timedOut) { const st = { state: "offline", error: "Unreachable (timed out)", at: Date.now() }; status.set(alias, st); return { ok: true, status: st }; }
    if (r.code === 255 || r.code === -1) { const st = { state: "offline", error: classify(r.err), at: Date.now() }; status.set(alias, st); return { ok: true, status: st }; }
    const first = r.out.trim().split(/\r?\n/);
    if (r.code === 0 && /^(Linux|Darwin|FreeBSD|OpenBSD|NetBSD)$/i.test(first[0] || "")) { os = first[0].toLowerCase() === "darwin" ? "macos" : "linux"; claudeLine = (first[1] || "").trim(); }
    else {                                              // `uname` is not a thing here: assume Windows and ask PowerShell
      r = await runSsh(alias, CMD.winProbe);
      if (r.code !== 0 && !r.out.trim()) { const st = { state: "error", error: classify(r.err) || "could not tell what this server runs", at: Date.now() }; status.set(alias, st); return { ok: true, status: st }; }
      os = "windows"; claudeLine = r.out.trim().split(/\r?\n/).pop().trim();
    }
    const installed = claudeLine && claudeLine !== "NOCLAUDE" && !/not recognized|not found/i.test(claudeLine);
    const st = { state: "online", os, claude: installed ? { installed: true, version: claudeLine.slice(0, 80) } : { installed: false }, at: Date.now() };
    status.set(alias, st); return { ok: true, status: st };
  }

  function install(alias) {
    const h = find(alias); if (!h) return { ok: false, error: "unknown server" };
    if (running.has(alias)) return { ok: false, error: "an install or command is already running on this server" };
    const st = status.get(alias); const os = st && st.os;
    const id = crypto.randomBytes(6).toString("hex"), j = { id, alias, kind: "install", state: "running", log: "", started: Date.now(), ended: 0 };
    jobs.set(id, j); running.add(alias);
    const append = (t) => { j.log = (j.log + t).slice(-MAX_OUT); };
    (async () => {
      try {
        let osNow = os; if (!osNow) { const c = await check(alias); osNow = c.status && c.status.os; if (!osNow) { append("Could not reach " + alias + ": " + ((c.status && c.status.error) || "unknown error") + "\n"); j.state = "failed"; return; } }
        const win = osNow === "windows"; append("Connected. " + (win ? "Windows" : osNow) + " server. Running the official installer:\n  " + (win ? INSTALL_SHOWN.windows : INSTALL_SHOWN.posix) + "\n\n");
        const r = await runSsh(alias, win ? CMD.winInstall : CMD.posixInstall, { timeoutMs: 5 * 60 * 1000, onData: append });
        if (r.timedOut) { append("\nTimed out after 5 minutes.\n"); j.state = "failed"; return; }
        if (r.code !== 0) { append("\nInstaller exited with code " + r.code + ".\n"); j.state = "failed"; return; }
        const c = await check(alias);
        if (c.status && c.status.claude && c.status.claude.installed) { append("\nDone: Claude Code " + c.status.claude.version + " is installed.\nTo sign in, run  claude  on that server once.\n"); j.state = "done"; }
        else { append("\nThe installer finished but claude was not found afterwards. Check that ~/.local/bin is on the PATH.\n"); j.state = "failed"; }
      } catch (e) { append("\nError: " + (e.message || e) + "\n"); j.state = "failed"; }
      finally { j.ended = Date.now(); running.delete(alias); log("servers install " + alias + " -> " + j.state); }
    })();
    return { ok: true, job: id };
  }

  async function run(alias, command) {
    const h = find(alias); if (!h) return { ok: false, error: "unknown server" };
    const c = String(command || ""); if (!c.trim() || c.length > 2000 || c.includes("\0")) return { ok: false, error: "command is empty or too long" };
    if (running.has(alias)) return { ok: false, error: "an install or command is already running on this server" };
    running.add(alias);
    try { const r = await runSsh(alias, c, { timeoutMs: 60000 }); log("servers run " + alias + " -> exit " + r.code); return { ok: true, code: r.code, output: (r.out + (r.err ? (r.out ? "\n" : "") + r.err : "")).slice(-MAX_OUT), timedOut: r.timedOut }; }
    finally { running.delete(alias); }
  }

  const job = (id) => { const j = jobs.get(String(id || "")); return j ? { ok: true, state: j.state, log: j.log, alias: j.alias } : { ok: false, error: "no such job" }; };
  const snapshot = () => list().map((h) => ({ ...h, status: status.get(h.alias) || null, busy: running.has(h.alias) }));
  return { list: snapshot, check, install, run, job, parseConfig };
}

module.exports = { createServers, parseConfig, CMD, INSTALL_SHOWN, classify };
