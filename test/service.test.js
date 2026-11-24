// The Linux server profile (src/service): the systemd unit and environment file text, start.js --install-service / --uninstall-service, the Linux doctor checks, and start.js under systemd.
// Every outside program is a fake: no systemctl, loginctl, tailscale or sudo is run, and the files go to a temp home.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const S = require("../src/service/systemd.ts");
const start = require("../start");

const ROOT = path.join(__dirname, "..");
const P = (home) => S.servicePaths({}, home);

test("unitText: the exact unit (restart always, start limit, UMask 0077, the control group stopped together, the env file, PATH and LANG); the home stays writable", () => {
  const u = S.unitText({ node: "/opt/node/bin/node", root: "/home/me/Byx", envFile: "/home/me/.config/byx/env", path: S.servicePath({ home: "/home/me", nodeDir: "/opt/node/bin", npmBin: "/home/me/.npm-global/bin" }) });
  const lines = u.split("\n");
  for (const want of ["[Unit]", "StartLimitIntervalSec=60", "StartLimitBurst=10", "[Service]", "Type=simple", "WorkingDirectory=/home/me/Byx", "ExecStart=/opt/node/bin/node /home/me/Byx/server.js",
    "EnvironmentFile=/home/me/.config/byx/env", 'Environment="PATH=/home/me/.local/bin:/home/me/.npm-global/bin:/opt/node/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"', 'Environment="LANG=C.UTF-8"',
    'Environment="TERM=xterm-256color"', 'Environment="COLORTERM=truecolor"', "Restart=always", "RestartSec=2", "UMask=0077", "KillMode=control-group", "TimeoutStopSec=15", "LimitNOFILE=65536", "NoNewPrivileges=yes", "[Install]", "WantedBy=default.target"]) assert.ok(lines.includes(want), "the unit has: " + want + "\n" + u);
  assert.ok(lines.indexOf("StartLimitBurst=10") < lines.indexOf("[Service]"), "the start limit is a [Unit] setting");
  assert.ok(!/ProtectHome|ProtectSystem|ReadOnlyPaths|PrivateTmp|User=|sudo/.test(u), "nothing that would make the home read-only for the agents, no other user, no sudo");
  assert.ok(u.endsWith("\n"));
});

test("unitText: paths with spaces, % and $ are quoted and escaped the way systemd reads them; a line break or a relative path is refused", () => {
  const u = S.unitText({ node: "/opt/my node/node", root: "/home/me/a b%c$d", envFile: "/home/me/.config/byx/env", path: "/usr/bin" });
  assert.match(u, /^ExecStart="\/opt\/my node\/node" "\/home\/me\/a b%%c\$\$d\/server\.js"$/m);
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
  assert.deepEqual(steps, ["systemctl --user daemon-reload", "systemctl --user enable --now byx", "sudo loginctl enable-linger $USER", "journalctl --user -u byx -f", "node '/srv/my byx/start.js' --enrol", "sudo tailscale set --operator=$USER", "tailscale serve --bg --https=8443 http://127.0.0.1:8605"]);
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
    secure: { lockDownDir: (d) => h.saved.push(["dir", d]), writeSecretFile: (f, data) => { h.saved.push(["file", f]); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, data); } },
    startSupervisor: (opts) => { h.sup = opts; setImmediate(() => (o.lines || ["byx on 127.0.0.1:8601", "security: x"]).forEach((l) => opts.onLine(l))); return { stop() {}, pid: () => 1 }; },
    prompter: { ask() { throw new Error("must not ask"); }, close() {} },
  };
  h.run = (argv) => start.run(argv, h.deps);
  h.text = () => h.out.concat(h.err).join("\n");
  return h;
}

test("--install-service writes the unit and ~/.config/byx/env through the ACL helper, runs no systemctl and no sudo, and prints the next steps", async (t) => {
  const h = harness(t, { env: { BYX_ALLOWED: "Me@Example.com", PORT: "8609", BYX_DEVICES: "phone" } });
  const r = await h.run(["--install-service"]); assert.equal(r.code, 0, h.text());
  const p = P(h.home);
  assert.deepEqual(h.saved, [["dir", p.configDir], ["file", p.envFile], ["file", p.unit], ["dir", h.dataDir]], "owner-only: the config folder, the env file, the unit and the data folder");
  assert.deepEqual(fs.readFileSync(p.envFile, "utf8").split("\n").slice(1, -1), ['BYX_ALLOWED="me@example.com"', 'PORT="8609"', 'BYX_DATA="' + h.dataDir.replace(/\\/g, "\\\\") + '"', 'BYX_DEVICES="phone"']);
  const unit = fs.readFileSync(p.unit, "utf8");
  assert.match(unit, /^ExecStart=\/opt\/node\/bin\/node \/srv\/byx\/server\.js$/m); assert.match(unit, /^EnvironmentFile=.*\/\.config\/byx\/env$/m); assert.match(unit, /PATH=[^"]*\/\.local\/bin:\/home\/me\/\.npm-global\/bin:\/opt\/node\/bin:/);
  assert.ok(!h.calls.some((c) => c[0] === "systemctl" || c[0] === "loginctl" || c[0] === "sudo"), "nothing is started or enabled: " + JSON.stringify(h.calls));
  for (const s of ["systemctl --user daemon-reload", "systemctl --user enable --now byx", "sudo loginctl enable-linger $USER", "journalctl --user -u byx -f", "/srv/byx/start.js --enrol", "sudo tailscale set --operator=$USER", "tailscale serve --bg --https=8443 http://127.0.0.1:8609"]) assert.ok(h.text().includes(s), "prints: " + s);
  assert.equal(h.sup, null, "the server is not started from here");
  assert.equal(JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).scripts["install-service"], "node start.js --install-service");
  const again = await h.run(["--install-service"]); assert.equal(again.code, 0); assert.match(h.text(), /Updated .*byx\.service/);
});

test("--install-service takes the login from config.json when the environment has none, and refuses with no login, as root, and off Linux", async (t) => {
  const h = harness(t); fs.mkdirSync(h.dataDir, { recursive: true }); fs.writeFileSync(path.join(h.dataDir, "config.json"), JSON.stringify({ allowed: ["cfg@example.com"], port: 8611, projects: "/p", hosts: ["box.example.ts.net"] }));
  assert.equal((await h.run(["--install-service"])).code, 0, h.text());
  assert.match(fs.readFileSync(P(h.home).envFile, "utf8"), /BYX_ALLOWED="cfg@example\.com"\nPORT="8611"\n[^]*BYX_PROJECTS="\/p"\nBYX_HOSTS="box\.example\.ts\.net"/);
  const none = harness(t); const r = await none.run(["--install-service"]); assert.equal(r.code, 1); assert.match(none.text(), /No allowed login/); assert.equal(fs.existsSync(P(none.home).unit), false);
  const root = harness(t, { uid: 0, env: { BYX_ALLOWED: "a@example.com" } }); assert.equal((await root.run(["--install-service"])).code, 1); assert.match(root.text(), /Refusing to install Byx as root/); assert.equal(fs.existsSync(P(root.home).unit), false);
  const win = harness(t, { platform: "win32", env: { BYX_ALLOWED: "a@example.com" } }); assert.equal((await win.run(["--install-service"])).code, 2); assert.match(win.text(), /is for Linux/); assert.equal(win.calls.length, 0);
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
  assert.equal(by("unit").status, "warn"); assert.match(by("unit").text, /--install-service/);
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
    const ok = harness(t); fs.mkdirSync(ok.dataDir, { recursive: true }); require("../secure-file").lockDownDir(ok.dataDir);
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
