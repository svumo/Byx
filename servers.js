// SSH servers: the Host entries in ~/.ssh/config, with a connection check, a one-click Claude Code install and a one-shot command runner.
// Safety model: the client only ever names a Host ALIAS that exists in the config; the ssh argv is fixed (never built from client text
// except the alias, which is validated, and the remote command, which is either a constant or goes to the remote shell as ONE argument).
// ssh runs BatchMode with the host-key check ON, so it can never prompt, hang for a password, or silently trust an unknown host.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const { spawn: realSpawn } = require("child_process");

const ALIAS = /^[A-Za-z][\w.-]{0,63}$/;
const MAX_OUT = 64 * 1024;
const POLL_PARALLEL = 4;   // servers checked at the same time during one poll round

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

// ---- adding a server from the console. The ONLY thing written is one new "Host" block appended to ~/.ssh/config, built from fields that each match a strict whitelist
// (no spaces, quotes, newlines or leading dashes, so nothing typed can become another ssh option or another config line). No ProxyCommand, no passwords, no key contents:
// a key is named by file NAME and must already exist in ~/.ssh. The previous config is kept as config.pi-web.bak. Host-key trust stays on: a new host answers
// "Host key not trusted" until it has been connected to once by hand, and the console says so.
const HOSTNAME = /^(?:[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?|[0-9A-Fa-f]{0,4}(?::[0-9A-Fa-f]{0,4}){2,7})$/;
const SSH_USER = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,63}$/;
const KEY_NAME = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/;
/** -> { ok: true, v: { alias, host, user, port, key } } | { ok: false, error } */
function validateNewHost(m) {
  m = m && typeof m === "object" ? m : {};
  const str = (x) => (typeof x === "string" ? x.trim() : x == null ? "" : null);
  const alias = str(m.alias), host = str(m.host), user = str(m.user), key = str(m.key);
  if (alias === null || host === null || user === null || key === null) return { ok: false, error: "every field is text" };
  if (!ALIAS.test(alias)) return { ok: false, error: "Name: start with a letter, then letters, digits, dot, dash or underscore (up to 64)" };
  if (!host || !HOSTNAME.test(host) || (host.includes(":") && !/^[0-9A-Fa-f:]+$/.test(host))) return { ok: false, error: "Address: a host name or IP address, with no spaces or other characters" };
  if (user && !SSH_USER.test(user)) return { ok: false, error: "User: letters, digits, dot, dash or underscore only" };
  const port = m.port === "" || m.port == null ? 22 : Number(m.port);
  if (!Number.isInteger(port) || port < 1 || port > 65535) return { ok: false, error: "Port: a number from 1 to 65535" };
  if (key && (!KEY_NAME.test(key) || /[.]pub$/i.test(key))) return { ok: false, error: "Key: the file name of a private key in your .ssh folder (no path)" };
  return { ok: true, v: { alias, host, user, port, key } };
}

