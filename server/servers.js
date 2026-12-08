// SSH hosts (the console's "SSH hosts" list; "Servers" before Byx Desktop, and still /api/servers and "server" in the API and stored prefs): the Host entries in ~/.ssh/config,
// listed with a connection check that runs ONLY when the person presses Check (or has just added a host).
// Safety model: the client only ever names a Host ALIAS that exists in the config; the ssh argv is fixed (never built from client text except the alias, which is validated)
// and the remote command is one of two constants (a version probe). There is no remote command runner, no installer and no private-key upload (SG-6b), and nothing polls in the
// background (SG-8): a server is contacted when somebody asks. ssh runs BatchMode with the host-key check ON, so it can never prompt, hang for a password, or silently trust an unknown host.
const fs = require("fs"), path = require("path");
const { spawn: realSpawn } = require("child_process");
const { scrubEnv } = require("./child-env");
const PLAT = require("../src/platform/index.ts");

const ALIAS = /^[A-Za-z][\w.-]{0,63}$/;
const MAX_OUT = 64 * 1024;

// The folder a RemoteCommand opens a shell in ("cd /srv/x && exec bash -l", "powershell -NoExit -Command Set-Location D:/x", also inside quotes: -Command "cd D:/x", bash -c 'cd /x && exec bash'), or "" when it does something else.
function projectFolder(cmd) {
  const m = /(?:^|[;&|\s"'])(?:cd|Set-Location|sl|pushd)\s+(?:-(?:Literal)?Path\s+)?(["']?)([^"';&|]+?)\1\s*(?:[;&|"']|$)/i.exec(String(cmd || ""));
  return m ? m[2].trim().slice(0, 200) : "";
}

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
      else if (key === "remotecommand" && !("project" in h) && val.toLowerCase() !== "none") h.project = projectFolder(val);   // a "project" alias: ssh opens a shell in a folder
    }
  }
  return [...hosts.values()];
}

// ---- adding a server from the console. The ONLY thing written is one new "Host" block appended to ~/.ssh/config, built from fields that each match a strict whitelist
// (no spaces, quotes, newlines or leading dashes, so nothing typed can become another ssh option or another config line). No ProxyCommand, no passwords, no key contents:
// a key is named by file NAME and must already exist in ~/.ssh (Byx never receives or stores a private key). The previous config is kept as config.byx.bak. Host-key trust stays on: a new host answers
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

const psEncoded =(script) => "powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -EncodedCommand " + Buffer.from(script, "utf16le").toString("base64");
const CMD = {
  posixProbe: "uname -s && ((~/.local/bin/claude --version || claude --version) 2>/dev/null || echo NOCLAUDE)",
  winProbe: psEncoded("$p = Join-Path $env:USERPROFILE '.local\\bin\\claude.exe'; if (Test-Path $p) { & $p --version } elseif (Get-Command claude -ErrorAction SilentlyContinue) { claude --version } else { 'NOCLAUDE' }"),
};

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
  if (/permission denied|no more authentication|too many authentication/i.test(e)) return "ssh got in as far as authentication and was refused. Byx runs ssh non-interactively (BatchMode), so a key with a passphrase, or one that is only available through an ssh-agent your normal terminal has but this service does not, fails here even though it works by hand. Try the same ssh command from the account Byx runs under.";
  if (/host key verification failed|remote host identification/i.test(e)) return "byx checks host keys strictly and never auto-trusts. Run ssh to this host once from the account Byx runs under and accept the key, then it will connect.";
  if (/timed out|timeout/i.test(e)) return "Nothing answered within the time limit (8s to connect, 25s for the whole check). The host may be off, firewalled, or on a different network from this computer; a slow link can also trip the 8s limit.";
  if (/could not resolve|name or service/i.test(e)) return "The name does not resolve from this computer. Check HostName in ~/.ssh/config, or VPN / DNS.";
  if (/refused/i.test(e)) return "The host answered but nothing is listening on that ssh port (or it is blocking it). Check the port and that sshd is running.";
  if (/no route|unreachable/i.test(e)) return "There is no network route to the host from this computer.";
  return "";
}

// What the local ssh -V says (OpenSSH_9.6p1, OpenSSH_for_Windows_8.1p1, ...) -> [major, minor], or null when it is not an OpenSSH version string.
function opensshVersion(text) {
  const m = /OpenSSH\S*?_(\d+)\.(\d+)/i.exec(String(text || ""));
  return m ? [+m[1], +m[2]] : null;
}
// The -o options that keep a project alias's own settings out of the probe, for this ssh: RemoteCommand=none needs OpenSSH 7.6 and RequestTTY=no 5.9 (an older one stops at an
// option it does not know, so the Check would fail). A version it cannot read gets both, as before.
function probeOptions(text) {
  const v = opensshVersion(text), atLeast = (a, b) => !v || v[0] > a || (v[0] === a && v[1] >= b);
  return [...(atLeast(7, 6) ? ["-o", "RemoteCommand=none"] : []), ...(atLeast(5, 9) ? ["-o", "RequestTTY=no"] : [])];
}

