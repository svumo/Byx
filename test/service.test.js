// The server profile (src/service): Linux (the systemd unit and environment file text, the Linux doctor checks, start.js under systemd) and macOS (the launchd plist,
// log rotation, underService, start.js under launchd), and start.js --install-service / --uninstall-service on both.
// Every outside program is a fake: no systemctl, loginctl, launchctl, sysctl, tailscale or sudo is run, and the files go to a temp home.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const S = require("../src/service/systemd.ts");
const start = require("../server/start");

const ROOT = path.join(__dirname, "..");
const P = (home) => S.servicePaths({}, home);

test("unitText: the exact unit (restart always, start limit, UMask 0077, the control group stopped together, the env file, PATH and LANG); the home stays writable", () => {
  const u = S.unitText({ node: "/opt/node/bin/node", root: "/home/me/Byx", envFile: "/home/me/.config/byx/env", path: S.servicePath({ home: "/home/me", nodeDir: "/opt/node/bin", npmBin: "/home/me/.npm-global/bin" }) });
  const lines = u.split("\n");
  for (const want of ["[Unit]", "StartLimitIntervalSec=60", "StartLimitBurst=10", "[Service]", "Type=simple", "WorkingDirectory=/home/me/Byx", "ExecStart=/opt/node/bin/node /home/me/Byx/server/server.js",
    "EnvironmentFile=/home/me/.config/byx/env", 'Environment="PATH=/home/me/.local/bin:/home/me/.npm-global/bin:/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"', 'Environment="LANG=C.UTF-8"',
    'Environment="TERM=xterm-256color"', 'Environment="COLORTERM=truecolor"', "Restart=always", "RestartSec=2", "UMask=0077", "KillMode=control-group", "TimeoutStopSec=15", "LimitNOFILE=65536", "NoNewPrivileges=yes", "[Install]", "WantedBy=default.target"]) assert.ok(lines.includes(want), "the unit has: " + want + "\n" + u);
  assert.ok(lines.indexOf("StartLimitBurst=10") < lines.indexOf("[Service]"), "the start limit is a [Unit] setting");
  assert.ok(!/ProtectHome|ProtectSystem|ReadOnlyPaths|PrivateTmp|User=|sudo/.test(u), "nothing that would make the home read-only for the agents, no other user, no sudo");
  assert.ok(u.endsWith("\n"));
});

test("unitText: paths with spaces, % and $ are quoted and escaped the way systemd reads them; a line break or a relative path is refused", () => {
  const u = S.unitText({ node: "/opt/my node/node", root: "/home/me/a b%c$d", envFile: "/home/me/.config/byx/env", path: "/usr/bin" });
  assert.match(u, /^ExecStart="\/opt\/my node\/node" "\/home\/me\/a b%%c\$\$d\/server\/server\.js"$/m);
  assert.match(u, /^WorkingDirectory=\/home\/me\/a b%%c\$d$/m, "a specifier is escaped (WorkingDirectory does not expand $)");
  assert.equal(S.execWord('/x/"q"\\y'), '"/x/\\"q\\"\\\\y"');
  assert.throws(() => S.unitText({ node: "/n", root: "/r\nExecStartPre=/bin/evil", envFile: "/e", path: "/usr/bin" }), /line break/);
  assert.throws(() => S.unitText({ node: "node", root: "/r", envFile: "/e", path: "/usr/bin" }), /absolute node/);
  assert.equal(S.servicePath({ home: "/h", nodeDir: "/usr/bin", npmBin: null }), "/h/.local/bin:/usr/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/sbin:/bin", "no duplicates, nothing empty");
});

test("envFileText: KEY=\"value\" lines for the settings given, empty ones left out; a strange name or a line break is refused", () => {
  const t = S.envFileText({ BYX_ALLOWED: "me@example.com", PORT: "8601", BYX_DATA: '/d/"x"\\$y', BYX_DEVICES: "", BYX_HOSTS: undefined });
  assert.deepEqual(t.split("\n").slice(1), ['BYX_ALLOWED="me@example.com"', 'PORT="8601"', 'BYX_DATA="/d/\\"x\\"\\\\\\$y"', ""]);
  assert.match(t.split("\n")[0], /^# /);
  assert.throws(() => S.envFileText({ "BAD NAME": "x" }), /not a variable name/);
  assert.throws(() => S.envFileText({ BYX_ALLOWED: "a\nLD_PRELOAD=/x" }), /line break/);
});

test("servicePaths: ~/.config (or an absolute XDG_CONFIG_HOME); nextSteps: the exact commands, sudo only in lines the person runs", () => {
  assert.deepEqual(S.servicePaths({}, "/h"), { unitDir: "/h/.config/systemd/user", unit: "/h/.config/systemd/user/byx.service", configDir: "/h/.config/byx", envFile: "/h/.config/byx/env" });
  assert.equal(S.servicePaths({ XDG_CONFIG_HOME: "/x" }, "/h").unit, "/x/systemd/user/byx.service"); assert.equal(S.servicePaths({ XDG_CONFIG_HOME: "rel" }, "/h").unit, "/h/.config/systemd/user/byx.service");
  const steps = S.nextSteps({ port: 8605, httpsPort: 8443, root: "/srv/my byx" }).map((s) => s.split("  #")[0].trim());
  assert.deepEqual(steps, ["systemctl --user daemon-reload", "systemctl --user enable --now byx", "sudo loginctl enable-linger $USER", "journalctl --user -u byx -f", "node '/srv/my byx/server/start.js' --enrol", "sudo tailscale set --operator=$USER", "tailscale serve --bg --https=8443 http://127.0.0.1:8605"]);
});

// start.js with fakes: a temp home, every program recorded (none really run), the real file writes through a recording secure helper.
function harness(t, o = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "byx-svc-")); t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const h = { home, dataDir: path.join(home, ".local", "state", "byx"), out: [], err: [], calls: [], saved: [], sup: null };
  h.deps = {
    env: { PATH: "/usr/bin", TAILSCALE_BIN: "ts-fake", ...(o.env || {}) }, platform: o.platform || "linux", nodeVersion: "24.1.0", home, root: "/srv/byx", dataDir: h.dataDir, nodePath: "/opt/node/bin/node", uid: o.uid === undefined ? 1000 : o.uid, user: "me",
    isTTY: false, out: (s) => h.out.push(s), err: (s) => h.err.push(s), readyMs: 300, findClaude: () => "claude", hasModule: () => true,
    readText: o.readText || ((p) => ({ "/proc/sys/fs/inotify/max_user_instances": "1024\n", "/proc/sys/fs/inotify/max_user_watches": "1048576\n", ["/sys/fs/cgroup/user.slice/user-1000.slice/user" + "@1000.service/cgroup.controllers"]: "cpuset cpu io memory pids\n" })[p] ?? null),
    isFile: o.isFile || ((p) => p === "/usr/bin/setfacl"),
    findAgent: o.findAgent || ((name, e) => (String(e.PATH).split(":").includes("/home/x") ? null : name === "claude" ? "/usr/bin/claude" : null)),
    execFile: async (file, args) => {
      h.calls.push([file, ...args]);
      assert.ok(Array.isArray(args)); assert.notEqual(file, "sudo", "Byx never runs sudo");
      const r = o.exec && o.exec(file, args); if (r instanceof Error) throw r; if (r) return { stdout: "", stderr: "", ...r };
      if (file === "ts-fake" && args[0] === "status") return { stdout: JSON.stringify({ BackendState: "Running", Self: { UserID: 7, DNSName: "box.example.ts.net.", TailscaleIPs: ["100.1.1.9"] }, User: { 7: { LoginName: "me@example.com" } }, CertDomains: ["x"] }) };
      if (file === "npm") return { stdout: "/home/me/.npm-global\n", stderr: "" };
      return { stdout: "", stderr: "" };
    },
    secure: { lockDownDir: (d) => h.saved.push(["dir", d]), writeSecretFile: (f, data) => { h.saved.push(["file", f]); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); },
      createLockedFile: (f) => { if (fs.existsSync(f)) return false; h.saved.push(["new", f]); fs.writeFileSync(f, ""); return true; }, lockDownFile: (f) => h.saved.push(["lock", f]) },
    loginShell: "/bin/zsh",
    startSupervisor: (opts) => { h.sup = opts; setImmediate(() => (o.lines || ["byx on 127.0.0.1:8601", "security: x"]).forEach((l) => opts.onLine(l))); return { stop() {}, pid: () => 1 }; },
    prompter: { ask() { throw new Error("must not ask"); }, close() {} },
  };
  h.run = (argv) => start.run(argv, h.deps);
  h.text = () => h.out.concat(h.err).join("\n");
  return h;
}