// An uploaded private key: OpenSSH or PEM text only, small, one key, and NOT passphrase-protected (pi-web runs ssh with BatchMode, which can never ask for a passphrase,
// so an encrypted key could only fail). Returns the key normalised to LF line endings with one trailing newline, which is what ssh insists on.
const KEY_MAX = 12 * 1024;
const KEY_BEGIN = /^-----BEGIN ((?:OPENSSH|RSA|EC|DSA) )?PRIVATE KEY-----$/;
const ENCRYPTED_KEY = "That key has a passphrase. pi-web runs ssh without being able to ask for it, so it could not connect. Remove the passphrase from a copy (ssh-keygen -p -N \"\" -f <copy>) and upload that, or use a different key.";
function checkPrivateKey(raw) {
  if (typeof raw !== "string" || !raw.trim()) return { ok: false, error: "The key file is empty" };
  if (raw.length > KEY_MAX) return { ok: false, error: "That file is too big to be a private key" };
  const lines = raw.replace(/\r\n?/g, "\n").split("\n").map((l) => l.trim()).filter(Boolean);
  const first = lines[0] || "";
  if (first === "-----BEGIN ENCRYPTED " + "PRIVATE KEY-----") return { ok: false, error: ENCRYPTED_KEY };
  const m = KEY_BEGIN.exec(first);
  if (!m) return { ok: false, error: "That does not look like a private key (it should start with -----BEGIN ... PRIVATE KEY-----). Public keys are not accepted." };
  const kind = m[1] || "";
  if (lines.length < 3 || lines[lines.length - 1] !== "-----END " + kind + "PRIVATE KEY-----") return { ok: false, error: "The key file looks cut off: its END line is missing" };
  const body = lines.slice(1, -1);
  if (body.some((l) => /^Proc-Type:.*ENCRYPTED/i.test(l) || /^DEK-Info:/i.test(l))) return { ok: false, error: ENCRYPTED_KEY };
  if (body.some((l) => !/^[A-Za-z0-9+/=]+$/.test(l))) return { ok: false, error: "That file contains characters a private key never has" };
  if (kind === "OPENSSH ") {
    const buf = Buffer.from(body.join(""), "base64"), magic = Buffer.from("openssh-key-v1\0");
    if (buf.length < magic.length + 8 || !buf.subarray(0, magic.length).equals(magic)) return { ok: false, error: "That is not a valid OpenSSH private key" };
    const n = buf.readUInt32BE(magic.length), cipher = buf.subarray(magic.length + 4, magic.length + 4 + n).toString("latin1");
    if (cipher !== "none") return { ok: false, error: ENCRYPTED_KEY };
  }
  return { ok: true, text: lines.join("\n") + "\n" };
}

const psEncoded =(script) => "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + Buffer.from(script, "utf16le").toString("base64");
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

function hintFor(st) {
  const e = String((st && st.error) || "") + " " + String((st && st.detail && st.detail.stderr) || "");
  if (/permission denied|no more authentication|too many authentication/i.test(e)) return "ssh got in as far as authentication and was refused. pi-web runs ssh non-interactively (BatchMode), so a key with a passphrase, or one that is only available through an ssh-agent your normal terminal has but this service does not, fails here even though it works by hand. Try the same ssh command from the account pi-web runs under.";
  if (/host key verification failed|remote host identification/i.test(e)) return "pi-web checks host keys strictly and never auto-trusts. Run ssh to this host once from the account pi-web runs under and accept the key, then it will connect.";
  if (/timed out|timeout/i.test(e)) return "Nothing answered within the time limit (8s to connect, 25s for the whole check). The host may be off, firewalled, or on a different network from this computer; a slow link can also trip the 8s limit.";
  if (/could not resolve|name or service/i.test(e)) return "The name does not resolve from this computer. Check HostName in ~/.ssh/config, or VPN / DNS.";
  if (/refused/i.test(e)) return "The host answered but nothing is listening on that ssh port (or it is blocking it). Check the port and that sshd is running.";
  if (/no route|unreachable/i.test(e)) return "There is no network route to the host from this computer.";
  return "";
}