function createServers({ sshDir, sshBin, spawnFn, stub, log = () => {} }) {
  const spawn = spawnFn || realSpawn, bin = sshBin || "ssh";
  const status = new Map(), inflight = new Map();
  const list = () => { try { return parseConfig(fs.readFileSync(path.join(sshDir, "config"), "utf8")); } catch { return []; } };
  /** Append one Host block. -> { ok: true, server } | { ok: false, error }. */
  function addHost(input) {
    const r = validateNewHost(input); if (!r.ok) return r;
    const v = r.v, file = path.join(sshDir, "config");
    if (list().some((h) => h.alias.toLowerCase() === v.alias.toLowerCase())) return { ok: false, error: "An SSH host called " + v.alias + " already exists" };
    // SG-6b: a private key is never uploaded. A key is named by file name and must already be in ~/.ssh.
    if (input && (input.keyText !== undefined || input.keyFile !== undefined)) return { ok: false, error: "Byx does not take private keys. Put the key in your .ssh folder yourself and type its file name" };
    if (v.key) { try { if (!fs.statSync(path.join(sshDir, v.key)).isFile()) throw new Error("not a file"); } catch { return { ok: false, error: "No key file called " + v.key + " in " + sshDir } } }
    let text = ""; try { text = fs.readFileSync(file, "utf8"); } catch (e) { if (e.code !== "ENOENT") return { ok: false, error: "Could not read the ssh config: " + String(e.message).slice(0, 120) }; }
    const CR = String.fromCharCode(13), LF = String.fromCharCode(10);      // keep the file's own line endings (Windows ssh configs are usually CRLF)
    const eol = text.includes(CR + LF) || (!text && PLAT.eol === CR + LF) ? CR + LF : LF;
    const block = ["# added by Byx " + new Date().toISOString().slice(0, 19) + "Z", "Host " + v.alias, "  HostName " + v.host]
      .concat(v.user ? ["  User " + v.user] : [], v.port !== 22 ? ["  Port " + v.port] : [], v.key ? ["  IdentityFile ~/.ssh/" + v.key, "  IdentitiesOnly yes"] : []).join(eol) + eol;
    const next = text + (text && !text.endsWith(LF) ? eol : "") + (text ? eol : "") + block;
    try {
      fs.mkdirSync(sshDir, { recursive: true, mode: 0o700 });
      if (text) fs.writeFileSync(file + ".byx.bak", text, { mode: 0o600 });
      const tmp = file + ".byx.tmp"; fs.writeFileSync(tmp, next, { mode: 0o600 }); fs.renameSync(tmp, file);
    } catch (e) {
      return { ok: false, error: "Could not write the ssh config: " + String(e.code || e.message).slice(0, 120) };
    }
    log("servers: added " + v.alias + " (" + v.host + ":" + v.port + ") to the ssh config");
    return { ok: true, server: find(v.alias) };
  }
  const find = (alias) => (ALIAS.test(String(alias || "")) ? list().find((h) => h.alias === alias) : null);

  // one ssh -V, the first time a check runs (never on a list or at start: it is local, but SG-8 keeps ssh to the press): what probeOptions() gives for it. A version it read
  // is kept; one it could not read (no answer in 5 s, ssh missing, not OpenSSH) is asked again at the next check. The test stub (BYX_SSH_STUB) is not asked.
  let optsOnce = null, toldVersion = false;
  const askVersion = () => new Promise((resolve) => {      // -> what ssh -V printed ("" when it did not start or answer)
    let text = "", done = false, child = null;
    const fin = () => { if (done) return; done = true; clearTimeout(timer); resolve(text); };
    const timer = setTimeout(() => { try { if (child) child.kill(); } catch {} fin(); }, 5000);
    try {
      child = spawn(bin, ["-V"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: scrubEnv(process.env) });
      const add = (d) => { text = (text + d.toString("utf8")).slice(-4096); };
      child.stdout.on("data", add); child.stderr.on("data", add);      // ssh -V writes to stderr
      child.on("error", fin); child.on("close", fin);
    } catch { fin(); }
  });
  function sshOptions() {
    if (stub) return Promise.resolve(probeOptions(""));
    if (optsOnce) return optsOnce;
    const p = optsOnce = askVersion().then((text) => {
      if (!opensshVersion(text)) {
        if (optsOnce === p) optsOnce = null;
        if (!toldVersion) { toldVersion = true; log("servers: could not read the ssh version (" + (text.trim().split(/\r?\n/)[0] || "no answer").slice(0, 120) + "), so the check passes RemoteCommand=none and RequestTTY=no"); }
      }
      return probeOptions(text);
    });
    return p;
  }

  // one ssh invocation; resolves { code, out, err, timedOut }.
  async function runSsh(alias, remoteCmd, { timeoutMs = 25000 } = {}) {
    const t0 = Date.now(), keep = await sshOptions();      // RemoteCommand=none: a project alias's own command never replaces the probe (when this ssh has it)
    return new Promise((resolve) => {
      const argv = ["-n", "-o", "BatchMode=yes", "-o", "ConnectTimeout=8", "-o", "StrictHostKeyChecking=yes", "-o", "ServerAliveInterval=15", ...keep, alias, remoteCmd];
      const env = scrubEnv(process.env);      // ssh gets no Byx setting or secret (child-env.js); it keeps PATH, HOME and SSH_AUTH_SOCK
      const child = stub ? spawn(process.execPath, [stub, ...argv], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env }) : spawn(bin, argv, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env });
      let out = "", err = "", done = false, timedOut = false;
      const add = (which, d) => { const t = d.toString("utf8"); if (which === "o") out = (out + t).slice(-MAX_OUT); else err = (err + t).slice(-MAX_OUT); };
      child.stdout.on("data", (d) => add("o", d)); child.stderr.on("data", (d) => add("e", d));
      const timer = setTimeout(() => { timedOut = true; try { child.kill(); } catch {} }, Math.max(1000, timeoutMs - (Date.now() - t0)));      // ssh -V counts toward the 25 s
      const fin = (code) => { if (done) return; done = true; clearTimeout(timer); resolve({ code, out, err, timedOut, argv, ms: Date.now() - t0 }); };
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

  // On demand only: this runs when the person presses Check (POST /api/servers/check) or has just added a server. Nothing calls it on a timer. Two presses at once share one ssh.
  function check(alias) {
    if (!find(alias)) return Promise.resolve({ ok: false, error: "unknown SSH host" });
    if (inflight.has(alias)) return inflight.get(alias);
    const p = probeServer(alias).finally(() => inflight.delete(alias)); inflight.set(alias, p); return p;
  }
  async function probeServer(alias) {
    let r = await runSsh(alias, CMD.posixProbe), os = "", claudeLine = "", probe = "posix";
    if (r.timedOut) return record(alias, { state: "offline", error: "Unreachable (timed out)", at: Date.now() }, r, probe);
    if (r.code === 255 || r.code === -1) return record(alias, { state: "offline", error: classify(r.err), at: Date.now() }, r, probe);
    const first = r.out.trim().split(/\r?\n/);
    if (r.code === 0 && /^(Linux|Darwin|FreeBSD|OpenBSD|NetBSD)$/i.test(first[0] || "")) { os = first[0].toLowerCase() === "darwin" ? "macos" : "linux"; claudeLine = (first[1] || "").trim(); }
    else {                                              // `uname` is not a thing here: assume Windows and ask PowerShell
      r = await runSsh(alias, CMD.winProbe); probe = "windows";
      if (r.code !== 0 && !r.out.trim()) return record(alias, { state: "error", error: classify(r.err) || "could not tell what this host runs", at: Date.now() }, r, probe);
      os = "windows"; claudeLine = r.out.trim().split(/\r?\n/).pop().trim();
    }
    const installed = claudeLine && claudeLine !== "NOCLAUDE" && !/not recognized|not found/i.test(claudeLine);
    return record(alias, { state: "online", os, claude: installed ? { installed: true, version: claudeLine.slice(0, 80) } : { installed: false }, at: Date.now() }, r, probe);
  }

  const brief = (st) => { if (!st) return null; const { detail, ...rest } = st; return rest; };   // the 60s list stays small; the full probe output is fetched on demand
  const snapshot = () => list().map((h) => ({ ...h, status: brief(status.get(h.alias)), busy: inflight.has(h.alias) }));
  const detail = (alias) => { const h = find(alias); if (!h) return { ok: false, error: "unknown SSH host" }; const st = status.get(alias) || null; return { ok: true, server: { alias: h.alias, host: h.host, user: h.user, port: h.port, proxied: h.proxied, key: h.key, ...("project" in h ? { project: h.project } : {}) }, status: st, history: (history.get(alias) || []).slice().reverse(), hint: st && st.state !== "online" ? hintFor(st) : "" }; };
  return { list: snapshot, detail, check, addHost, parseConfig };
}

module.exports = { createServers, parseConfig, projectFolder, validateNewHost, CMD, classify, hintFor, opensshVersion, probeOptions };