test("--install-service writes the unit and ~/.config/byx/env through the ACL helper, runs no systemctl and no sudo, and prints the next steps", { skip: process.platform === "win32" && "systemd and launchd files hold POSIX paths and only exist on Linux and macOS" }, async (t) => {
  const h = harness(t, { env: { BYX_ALLOWED: "Me@Example.com", PORT: "8609", BYX_DEVICES: "phone" } });
  const r = await h.run(["--install-service"]); assert.equal(r.code, 0, h.text());
  const p = P(h.home);
  assert.deepEqual(h.saved, [["dir", p.configDir], ["file", p.envFile], ["file", p.unit], ["dir", h.dataDir]], "owner-only: the config folder, the env file, the unit and the data folder");
  assert.deepEqual(fs.readFileSync(p.envFile, "utf8").split("\n").slice(1, -1), ['BYX_ALLOWED="me@example.com"', 'PORT="8609"', 'BYX_DATA="' + h.dataDir.replace(/\\/g, "\\\\") + '"', 'BYX_DEVICES="phone"']);
  const unit = fs.readFileSync(p.unit, "utf8");
  assert.match(unit, /^ExecStart=\/opt\/node\/bin\/node --require \/srv\/byx\/server\/ts-hook\.js \/srv\/byx\/server\/server\.js$/m, "on the pre-stripped TypeScript by default"); assert.match(unit, /^EnvironmentFile=.*\/\.config\/byx\/env$/m); assert.match(unit, /PATH=[^"]*\/\.local\/bin:\/home\/me\/\.npm-global\/bin:\/opt\/node\/bin:/);
  assert.ok(!h.calls.some((c) => c[0] === "systemctl" || c[0] === "loginctl" || c[0] === "sudo"), "nothing is started or enabled: " + JSON.stringify(h.calls));
  for (const s of ["systemctl --user daemon-reload", "systemctl --user enable --now byx", "sudo loginctl enable-linger $USER", "journalctl --user -u byx -f", "/srv/byx/server/start.js --enrol", "sudo tailscale set --operator=$USER", "tailscale serve --bg --https=8443 http://127.0.0.1:8609"]) assert.ok(h.text().includes(s), "prints: " + s);
  assert.equal(h.sup, null, "the server is not started from here");
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts["install-service"], "node server/start.js --install-service");
  const again = await h.run(["--install-service"]); assert.equal(again.code, 0); assert.match(h.text(), /Updated .*byx\.service/);
});

test("--install-service takes the login from config.json when the environment has none, and refuses with no login, as root, and off Linux", async (t) => {
  const h = harness(t); fs.mkdirSync(h.dataDir, { recursive: true }); fs.writeFileSync(path.join(h.dataDir, "config.json"), JSON.stringify({ allowed: ["cfg@example.com"], port: 8611, projects: "/p", hosts: ["box.example.ts.net"] }));
  assert.equal((await h.run(["--install-service"])).code, 0, h.text());
  assert.match(fs.readFileSync(P(h.home).envFile, "utf8"), /BYX_ALLOWED="cfg@example\.com"\nPORT="8611"\n[^]*BYX_PROJECTS="\/p"\nBYX_HOSTS="box\.example\.ts\.net"/);
  const none = harness(t); const r = await none.run(["--install-service"]); assert.equal(r.code, 1); assert.match(none.text(), /No allowed login/); assert.equal(fs.existsSync(P(none.home).unit), false);
  const root = harness(t, { uid: 0, env: { BYX_ALLOWED: "a@example.com" } }); assert.equal((await root.run(["--install-service"])).code, 1); assert.match(root.text(), /Refusing to install Byx as root/); assert.equal(fs.existsSync(P(root.home).unit), false);
  const win = harness(t, { platform: "win32", env: { BYX_ALLOWED: "a@example.com" } }); assert.equal((await win.run(["--install-service"])).code, 2); assert.match(win.text(), /is for Linux \(a systemd user service\) and macOS/); assert.equal(win.calls.length, 0);
  assert.equal((await win.run(["--uninstall-service"])).code, 2, "Windows: uninstall refused too");
  assert.equal((await harness(t).run(["--install-service", "--doctor"])).code, 2, "one at a time");
});

test("--uninstall-service stops and disables the unit (systemctl --user, never sudo), removes both files and keeps the data; not installed: says so and runs nothing", async (t) => {
  const h = harness(t, { env: { BYX_ALLOWED: "a@example.com" } }); await h.run(["--install-service"]); h.calls.length = 0;
  fs.mkdirSync(h.dataDir, { recursive: true }); fs.writeFileSync(path.join(h.dataDir, "keep.json"), "{}");
  const r = await h.run(["--uninstall-service"]); assert.equal(r.code, 0, h.text());
  assert.deepEqual(h.calls, [["systemctl", "--user", "disable", "--now", "byx.service"], ["systemctl", "--user", "daemon-reload"]]);
  assert.equal(fs.existsSync(P(h.home).unit), false); assert.equal(fs.existsSync(P(h.home).envFile), false); assert.equal(fs.existsSync(P(h.home).configDir), false, "the empty config folder goes too");
  assert.ok(fs.existsSync(path.join(h.dataDir, "keep.json")), "the data stays"); assert.match(h.text(), /disable-linger/);
  h.calls.length = 0; h.out.length = 0; assert.equal((await h.run(["--uninstall-service"])).code, 0); assert.match(h.text(), /not installed/); assert.deepEqual(h.calls, []);
  const f = harness(t, { env: { BYX_ALLOWED: "a@example.com" }, exec: (file, a) => (file === "systemctl" && a[1] === "disable" ? Object.assign(new Error("x"), { stderr: "Failed to connect to bus" }) : null) });
  await f.run(["--install-service"]); assert.equal((await f.run(["--uninstall-service"])).code, 0); assert.match(f.text(), /did not work \(Failed to connect to bus\)/); assert.equal(fs.existsSync(P(f.home).unit), false, "the files go even so");
});

test("--doctor on Linux: whois as this user, the agents on the service's PATH, the data folder, lingering and the unit; it reports only and changes nothing", async (t) => {
  const h = harness(t, { exec: (file, a) => (file === "ts-fake" && a[0] === "whois" ? { stdout: JSON.stringify({ UserProfile: { LoginName: "me@example.com" } }) } : file === "loginctl" ? { stdout: "Linger=yes\n" } : file === "systemctl" ? { stdout: "active\n" } : null) });
  let r = await h.run(["--doctor"]); assert.equal(r.code, 0);
  const by = (id) => r.checks.find((c) => c.id === id) || {};
  assert.equal(by("whois").status, "ok"); assert.ok(h.calls.some((c) => c.join(" ") === "ts-fake whois --json 100.1.1.9"), "whois asked about this machine's own address");
  assert.ok(h.calls.some((c) => c.join(" ") === "loginctl show-user me --property=Linger")); assert.equal(by("linger").status, "ok");
  assert.equal(by("agent-claude").status, "ok"); assert.match(by("agent-copilot").text, /not found \(optional\)/);
  assert.equal(by("unit").status, "warn"); assert.match(by("unit").text, /npm run install-service/);
  assert.equal(by("data").status, "warn"); assert.match(by("data").text, /does not exist yet/);
  for (const id of ["acl", "inotify", "cgroup"]) assert.equal(by(id).status, "ok", id + ": " + by(id).text);
  assert.equal(fs.existsSync(h.dataDir), false, "the doctor made no folder"); assert.ok(!fs.existsSync(path.join(h.home, ".config")), "and wrote no file");
  assert.ok(!h.calls.some((c) => /enable|start|set|serve|daemon-reload/.test(c.slice(1).join(" ")) && c[0] !== "npm"), "it never changes anything: " + JSON.stringify(h.calls));

  const bad = harness(t, { readText: (p) => (/max_user_instances/.test(p) ? "128\n" : /max_user_watches/.test(p) ? "65536" : /cgroup\.controllers/.test(p) ? "memory pids\n" : null), isFile: () => false, exec: (file, a) => (file === "ts-fake" && a[0] === "whois" ? Object.assign(new Error("x"), { stderr: "Access denied: whois access denied" }) : file === "loginctl" ? { stdout: "Linger=no\n" } : null),
    findAgent: (name, e) => (name === "claude" && !String(e.PATH).includes(".local/bin") ? "/home/me/odd/claude" : null) });
  r = await bad.run(["--doctor"]); assert.equal(r.code, 0, "warnings only");
  assert.match(by("whois").text, /does not work as me \(Access denied[^)]*\)[^]*sudo tailscale set --operator=me/);
  assert.match(by("linger").text, /Lingering is off[^]*sudo loginctl enable-linger me/);
  assert.match(by("agent-claude").text, /on your PATH but not on the service's/);
  assert.match(by("acl").text, /sudo apt install acl/);
  assert.match(by("inotify").text, /max_user_instances is 128 \(want 1024\), fs\.inotify\.max_user_watches is 65536 \(want 1048576\)[^]*90-byx\.conf/);
  assert.match(by("cgroup").text, /does not delegate cpu/);
  assert.ok(!bad.calls.some((c) => c[0] === "sysctl" || c[0] === "setfacl" || c[0] === "apt"), "the doctor fixes nothing itself");

  if (process.platform !== "win32") {      // real file modes: only meaningful where they exist
    const ok = harness(t, { uid: REAL_UID }); fs.mkdirSync(ok.dataDir, { recursive: true }); require("../server/secure-file").lockDownDir(ok.dataDir);
    r = await ok.run(["--doctor"]); assert.equal(by("data").status, "ok", by("data").text);
  }
  const win = harness(t, { platform: "win32" }); r = await win.run(["--doctor"]); assert.equal(by("linger").id, undefined, "Windows: no server-profile checks");
  const svc = harness(t, { env: { BYX_ALLOWED: "a@example.com" } }); await svc.run(["--install-service"]); svc.out.length = 0;
  await svc.run(["--doctor"]); assert.match(svc.text(), /No config\.json: the service reads its settings from .*byx[\\/]env/); assert.doesNotMatch(svc.text(), /No config yet/);
});

test("under systemd (INVOCATION_ID) npm start logs to stdout for the journal, keeps no server.log and does not say to leave a window open", async (t) => {
  const h = harness(t, { env: { BYX_ALLOWED: "a@example.com", INVOCATION_ID: "abc123" }, lines: ["byx on 127.0.0.1:8601", "some server line", "security: x"] });
  const r = await h.run(["--yes"]); assert.equal(r.code, 0, h.text());
  assert.equal(h.sup.logFile, null); assert.ok(h.out.includes("some server line"), "the server's lines are echoed to stdout");
  assert.doesNotMatch(h.text(), /Leave this window open/); assert.match(h.text(), /journalctl --user -u byx -f/);
  const desk = harness(t, { env: { BYX_ALLOWED: "a@example.com" } }); await desk.run(["--yes"]);
  assert.equal(desk.sup.logFile, path.join(desk.dataDir, "server.log")); assert.match(desk.text(), /Leave this window open/); assert.ok(!desk.out.includes("byx on 127.0.0.1:8601"), "the desktop console stays short");
});

// ---- macOS: the launchd user agent (src/service/launchd.ts, profile.ts, logrotate.ts)
const L = require("../src/service/launchd.ts");
const PR = require("../src/service/profile.ts");
const LR = require("../src/service/logrotate.ts");
const TX = require("../src/terminals/tmux.ts");
const A = (home) => L.agentPaths(home);
const plistIn = (o = {}) => ({ node: "/usr/local/bin/node", root: "/Users/you/byx", home: "/Users/you", loginShell: "/bin/zsh", path: L.servicePathDarwin({ home: "/Users/you", nodeDir: "/usr/local/bin", npmBin: "/Users/you/.npm-global/bin" }),
  log: "/Users/you/Library/Logs/byx/byx.log", maxFiles: 24576, vars: { BYX_ALLOWED: "me@example.com", PORT: "8601", BYX_DATA: "/Users/you/Library/Application Support/byx", BYX_DEVICES: "", BYX_HOSTS: undefined }, ...o });

test("plistText: the exact agent (label, node server.js, the settings in EnvironmentVariables, kept alive, Interactive, Umask 077, 15 s to stop, open files, the log); no AbandonProcessGroup", () => {
  const u = L.plistText(plistIn());
  assert.equal(u, [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    "<!-- Byx: written by npm run install-service. Run that again after changing a setting, then launchctl bootout gui/UID/com.byx.server and launchctl bootstrap gui/UID with this file (launchd reads it only then). npm run uninstall-service removes it. -->",
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key><string>com.byx.server</string>",
    "  <key>ProgramArguments</key>",
    "  <array>",
    "    <string>/usr/local/bin/node</string>",
    "    <string>/Users/you/byx/server/server.js</string>",
    "  </array>",
    "  <key>WorkingDirectory</key><string>/Users/you/byx</string>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    "    <key>PATH</key><string>/Users/you/.local/bin:/Users/you/.npm-global/bin:/usr/local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/opt/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>",
    "    <key>HOME</key><string>/Users/you</string>",
    "    <key>SHELL</key><string>/bin/zsh</string>",
    "    <key>LANG</key><string>en_US.UTF-8</string>",
    "    <key>TERM</key><string>xterm-256color</string>",
    "    <key>COLORTERM</key><string>truecolor</string>",
    "    <key>BYX_PROFILE</key><string>server</string>",
    "    <key>BYX_ALLOWED</key><string>me@example.com</string>",
    "    <key>PORT</key><string>8601</string>",
    "    <key>BYX_DATA</key><string>/Users/you/Library/Application Support/byx</string>",
    "  </dict>",
    "  <key>RunAtLoad</key><true/>",
    "  <key>KeepAlive</key><true/>",
    "  <key>ThrottleInterval</key><integer>5</integer>",
    "  <key>ProcessType</key><string>Interactive</string>",
    "  <key>Umask</key><integer>63</integer>",
    "  <key>ExitTimeOut</key><integer>15</integer>",
    "  <key>SoftResourceLimits</key>", "  <dict>", "    <key>NumberOfFiles</key><integer>24576</integer>", "  </dict>",
    "  <key>HardResourceLimits</key>", "  <dict>", "    <key>NumberOfFiles</key><integer>24576</integer>", "  </dict>",
    "  <key>StandardOutPath</key><string>/Users/you/Library/Logs/byx/byx.log</string>",
    "  <key>StandardErrorPath</key><string>/Users/you/Library/Logs/byx/byx.log</string>",
    "</dict>",
    "</plist>",
    "",
  ].join("\n"));
  assert.ok(!/AbandonProcessGroup|UserName|sudo/.test(u), "no AbandonProcessGroup (it would leak Chrome), no other user, no sudo");
  const comments = u.match(/<!--([^]*?)-->/g) || []; assert.ok(comments.every((c) => !c.slice(4, -3).includes("--")), "an XML comment may not hold a double dash");
});

test("plistText: & < > \" ' are escaped, a space, % and $ stay as they are; a line break, a control character, a relative path, a strange name or an override of a fixed variable is refused", () => {
  const u = L.plistText(plistIn({ root: "/Users/you/a b&c<d>%e$f'g\"h", vars: { BYX_ALLOWED: "a@example.com", BYX_PROJECTS: "/Users/you/my $projects %x" } }));
  assert.match(u, /^ {4}<string>\/Users\/you\/a b&amp;c&lt;d&gt;%e\$f&apos;g&quot;h\/server\/server\.js<\/string>$/m);
  assert.match(u, /^ {2}<key>WorkingDirectory<\/key><string>\/Users\/you\/a b&amp;c&lt;d&gt;%e\$f&apos;g&quot;h<\/string>$/m);
  assert.match(u, /<key>BYX_PROJECTS<\/key><string>\/Users\/you\/my \$projects %x<\/string>/);
  assert.equal(L.xmlEscape("<&>\"'"), "&lt;&amp;&gt;&quot;&apos;");
  assert.throws(() => L.plistText(plistIn({ root: "/r\n</string><key>Evil</key>" })), /line break or a control character/);
  assert.throws(() => L.plistText(plistIn({ vars: { BYX_ALLOWED: "a@example.com\u0001" } })), /control character/);
  assert.doesNotThrow(() => L.plistText(plistIn({ vars: { BYX_ALLOWED: "a\tb" } })), "a tab is allowed");
  assert.throws(() => L.plistText(plistIn({ node: "node" })), /absolute node/);
  assert.throws(() => L.plistText(plistIn({ log: "byx.log" })), /absolute log/);
  assert.throws(() => L.plistText(plistIn({ vars: { "BAD NAME": "x" } })), /not a variable name/);
  assert.throws(() => L.plistText(plistIn({ vars: { PATH: "/evil" } })), /set by the plist itself/);
  assert.throws(() => L.plistText(plistIn({ maxFiles: 0 })), /open files/);
});

test("launchd: the paths, the PATH (Homebrew both prefixes, MacPorts), NumberOfFiles = min(65536, kern.maxfilesperproc) with a fallback, and the next steps", () => {
  assert.deepEqual(A("/Users/you"), { agentDir: "/Users/you/Library/LaunchAgents", plist: "/Users/you/Library/LaunchAgents/com.byx.server.plist", logDir: "/Users/you/Library/Logs/byx", log: "/Users/you/Library/Logs/byx/byx.log" });
  assert.equal(L.servicePathDarwin({ home: "/h", nodeDir: "/usr/local/bin", npmBin: null }), "/h/.local/bin:/usr/local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/opt/local/bin:/usr/bin:/bin:/usr/sbin:/sbin", "no duplicates, nothing empty");
  assert.equal(L.maxFiles("24576\n"), 24576); assert.equal(L.maxFiles("1048576"), 65536, "clamped to 65536"); assert.equal(L.maxFiles("10240"), 10240);
  for (const bad of [null, "", "abc", "-5", "12", "1e9"]) assert.equal(L.maxFiles(bad), 10240, "fallback for " + JSON.stringify(bad));
  const steps = L.nextStepsDarwin({ port: 8605, httpsPort: 8443, root: "/Users/you/my byx", loaded: false }).map((s) => s.split("  #")[0].trim());
  assert.deepEqual(steps, ["launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.byx.server.plist", "launchctl print gui/$(id -u)/com.byx.server", "tail -f ~/Library/Logs/byx/byx.log", "node '/Users/you/my byx/server/start.js' --enrol", "tailscale serve --bg --https=8443 http://127.0.0.1:8605"]);
  assert.match(L.nextStepsDarwin({ port: 1, httpsPort: 2, root: "/r", loaded: true })[0], /^launchctl bootout gui\/\$\(id -u\)\/com\.byx\.server /);
  assert.ok(!L.nextStepsDarwin({ port: 1, httpsPort: 2, root: "/r", loaded: true }).some((s) => /sudo/.test(s)), "no sudo on macOS");
});

test("underService: systemd (INVOCATION_ID) or Byx's own launchd agent (XPC_SERVICE_NAME=com.byx.server), not another launchd job; tmux's server profile follows", () => {
  assert.equal(PR.underService({ INVOCATION_ID: "x" }), true); assert.equal(PR.underService({ XPC_SERVICE_NAME: "com.byx.server" }), true);
  assert.equal(PR.underService({ XPC_SERVICE_NAME: "application.com.apple.Terminal.123" }), false, "Terminal.app sets XPC_SERVICE_NAME too"); assert.equal(PR.underService({}), false);
  assert.equal(PR.underLaunchd({ XPC_SERVICE_NAME: "com.byx.server" }), true); assert.equal(PR.underLaunchd({ INVOCATION_ID: "x" }), false);
  assert.equal(TX.serverProfile({ XPC_SERVICE_NAME: "com.byx.server" }), true); assert.equal(TX.serverProfile({ XPC_SERVICE_NAME: "0" }), false);
});

test("--install-service on macOS writes the log (owner-only before launchd opens it) and the plist through secure-file, locks the data folder, runs no launchctl and no sudo", { skip: process.platform === "win32" && "systemd and launchd files hold POSIX paths and only exist on Linux and macOS" }, async (t) => {
  const h = harness(t, { platform: "darwin", env: { BYX_ALLOWED: "Me@Example.com", PORT: "8609", BYX_DEVICES: "phone" }, exec: (file) => (file === "/usr/sbin/sysctl" ? { stdout: "24576\n" } : null) });
  const r = await h.run(["--install-service"]); assert.equal(r.code, 0, h.text());
  const p = A(h.home);
  assert.deepEqual(h.saved, [["dir", p.logDir], ["new", p.log], ["file", p.plist], ["dir", h.dataDir]], "owner-only: the log folder, the log, the plist and the data folder");
  const plist = fs.readFileSync(p.plist, "utf8");
  assert.match(plist, /<key>BYX_ALLOWED<\/key><string>me@example\.com<\/string>/); assert.match(plist, /<key>PORT<\/key><string>8609<\/string>/); assert.match(plist, /<key>BYX_DEVICES<\/key><string>phone<\/string>/);
  assert.match(plist, /<string>\/opt\/node\/bin\/node<\/string>\n {4}<string>--require<\/string>\n {4}<string>\/srv\/byx\/server\/ts-hook\.js<\/string>\n {4}<string>\/srv\/byx\/server\/server\.js<\/string>/, "on the pre-stripped TypeScript by default"); assert.match(plist, /<integer>24576<\/integer>/); assert.match(plist, /<key>SHELL<\/key><string>\/bin\/zsh<\/string>/);
  assert.match(plist, /<key>PATH<\/key><string>[^<]*\/\.local\/bin:\/home\/me\/\.npm-global\/bin:\/opt\/node\/bin:\/opt\/homebrew\/bin:/);
  assert.ok(!h.calls.some((c) => /launchctl|sudo|systemctl/.test(c[0])), "nothing is loaded or started: " + JSON.stringify(h.calls));
  assert.ok(h.calls.some((c) => c.join(" ") === "/usr/sbin/sysctl -n kern.maxfilesperproc"), "the open-files limit is asked of sysctl by its absolute path");
  for (const s of ["launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.byx.server.plist", "launchctl print gui/$(id -u)/com.byx.server", "tail -f ~/Library/Logs/byx/byx.log", "/srv/byx/server/start.js --enrol", "tailscale serve --bg --https=8443 http://127.0.0.1:8609", "launchctl kickstart -k gui/$(id -u)/com.byx.server", "Login Items", "Keychain"]) assert.ok(h.text().includes(s), "prints: " + s);
  assert.match(h.text(), /Changed a setting later[^\n]*npm run install-service  again, then  launchctl bootout gui\/\$\(id -u\)\/com\.byx\.server  and  launchctl bootstrap /, "a changed setting needs bootout and bootstrap: kickstart -k keeps the loaded plist");
  assert.doesNotMatch(h.text().split("Changed a setting later")[0], /launchctl bootout/, "a first install has nothing to unload (the steps start with bootstrap)"); assert.doesNotMatch(h.text(), /^\s+sudo /m, "no step runs sudo on macOS");
  assert.equal(fs.existsSync(servicePathsUnit(h.home)), false, "no systemd unit on macOS"); assert.equal(h.sup, null, "the server is not started from here");
  h.saved.length = 0; h.out.length = 0;
  const again = await h.run(["--install-service"]); assert.equal(again.code, 0);
  assert.deepEqual(h.saved.slice(0, 2), [["dir", p.logDir], ["lock", p.log]], "an existing log is locked down again, not replaced"); assert.match(h.text(), /Updated .*com\.byx\.server\.plist/); assert.match(h.text(), /launchctl bootout gui\/\$\(id -u\)\/com\.byx\.server/);
  const nosys = harness(t, { platform: "darwin", env: { BYX_ALLOWED: "a@example.com" }, exec: (file) => (file === "/usr/sbin/sysctl" ? new Error("ENOENT") : null) });
  assert.equal((await nosys.run(["--install-service"])).code, 0); assert.match(fs.readFileSync(A(nosys.home).plist, "utf8"), /<integer>10240<\/integer>/, "sysctl did not answer: the fallback");
  const root = harness(t, { platform: "darwin", uid: 0, env: { BYX_ALLOWED: "a@example.com" } }); assert.equal((await root.run(["--install-service"])).code, 1); assert.match(root.text(), /Refusing to install Byx as root/); assert.equal(fs.existsSync(A(root.home).plist), false);
  const none = harness(t, { platform: "darwin" }); assert.equal((await none.run(["--install-service"])).code, 1); assert.match(none.text(), /No allowed login/); assert.equal(fs.existsSync(A(none.home).plist), false);
  const bad = harness(t, { platform: "darwin", env: { BYX_ALLOWED: "a@example.com", BYX_PROJECTS: "/p\n</string>" } }); assert.equal((await bad.run(["--install-service"])).code, 1); assert.match(bad.text(), /control character/); assert.equal(fs.existsSync(A(bad.home).plist), false, "nothing written");
});
const servicePathsUnit = (home) => P(home).unit;

test("--uninstall-service on macOS: launchctl bootout gui/<uid>/com.byx.server (never sudo), removes the plist, keeps the log folder and the data; not loaded or not installed is fine", async (t) => {
  const h = harness(t, { platform: "darwin", env: { BYX_ALLOWED: "a@example.com" } }); await h.run(["--install-service"]); h.calls.length = 0;
  fs.mkdirSync(h.dataDir, { recursive: true }); fs.writeFileSync(path.join(h.dataDir, "keep.json"), "{}");
  const r = await h.run(["--uninstall-service"]); assert.equal(r.code, 0, h.text());
  assert.deepEqual(h.calls, [["/bin/launchctl", "bootout", "gui/1000/com.byx.server"]]);
  assert.equal(fs.existsSync(A(h.home).plist), false); assert.ok(fs.existsSync(A(h.home).log), "the log stays"); assert.ok(fs.existsSync(path.join(h.dataDir, "keep.json")), "the data stays");
  assert.match(h.text(), /Stopped and unloaded com\.byx\.server/); assert.match(h.text(), /are kept/);
  h.calls.length = 0; h.out.length = 0; assert.equal((await h.run(["--uninstall-service"])).code, 0); assert.match(h.text(), /not installed/); assert.deepEqual(h.calls, []);
  const off = harness(t, { platform: "darwin", env: { BYX_ALLOWED: "a@example.com" }, exec: (file) => (file === "/bin/launchctl" ? Object.assign(new Error("x"), { stderr: "Boot-out failed: 3: No such process" }) : null) });
  await off.run(["--install-service"]); off.err.length = 0; assert.equal((await off.run(["--uninstall-service"])).code, 0); assert.match(off.text(), /was not loaded/); assert.deepEqual(off.err, [], "not loaded is not an error"); assert.equal(fs.existsSync(A(off.home).plist), false);
  const odd = harness(t, { platform: "darwin", env: { BYX_ALLOWED: "a@example.com" }, exec: (file) => (file === "/bin/launchctl" ? Object.assign(new Error("x"), { stderr: "Boot-out failed: 5: Input/output error" }) : null) });
  await odd.run(["--install-service"]); assert.equal((await odd.run(["--uninstall-service"])).code, 0); assert.match(odd.text(), /did not work \(Boot-out failed: 5[^)]*\); removing the plist anyway/); assert.equal(fs.existsSync(A(odd.home).plist), false);
});

