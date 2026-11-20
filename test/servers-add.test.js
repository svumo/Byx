// Adding a server from the console appends ONE whitelisted Host block to ~/.ssh/config and nothing else.
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createServers, validateNewHost, parseConfig } = require("../servers");

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "pi-ssh-"));
const rig = (dir) => createServers({ sshDir: dir, stub: "unused.js", log: () => {} });
const CR = String.fromCharCode(13), LF = String.fromCharCode(10);

test("validateNewHost accepts normal values and fills the defaults", () => {
  const r = validateNewHost({ alias: "box1", host: "10.0.0.5", user: "me", port: "2222", key: "id_ed25519" });
  assert.deepEqual(r, { ok: true, v: { alias: "box1", host: "10.0.0.5", user: "me", port: 2222, key: "id_ed25519" } });
  assert.deepEqual(validateNewHost({ alias: "b", host: "fe80::1" }).v, { alias: "b", host: "fe80::1", user: "", port: 22, key: "" });
  assert.equal(validateNewHost({ alias: "b", host: "example.com" }).ok, true);
});

test("validateNewHost refuses anything that could become another ssh option or config line", () => {
  const bad = [
    { alias: "a", host: "-oProxyCommand=calc" }, { alias: "a", host: "h" + LF + "ProxyCommand x" }, { alias: "a", host: "h k" }, { alias: "a", host: "h;ls" },
    { alias: "a b", host: "h" }, { alias: "-a", host: "h" }, { alias: "a", host: "h", user: "-oX" }, { alias: "a", host: "h", user: "a b" },
    { alias: "a", host: "h", port: 0 }, { alias: "a", host: "h", port: 70000 }, { alias: "a", host: "h", port: "22 -v" },
    { alias: "a", host: "h", key: "../id" }, { alias: "a", host: "h", key: "dir/id" }, { alias: "a", host: "h", key: "id.pub" }, { alias: "a", host: "h", key: ".hidden" },
    { alias: "a", host: "" }, { alias: "", host: "h" }, { alias: "a", host: { toString: () => "h" } }, null, "text",
  ];
  for (const b of bad) assert.equal(validateNewHost(b).ok, false, JSON.stringify(b));
});

test("addHost appends one block, keeps the old config as a backup and the new server shows in the list", () => {
  const dir = tmp(), file = path.join(dir, "config");
  fs.writeFileSync(file, "Host old" + LF + "  HostName 1.2.3.4" + LF);
  fs.writeFileSync(path.join(dir, "id_x"), "key");
  const s = rig(dir), r = s.addHost({ alias: "new-box", host: "10.0.0.9", user: "me", port: 2200, key: "id_x" });
  assert.equal(r.ok, true); assert.equal(r.server.alias, "new-box");
  const text = fs.readFileSync(file, "utf8");
  assert.ok(text.startsWith("Host old" + LF + "  HostName 1.2.3.4" + LF), "the old entries are untouched");
  assert.match(text, /Host new-box/); assert.match(text, /HostName 10\.0\.0\.9/); assert.match(text, /Port 2200/); assert.match(text, /IdentityFile ~\/\.ssh\/id_x/); assert.match(text, /IdentitiesOnly yes/);
  assert.equal(fs.readFileSync(file + ".pi-web.bak", "utf8"), "Host old" + LF + "  HostName 1.2.3.4" + LF);
  assert.deepEqual(parseConfig(text).map((h) => h.alias), ["old", "new-box"]);
  assert.deepEqual(s.list().map((h) => h.alias).sort(), ["new-box", "old"]);
  assert.equal(fs.existsSync(file + ".pi-web.tmp"), false, "no temp file left behind");
});

test("addHost keeps CRLF line endings, handles a missing config and a file with no trailing newline", () => {
  const a = tmp(); fs.writeFileSync(path.join(a, "config"), "Host old" + CR + LF + "  HostName 1.2.3.4");
  assert.equal(rig(a).addHost({ alias: "n", host: "h1" }).ok, true);
  const t = fs.readFileSync(path.join(a, "config"), "utf8");
  assert.equal(t.split(LF).every((l, i, all) => i === all.length - 1 || l.endsWith(CR)), true, "every line ends CRLF");
  assert.deepEqual(parseConfig(t).map((h) => h.alias), ["old", "n"]);
  const b = path.join(tmp(), "fresh");                     // no .ssh folder yet
  assert.equal(rig(b).addHost({ alias: "n", host: "h1" }).ok, true); assert.match(fs.readFileSync(path.join(b, "config"), "utf8"), /Host n/);
});

test("addHost refuses a duplicate name (any case), a missing key file and a bad value, and writes nothing", () => {
  const dir = tmp(), file = path.join(dir, "config"), before = "Host Box" + LF + "  HostName 1.1.1.1" + LF; fs.writeFileSync(file, before);
  const s = rig(dir);
  assert.match(s.addHost({ alias: "box", host: "h" }).error, /already exists/);
  assert.match(s.addHost({ alias: "other", host: "h", key: "nokey" }).error, /No key file/);
  assert.equal(s.addHost({ alias: "other", host: "-bad" }).ok, false);
  assert.equal(fs.readFileSync(file, "utf8"), before); assert.equal(fs.existsSync(file + ".pi-web.bak"), false);
});