function createServers({ sshDir, sshBin, spawnFn, stub, log = () => {} }) {
  const spawn = spawnFn || realSpawn, bin = sshBin || "ssh";
  const status = new Map(), jobs = new Map(), running = new Set();
  const list = () => { try { return parseConfig(fs.readFileSync(path.join(sshDir, "config"), "utf8")); } catch { return []; } };
  /** Append one Host block. -> { ok: true, server } | { ok: false, error }. */
  function addHost(input) {
    const r = validateNewHost(input); if (!r.ok) return r;
    const v = r.v, file = path.join(sshDir, "config");
    if (list().some((h) => h.alias.toLowerCase() === v.alias.toLowerCase())) return { ok: false, error: "A server called " + v.alias + " already exists" };
    // An uploaded key is checked first (format, not encrypted, size) and saved as ~/.ssh/pi-web-<name>, never over an existing file. Its text is never logged or sent back.
    const hasUpload = !!input && typeof input.keyText === "string" && input.keyText.trim() !== "";
    let keyOut = "";
    if (hasUpload) {
      if (v.key) return { ok: false, error: "Upload a key file or name one that is already in .ssh, not both" };
      const k = checkPrivateKey(input.keyText); if (!k.ok) return k;
      v.key = "pi-web-" + v.alias; keyOut = k.text;
      if (fs.existsSync(path.join(sshDir, v.key))) return { ok: false, error: "A key file called " + v.key + " is already in .ssh. Choose another server name" };
    } else if (v.key) { try { if (!fs.statSync(path.join(sshDir, v.key)).isFile()) throw new Error("not a file"); } catch { return { ok: false, error: "No key file called " + v.key + " in " + sshDir } } }
    let text = ""; try { text = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code !== "ENOENT") return { ok: false, error: "Could not read the ssh config: " + String(e.message).slice(0, 120) }; }
    const CR = String.fromCharCode(13), LF = String.fromCharCode(10);      // keep the file's own line endings (Windows ssh configs are usually CRLF)
    const eol = text.includes(CR + LF) || (!text && process.platform === "win32") ? CR + LF : LF;
    const block = ["# added by pi-web " + new Date().toISOString().slice(0, 19) + "Z", "Host " + v.alias, "  HostName " + v.host]
      .concat(v.user ? ["  User " + v.user] : [], v.port !== 22 ? ["  Port " + v.port] : [], v.key ? ["  IdentityFile ~/.ssh/" + v.key, "  IdentitiesOnly yes"] : []).join(eol) + eol;
    const next = text + (text && !text.endsWith(LF) ? eol : "") + (text ? eol : "") + block;
    const keyFile = keyOut ? path.join(sshDir, v.key) : "";
    try {
      fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 });
      if (keyFile) fs.writeFileSync(keyFile, keyOut, { flag: "wx", mode: 0o600 });      // wx: fails rather than overwrite; 0600: the owner only
      if (text) fs.writeFileSync(file + ".pi-web.bak", text, { mode: 0o600 });
      const tmp = file + ".pi-web.tmp"; fs.writeFileSync(tmp, next, { mode: 0o600 }); fs.renameSync(tmp, file);
    } catch (e) {
      if (keyFile) { try { fs.unlinkSync(keyFile); } catch { /* it was never written */ } }      // no key left behind when the config could not be updated
      return { ok: false, error: "Could not write the ssh config or key: " + String(e.code || e.message).slice(0, 120) };
    }
    log("servers: added " + v.alias + " (" + v.host + ":" + v.port + ") to the ssh config" + (keyOut ? " with an uploaded key" : ""));
    return { ok: true, server: find(v.alias) };
  }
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
      const t0 = Date.now(), fin = (code) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out, err, timedOut, argv, ms: Date.now() - t0 }); };
      child.on("error", (e) => { err += String(e.message); fin(-1); });
      child.on("close", (code) => fin(code));
    });
  }

  // Every result of a check goes through here: it keeps the full detail of the last probe (so the console can show WHY a server is red),
  // counts consecutive failures, remembers when the state last changed, keeps a short history and writes the log line.
  const history = new Map();               // alias -> newest-last list of { at, state, error }
  const tail = (t) => String(t || "").trim().slice(-4000);
  function record(alias, st, r, probe) {
    const prev = status.get(alias), now = st.at;
    const same = prev && prev.state === st.state && (prev.error || "") === (st.error || "");
    st.since = prev && prev.state === st.state ? prev.since : now;
    st.fails = st.state === "online" ? 0 : ((prev && prev.fails) || 0) + 1;
    st.lastOk = st.state === "online" ? now : (prev && prev.lastOk) || 0;
    if (r) st.detail = { probe, code: r.code, timedOut: !!r.timedOut, stderr: tail(r.err), stdout: tail(r.out), command: "ssh " + (r.argv || []).slice(0, -1).join(" ") + " " + (probe === "windows" ? "<PowerShell probe>" : CMD.posixProbe), ms: r.ms || 0 };
    status.set(alias, st);
    if (!same) {
      const h = history.get(alias) || []; h.push({ at: now, state: st.state, error: st.error || "" }); history.set(alias, h.slice(-50));
      log("servers " + alias + ": " + (prev ? prev.state : "unchecked") + " -> " + st.state + (st.error ? " (" + st.error + ")" : "") + (st.detail && st.detail.stderr && st.state !== "online" ? " | ssh said: " + st.detail.stderr.split(/\r?\n/).slice(-3).join(" / ").slice(0, 300) : ""));
    } else if (st.state !== "online" && st.fails % 30 === 0) log("servers " + alias + ": still " + st.state + " after " + st.fails + " checks (" + (st.error || "no reason given") + ")");
    return { ok: true, status: st };
  }

  async function check(alias) {
    const h = find(alias); if (!h) return { ok: false, error: "unknown server" };
    let r = await runSsh(alias, CMD.posixProbe), os = "", claudeLine = "", probe = "posix";
    if (r.timedOut) return record(alias, { state: "offline", error: "Unreachable (timed out)", at: Date.now() }, r, probe);
    if (r.code === 255 || r.code === -1) return record(alias, { state: "offline", error: classify(r.err), at: Date.now() }, r, probe);
    const first = r.out.trim().split(/\r?\n/);
    if (r.code === 0 && /^(Linux|Darwin|FreeBSD|OpenBSD|NetBSD)$/i.test(first[0] || "")) { os = first[0].toLowerCase() === "darwin" ? "macos" : "linux"; claudeLine = (first[1] || "").trim(); }
    else {                                              // `uname` is not a thing here: assume Windows and ask PowerShell
      r = await runSsh(alias, CMD.winProbe); probe = "windows";
      if (r.code !== 0 && !r.out.trim()) return record(alias, { state: "error", error: classify(r.err) || "could not tell what this server runs", at: Date.now() }, r, probe);
      os = "windows"; claudeLine = r.out.trim().split(/\r?\n/).pop().trim();
    }
    const installed = claudeLine && claudeLine !== "NOCLAUDE" && !/not recognized|not found/i.test(claudeLine);
    return record(alias, { state: "online", os, claude: installed ? { installed: true, version: claudeLine.slice(0, 80) } : { installed: false }, at: Date.now() }, r, probe);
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

  // Background connectivity poll: every server in the config is checked once straight away and then every `intervalMs`, so the Servers list
  // already knows who is up when the console opens (before this a server only got a status after someone pressed Check).
  // Servers with an install/command running are skipped (they hold the ssh session and update their own status); a slow check never overlaps itself.
  const polling = new Set(); let pollTimer = null, pollRound = null;
  async function pollOnce() {
    const aliases = list().map((h) => h.alias).filter((a) => !running.has(a) && !polling.has(a));
    const one = async (alias) => { polling.add(alias); try { await check(alias); } catch (e) { log("servers poll " + alias + " failed: " + (e.message || e)); } finally { polling.delete(alias); } };
    for (let i = 0; i < aliases.length; i += POLL_PARALLEL) await Promise.all(aliases.slice(i, i + POLL_PARALLEL).map(one));
  }
  function startPolling(intervalMs = 60000) {
    stopPolling(); if (!(intervalMs > 0)) return;
    const tick = () => { if (pollRound) return; pollRound = pollOnce().finally(() => { pollRound = null; }); return pollRound; };
    tick(); pollTimer = setInterval(tick, intervalMs); if (pollTimer.unref) pollTimer.unref();
  }
  function stopPolling() { if (pollTimer) clearInterval(pollTimer); pollTimer = null; }

  const job = (id) => { const j = jobs.get(String(id || "")); return j ? { ok: true, state: j.state, log: j.log, alias: j.alias } : { ok: false, error: "no such job" }; };
  const brief = (st) => { if (!st) return null; const { detail, ...rest } = st; return rest; };   // the 60s list stays small; the full probe output is fetched on demand
  const snapshot = () => list().map((h) => ({ ...h, status: brief(status.get(h.alias)), busy: running.has(h.alias) }));
  const detail = (alias) => { const h = find(alias); if (!h) return { ok: false, error: "unknown server" }; const st = status.get(alias) || null; return { ok: true, server: { alias: h.alias, host: h.host, user: h.user, port: h.port, proxied: h.proxied, key: h.key }, status: st, history: (history.get(alias) || []).slice().reverse(), hint: st && st.state !== "online" ? hintFor(st) : "" }; };
  return { list: snapshot, detail, check, install, run, job, addHost, parseConfig, startPolling, stopPolling, pollOnce };
}

module.exports = { createServers, parseConfig, validateNewHost, checkPrivateKey, CMD, INSTALL_SHOWN, classify, hintFor };