test("macOS: --doctor says the service reads its settings from the plist; under launchd npm start logs to stdout and points at ~/Library/Logs/byx/byx.log", async (t) => {
  const svc = harness(t, { platform: "darwin", env: { BYX_ALLOWED: "a@example.com" } }); await svc.run(["--install-service"]); svc.out.length = 0;
  const r = await svc.run(["--doctor"]); assert.equal(r.code, 0); assert.match(svc.text(), /No config\.json: the service reads its settings from .*com\.byx\.server\.plist/); assert.equal(r.checks.find((c) => c.id === "linger"), undefined, "no Linux checks on macOS");
  const h = harness(t, { platform: "darwin", env: { BYX_ALLOWED: "a@example.com", XPC_SERVICE_NAME: "com.byx.server" }, lines: ["byx on 127.0.0.1:8601", "some server line", "security: x"] });
  assert.equal((await h.run(["--yes"])).code, 0, h.text());
  assert.equal(h.sup.logFile, null); assert.ok(h.out.includes("some server line")); assert.doesNotMatch(h.text(), /Leave this window open|journalctl/);
  assert.ok(h.text().includes("tail -f " + A(h.home).log), h.text());
});

test("log rotation (unit): only fd 1 that is the agent's own regular log, past the limit; old .1 removed, copy made exclusively and locked through secure-file, then fd 1 truncated", () => {
  const calls = [], st = (o) => ({ isFile: () => true, size: 10, dev: 1, ino: 7, ...o });
  const mk = (out, file, fail) => ({ fstatSync: (fd) => { calls.push(["fstat", fd]); if (out instanceof Error) throw out; return out; }, statSync: () => { if (file instanceof Error) throw file; return file; },
    rmSync: (p, o) => calls.push(["rm", p, o.force]), copyFileSync: (a, b, m) => { if (fail) throw Object.assign(new Error("x"), { code: fail }); calls.push(["copy", a, b, m]); }, ftruncateSync: (fd, n) => calls.push(["truncate", fd, n]), renameSync: (a, b) => calls.push(["rename", a, b]) });
  const secure = { lockDownFile: (f) => calls.push(["lock", f]) }, log = "/Users/you/Library/Logs/byx/byx.log";
  assert.equal(LR.rotateOnce({ log, secure, fs: mk(st({ isFile: () => false, size: 1e9 }), st()) }), "not-a-file", "a pipe or a terminal: nothing");
  assert.equal(LR.rotateOnce({ log, secure, fs: mk(new Error("EBADF"), st()) }), "not-a-file");
  assert.equal(LR.rotateOnce({ log, secure, fs: mk(st({ size: 1e9 }), st({ ino: 8 })) }), "other-file", "stdout is some other file: left alone");
  assert.equal(LR.rotateOnce({ log, secure, fs: mk(st({ size: 1e9 }), new Error("ENOENT")) }), "other-file");
  assert.equal(LR.rotateOnce({ log, secure, fs: mk(st({ size: LR.ROTATE_BYTES }), st()) }), "small", "20 MB is not past the limit");
  calls.length = 0;
  assert.equal(LR.rotateOnce({ log, secure, fs: mk(st({ size: LR.ROTATE_BYTES + 1 }), st()) }), "rotated");
  assert.deepEqual(calls, [["fstat", 1], ["rm", log + ".1.tmp", true], ["copy", log, log + ".1.tmp", fs.constants.COPYFILE_EXCL], ["lock", log + ".1.tmp"], ["rename", log + ".1.tmp", log + ".1"], ["truncate", 1, 0]]);
  calls.length = 0;
  assert.equal(LR.rotateOnce({ log, secure, fs: mk(st({ size: 1e9 }), st(), "ENOSPC") }), "failed: ENOSPC"); assert.ok(!calls.some((c) => c[0] === "truncate" || c[0] === "rename" || (c[0] === "rm" && c[1] === log + ".1")), "a failed copy never truncates the log and keeps the previous .1");
  assert.equal(LR.startLogRotation({ env: {}, home: "/h", secure }), null, "not under Byx's launchd agent: no rotation");
  assert.equal(LR.startLogRotation({ env: { INVOCATION_ID: "x" }, home: "/h", secure }), null, "systemd's journal rotates itself");
  const src = fs.readFileSync(path.join(ROOT, "src/service/logrotate.ts"), "utf8").replace(/\/\/[^\n]*/g, ""); assert.doesNotMatch(src, /chmod/, "SG-6: no chmod outside secure-file.js");
});

test("log rotation (real file): the log is copied to byx.log.1 (owner-only) and the open descriptor is truncated; the next append lands at the start", { skip: process.platform === "win32" && "inode numbers and O_APPEND semantics are POSIX" }, (t) => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "byx-rot-")); t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  const log = path.join(d, "byx.log"), old = log + ".1"; fs.writeFileSync(old, "older", { mode: 0o644 }); fs.chmodSync(old, 0o644);
  const fd = fs.openSync(log, "a", 0o600); t.after(() => { try { fs.closeSync(fd); } catch { /* closed */ } });
  fs.writeSync(fd, "x".repeat(2000) + "\n");
  assert.equal(LR.rotateOnce({ log, fd, limit: 1000, secure: require("../server/secure-file") }), "rotated");
  assert.equal(fs.readFileSync(old, "utf8"), "x".repeat(2000) + "\n"); assert.equal(fs.statSync(old).mode & 0o077, 0, "the copy is owner-only");
  assert.equal(fs.statSync(log).size, 0);
  fs.writeSync(fd, "next\n"); assert.equal(fs.readFileSync(log, "utf8"), "next\n", "O_APPEND: the next line is at the start, no hole");
  assert.equal(LR.rotateOnce({ log, fd, limit: 1000, secure: require("../server/secure-file") }), "small");
});

test("startup check: under a service the projects root is listed (readdir only) and the result written owner-only to startup-checks.json; EPERM is recorded, never thrown", () => {
  const written = [], secure = { writeSecretFile: (f, data) => written.push([f, JSON.parse(data)]) };
  let r = PR.writeStartupChecks({ dataDir: "/d", root: "/Users/you/Developer", secure, readdir: () => [], now: () => 5 });
  assert.deepEqual(r, { check: { at: 5, root: "/Users/you/Developer", ok: true } });
  assert.deepEqual(written[0], [path.join("/d", "startup-checks.json"), { version: 1, projects: { at: 5, root: "/Users/you/Developer", ok: true } }]);
  r = PR.writeStartupChecks({ dataDir: "/d", root: "/Users/you/Documents/x", secure, readdir: () => { throw Object.assign(new Error("denied"), { code: "EPERM" }); }, now: () => 6 });
  assert.deepEqual(r.check, { at: 6, root: "/Users/you/Documents/x", ok: false, code: "EPERM" }); assert.equal(written[1][1].projects.code, "EPERM");
  r = PR.writeStartupChecks({ dataDir: "/d", root: "/x", secure: { writeSecretFile: () => { throw new Error("disk full"); } }, readdir: () => [] }); assert.equal(r.check.ok, true); assert.match(r.error, /disk full/);
  const server = fs.readFileSync(path.join(ROOT, "server", "server.js"), "utf8");
  assert.match(server, /if \(UNDER_SERVICE\) \{ const r = SERVICE\.writeStartupChecks\(/, "server.js runs it under a service only"); assert.match(server, /startLogRotation\(/);
});

// ---- macOS doctor (src/service/doctor.ts darwinChecks): every program a fake, every file mode a fake, so it runs on any host
const DR = require("../src/service/doctor.ts");
// The data-folder check compares the real folder's owner with the uid the doctor is given: a test that makes a real folder passes this user's own (the fakes use 1000).
const REAL_UID = typeof process.getuid === "function" ? process.getuid() : 1000;
function macDoctor(t, o = {}) {
  const env = { BYX_ALLOWED: "a@example.com", ...(o.env || {}) }, U = o.uid === undefined ? 1000 : o.uid;      // o.uid: the real one, for a test that makes a real data folder
  const h0 = harness(t, { platform: "darwin", env, uid: U, exec: (file, a) => {
    const k = [file, ...a].join(" "), f = o.exec && o.exec(k); if (f !== undefined) return f;
    if (a[0] === "whois") return { stdout: JSON.stringify({ UserProfile: { LoginName: "a@example.com" } }) };
    if (a[0] === "version") return { stdout: "1.76.1\n  tailscale commit: x\n" };
    if (k === "/bin/launchctl print-disabled gui/" + U) return { stdout: 'disabled services = {\n\t"com.apple.x" => disabled\n\t"com.byx.server" => enabled\n}\n' };
    if (k === "/bin/launchctl print gui/" + U + "/com.byx.server") return { stdout: "gui/" + U + "/com.byx.server = {\n\tactive count = 1\n\tstate = running\n\tpid = 4242\n}\n" };
    if (k === "/bin/launchctl print gui/" + U) return { stdout: "gui/" + U + " = {\n}\n" };
    if (k === "/bin/launchctl limit maxfiles") return { stdout: "\tmaxfiles    256            unlimited      \n" };
    if (k === "/usr/sbin/sysctl -n kern.maxfilesperproc") return { stdout: "24576\n" };
    if (k === "/usr/sbin/sysctl -n sysctl.proc_translated") return { stdout: "0\n" };
    if (k === "/usr/bin/pmset -g") return { stdout: "System-wide power settings:\nCurrently in use:\n standby              0\n sleep                0\n displaysleep         10\n" };
    if (file === "/usr/bin/xattr") return Object.assign(new Error("No such xattr: com.apple.quarantine"), { code: 1 });
    if (file === "/bin/ls") return { stdout: "drwx------  2 me  staff  64 Nov 25 10:00 " + a[1] + "\n" };
    if (a[0] === "-V") return { stdout: "tmux 3.5a\n" };
    return null;
  } });
  const h = h0, home = h.home, A0 = L.agentPaths(home), root = "/Users/me/byx", arch = o.arch || "arm64";
  const prebuild = root + "/node_modules/@lydell/node-pty-darwin-" + arch, dir = prebuild + "/prebuilds/darwin-" + arch;
  const files = { [A0.plist]: o.plist === undefined ? "<plist><key>NumberOfFiles</key><integer>24576</integer></plist>" : o.plist,
    [path.join(h.dataDir, "startup-checks.json")]: o.startup === undefined ? JSON.stringify({ version: 1, projects: { at: Date.UTC(2026, 10, 25, 9, 30), root: home + "/Developer", ok: true } }) : o.startup };
  const isFiles = new Set([A0.plist, "/opt/homebrew/bin/tmux", ...(o.isFiles || [])].filter((f) => !(o.notFiles || []).includes(f)));
  const stats = { [A0.logDir]: { mode: 0o40700, dir: true, file: false }, [A0.log]: { mode: 0o100600, dir: false, file: true }, [prebuild]: { mode: 0o40755, dir: true, file: false },
    [dir + "/pty.node"]: { mode: 0o100644, dir: false, file: true }, [dir + "/spawn-helper"]: { mode: 0o100755, dir: false, file: true }, ...(o.stats || {}) };
  Object.assign(h.deps, { root, arch, readText: (p) => (files[p] === null ? null : files[p] ?? null), isFile: (p) => isFiles.has(p), stat: (p) => stats[p] || null,
    findAgent: (name, e) => (name === "claude" && (":" + String(e.PATH) + ":").includes(":" + home + "/.local/bin:") ? home + "/.local/bin/claude" : null) });      // (not split on ":": a Windows home has a drive colon)
  h.by = (r, id) => r.checks.find((c) => c.id === id) || {};
  h.helper = dir + "/spawn-helper"; h.pty = dir + "/pty.node"; h.prebuild = prebuild;
  return h;
}

test("--doctor on macOS: the launchd agent's checks all green with fakes; every program by absolute path, never sudo, the Keychain, TCC.db or a launchctl change", async (t) => {
  const h = macDoctor(t, { env: { BYX_PROJECTS: "" }, uid: REAL_UID }); h.deps.env.BYX_PROJECTS = "/Users/me/Developer";
  if (process.platform !== "win32") { fs.mkdirSync(h.dataDir, { recursive: true }); require("../server/secure-file").lockDownDir(h.dataDir); }
  const r = await h.run(["--doctor"]); assert.equal(r.code, 0, h.text());
  assert.match(h.text(), /macOS server profile \(launchd agent\):/);
  const ids = ["whois", "tailscale-path", "agent-claude", "agent-copilot", "agent-codex", "agent-loaded", "gui-session", "tmux", "maxfiles", "log", "tcc", "node-pty", "rosetta", "sleep"].concat(process.platform !== "win32" ? ["data"] : []);
  for (const id of ids) assert.equal(h.by(r, id).status, "ok", id + ": " + h.by(r, id).text);
  assert.match(h.by(r, "agent-loaded").text, /running \(pid 4242\)/); assert.match(h.by(r, "tmux").text, /tmux 3\.5/); assert.match(h.by(r, "maxfiles").text, /sets 24576 \(kern\.maxfilesperproc 24576\); launchd's default is 256 \(soft\)/);
  assert.match(h.by(r, "tcc").text, /not in a folder macOS protects[^]*2026-11-25 09:30 UTC\) the agent could list/); assert.match(h.by(r, "agent-claude").text, /\.local\/bin\/claude \(the service finds it too\)/);
  if (process.platform !== "win32") assert.match(h.by(r, "data").text, /no ACL allow entries/);
  assert.equal(r.checks.find((c) => c.id === "linger"), undefined, "no Linux checks on macOS");
  for (const c of h.calls) {
    assert.notEqual(c[0], "sudo"); assert.ok(!/(^|\/)security$/.test(c[0]), "never the Keychain tool"); assert.ok(!c.some((x) => /TCC\.db/.test(String(x))), "never TCC.db");
    if (!["ts-fake", "npm", "claude"].includes(c[0])) assert.ok(c[0].startsWith("/"), "absolute path: " + c.join(" "));
    if (c[0] === "/bin/launchctl") assert.ok(["print", "print-disabled", "limit"].includes(c[1]), "launchctl only reads: " + c.join(" "));
    if (c[0] === "/usr/bin/xattr") assert.equal(c[1], "-p", "xattr only reads");
  }
  for (const want of ["/usr/bin/xattr -p com.apple.quarantine " + h.helper, "/usr/bin/xattr -p com.apple.quarantine " + h.pty, "/usr/bin/pmset -g", "/usr/sbin/sysctl -n sysctl.proc_translated", "/opt/homebrew/bin/tmux -V"])
    assert.ok(h.calls.some((c) => c.join(" ") === want), "asked: " + want + "\n" + h.calls.map((c) => c.join(" ")).join("\n"));
  assert.deepEqual(h.saved, [], "the doctor writes nothing");
  const app = macDoctor(t, { env: { TAILSCALE_BIN: DR.TAILSCALE_APP } }); const ra = await app.run(["--doctor"]);
  assert.match(app.by(ra, "tailscale-path").text, /the app's CLI/); assert.ok(!app.calls.some((c) => c[1] === "version"), "the app needs no version check");
});

test("--doctor on macOS provokes each warning: Login Items off, no GUI session, no tmux, NumberOfFiles too high, log modes, a protected projects folder and EPERM, a quarantined spawn-helper, Rosetta, sleep", async (t) => {
  const h = macDoctor(t, { env: { BYX_PROJECTS: "" }, notFiles: ["/opt/homebrew/bin/tmux"], plist: "<key>NumberOfFiles</key><integer>65536</integer>",
    startup: JSON.stringify({ version: 1, projects: { at: 1, root: "/x/Documents/x", ok: false, code: "EPERM" } }),
    exec: (k) => (k === "/bin/launchctl print-disabled gui/1000" ? { stdout: '\t"com.byx.server" => disabled\n' }
      : k === "/bin/launchctl print gui/1000" ? Object.assign(new Error("x"), { stderr: "Could not find domain for user gui: 1000" })
      : k === "/usr/sbin/sysctl -n sysctl.proc_translated" ? { stdout: "1\n" }
      : k === "/usr/bin/pmset -g" ? { stdout: " sleep                10 (sleep prevented by sharingd)\n" }
      : /^\/usr\/bin\/xattr -p com\.apple\.quarantine .*spawn-helper$/.test(k) ? { stdout: "0083;6745a1b2;Safari;\n" }
      : /^ts-fake whois/.test(k) ? Object.assign(new Error("x"), { stderr: "Access denied" })
      : /^ts-fake version/.test(k) ? { stdout: "1.40.0\n" } : undefined) });
  h.deps.env.BYX_PROJECTS = h.home + "/Documents/x";
  const A0 = L.agentPaths(h.home); const st = h.deps.stat; h.deps.stat = (p) => (p === A0.log ? { mode: 0o100644, dir: false, file: true } : p === A0.logDir ? { mode: 0o40755, dir: true, file: false } : p === h.helper ? { mode: 0o100644, dir: false, file: true } : st(p));
  const r = await h.run(["--doctor"]); assert.equal(r.code, 0, "warnings only: " + h.text());
  const w = (id, re) => { assert.equal(h.by(r, id).status, "warn", id + ": " + h.by(r, id).text); assert.match(h.by(r, id).text, re); };
  w("whois", /does not work as me \(Access denied\)[^]*open Tailscale\.app and sign in[^]*tailscale set --operator=me/);
  w("tailscale-path", /1\.40, older than 1\.52/);
  w("agent-loaded", /turned off[^]*Login Items/);
  w("gui-session", /No one is logged in at the console[^]*automatic login/);
  w("tmux", /not installed on the service's PATH[^]*brew install tmux/);
  w("maxfiles", /asks for 65536, more than kern\.maxfilesperproc \(24576\)[^]*npm run install-service/);
  w("log", /Logs\/byx is 755 \(want 700\)[^]*byx\.log is 644 \(want 600/);
  w("tcc", /Documents\/x is under [^ ]*Documents, which macOS protects[^]*could not list \/x\/Documents\/x \(EPERM\): macOS privacy settings[^]*Never give node Full Disk Access/);
  w("node-pty", /spawn-helper is not executable; spawn-helper carries the quarantine flag[^]*xattr -dr com\.apple\.quarantine '\/Users\/me\/byx\/node_modules'[^]*chmod \+x '[^']*spawn-helper'/);
  w("rosetta", /Rosetta[^]*arm64 Node/);
  w("sleep", /sleeps after 10 min[^]*prevent automatic sleeping/);
  assert.ok(!h.calls.some((c) => c[0] === "/bin/chmod" || /chmod|xattr -d|bootstrap|kickstart|enable/.test(c.join(" ")) && c[0] !== "ts-fake"), "the doctor prints fixes and runs none: " + JSON.stringify(h.calls));

  const none = macDoctor(t, { plist: null, startup: null }); none.deps.isFile = (p) => p === "/opt/homebrew/bin/tmux"; none.deps.stat = () => null;      // nothing installed yet
  const r2 = await none.run(["--doctor"]);
  assert.match(none.by(r2, "agent-loaded").text, /not installed[^]*npm run install-service/); assert.equal(none.by(r2, "maxfiles").status, "ok"); assert.match(none.by(r2, "maxfiles").text, /not installed yet/);
  assert.equal(none.by(r2, "log").status, "ok"); assert.match(none.by(r2, "log").text, /not there yet/);
  assert.match(none.by(r2, "node-pty").text, /node-pty-darwin-arm64 is not installed[^]*npm ci/);
  const nl = macDoctor(t, { exec: (k) => (k === "/bin/launchctl print gui/1000/com.byx.server" ? Object.assign(new Error("x"), { stderr: "Could not find service \"com.byx.server\" in domain for user gui: 1000" }) : undefined) });
  const r3 = await nl.run(["--doctor"]); assert.match(nl.by(r3, "agent-loaded").text, /installed but not loaded \(Could not find service[^]*launchctl bootstrap gui\/\$\(id -u\)/);
});

test("--doctor on macOS with no GUI session of your own names who holds the console (stat, read only), else says nobody is logged in", async (t) => {
  const run = async (stat) => {
    const h = macDoctor(t, { exec: (k) => (k === "/bin/launchctl print gui/1000" ? Object.assign(new Error("x"), { stderr: "Could not find domain for user gui: 1000" })
      : k === "/usr/bin/stat -f %Su /dev/console" ? stat : undefined) });
    h.deps.user = "you";
    const r = await h.run(["--doctor"]);
    assert.ok(h.calls.some((c) => c.length === 4 && c[0] === "/usr/bin/stat" && c[1] === "-f" && c[2] === "%Su" && c[3] === "/dev/console"), "stat by its absolute path with an argument array");
    return h.by(r, "gui-session");
  };
  const other = await run({ stdout: "alice\n" });
  assert.equal(other.status, "warn");
  assert.equal(other.text, "alice is logged in at the console, not you: the agent and Claude's Keychain login need your own GUI session (log in as you with fast user switching, or turn on automatic login for you)");
  for (const stat of [{ stdout: "root\n" }, { stdout: "loginwindow\n" }, { stdout: "you\n" }, { stdout: "\n" }, Object.assign(new Error("x"), { code: 1 })]) {
    const g = await run(stat);
    assert.equal(g.status, "warn");
    assert.match(g.text, /^No one is logged in at the console/);
  }
});

test("--doctor on macOS: an ACL allow entry on the data folder is reported (the mode bits alone do not keep others out)", { skip: process.platform === "win32" && "real POSIX modes" }, async (t) => {
  const h = macDoctor(t, { uid: REAL_UID, exec: (k) => (/^\/bin\/ls -led /.test(k) ? { stdout: "drwx------+ 2 me  staff  64 Nov 25 10:00 /d\n 0: group:everyone allow list,search\n 1: user:other allow read\n" } : undefined) });
  fs.mkdirSync(h.dataDir, { recursive: true }); require("../server/secure-file").lockDownDir(h.dataDir);
  const r = await h.run(["--doctor"]); assert.equal(h.by(r, "data").status, "warn"); assert.match(h.by(r, "data").text, /ACL allow entries \(0: group:everyone allow list,search, and 1 more\)[^]*Restart Byx/);
});

test("--doctor on macOS: the owner-allow, everyone-deny pair secure-file.js puts on the data folder is not a problem; another user's allow entry still is", { skip: process.platform === "win32" && "real POSIX modes" }, async (t) => {
  const pair = " 0: user:me allow list,add_file,search,delete,add_subdirectory,delete_child,file_inherit,directory_inherit\n 1: group:everyone deny list,add_file,search,delete,add_subdirectory,delete_child,file_inherit,directory_inherit\n";
  for (const [extra, status] of [["", "ok"], [" 2: user:meow allow read\n", "warn"]]) {
    const h = macDoctor(t, { uid: REAL_UID, exec: (k) => (/^\/bin\/ls -led /.test(k) ? { stdout: "drwx------+ 2 me  staff  64 Nov 25 10:00 /d\n" + pair + extra } : undefined) });
    fs.mkdirSync(h.dataDir, { recursive: true }); require("../server/secure-file").lockDownDir(h.dataDir);
    const r = await h.run(["--doctor"]); assert.equal(h.by(r, "data").status, status, extra || "the pair alone");
  }
});

test("doctor helpers: tailscaleVersion, the TCC-protected folders", () => {
  assert.deepEqual(DR.tailscaleVersion("1.76.1\n  go version: go1.23"), [1, 76]); assert.deepEqual(DR.tailscaleVersion("1.52"), [1, 52]); assert.equal(DR.tailscaleVersion("tailscale"), null); assert.equal(DR.tailscaleVersion(""), null);
  assert.deepEqual(DR.tccProtected("/Users/me"), ["/Users/me/Documents", "/Users/me/Desktop", "/Users/me/Downloads", "/Users/me/Library/Mobile Documents", "/Volumes"]);
  const src = fs.readFileSync(path.join(ROOT, "src/service/doctor.ts"), "utf8").replace(/\/\/[^\n]*/g, "");
  assert.doesNotMatch(src, /["']security["']|find-generic-password|TCC\.db/, "no Keychain tool and no TCC.db read in the code");
  assert.doesNotMatch(src, /chmodSync|["']sudo["']/, "no chmod (SG-6: secure-file.js only) and no sudo");
});
