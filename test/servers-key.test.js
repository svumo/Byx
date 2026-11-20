// An uploaded private key: only a real, unencrypted private key is saved, as ~/.ssh/pi-web-<name> (owner only), never over an existing file, and never left behind on failure.
const test = require("node:test"), assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path"), { spawnSync } = require("child_process");
const { createServers, checkPrivateKey } = require("../servers");

const LF = String.fromCharCode(10), CR = String.fromCharCode(13);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "pi-key-"));
const rig = (dir) => createServers({ sshDir: dir, stub: "unused.js", log: () => {} });
const keygen = spawnSync("ssh-keygen", ["-?"], { encoding: "utf8" });
const HAVE = !keygen.error;
function gen(args) {
  const d = tmp(), f = path.join(d, "k"), r = spawnSync("ssh-keygen", ["-q", "-f", f, "-C", "test", ...args], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr); return fs.readFileSync(f, "utf8");
}

test("checkPrivateKey accepts OpenSSH and PEM private keys without a passphrase, normalising the line endings", { skip: !HAVE }, () => {
  const open = gen(["-t", "ed25519", "-N", ""]), pem = gen(["-t", "rsa", "-b", "2048", "-m", "PEM", "-N", ""]);
  for (const k of [open, pem]) { const r = checkPrivateKey(k); assert.equal(r.ok, true, r.error); assert.ok(r.text.endsWith(LF) && !r.text.includes(CR)); }
  const crlf = checkPrivateKey(open.split(LF).join(CR + LF)); assert.equal(crlf.ok, true); assert.equal(crlf.text, checkPrivateKey(open).text);
});

test("checkPrivateKey refuses a key with a passphrase, in both formats", { skip: !HAVE }, () => {
  for (const args of [["-t", "ed25519", "-N", "secret"], ["-t", "rsa", "-b", "2048", "-m", "PEM", "-N", "secret"]]) {
    const r = checkPrivateKey(gen(args)); assert.equal(r.ok, false); assert.match(r.error, /passphrase/);
  }
});

test("checkPrivateKey refuses public keys, junk, cut-off files, oversize and odd characters", () => {
  // The marker lines are assembled from pieces so no whole "private key" header sits in the source (the pre-push secret scan would, rightly, flag it).
  const PK = "PRIVATE " + "KEY", begin = (kind) => "-----BEGIN " + (kind ? kind + " " : "") + PK + "-----", end = (kind) => "-----END " + (kind ? kind + " " : "") + PK + "-----";
  const bad = ["", "   ", "ssh-ed25519 AAAAC3Nza test", "hello", begin("") + LF + "QUJD" + LF, begin("OPENSSH") + LF + "QUJD" + LF + end("OPENSSH") + LF,
    begin("OPENSSH") + LF + "QUJD$%^" + LF + "QUJD" + LF + end("OPENSSH"), begin("RSA") + LF + "QUJD" + LF + "QUJD" + LF + end("EC"),
    begin("OPENSSH") + LF + "A".repeat(20000) + LF + end("OPENSSH"), null, 42, { a: 1 }];
  for (const b of bad) assert.equal(checkPrivateKey(b).ok, false, JSON.stringify(String(b).slice(0, 40)));
});

test("addHost saves an uploaded key as pi-web-<name>, points the Host block at it and never echoes the key", { skip: !HAVE }, () => {
  const dir = tmp(), key = gen(["-t", "ed25519", "-N", ""]), s = rig(dir);
  const r = s.addHost({ alias: "up1", host: "10.0.0.7", keyText: key });
  assert.equal(r.ok, true, r.error); assert.equal(r.server.key, "pi-web-up1");
  assert.equal(fs.readFileSync(path.join(dir, "pi-web-up1"), "utf8"), checkPrivateKey(key).text);
  if (process.platform !== "win32") assert.equal(fs.statSync(path.join(dir, "pi-web-up1")).mode & 0o777, 0o600);
  assert.match(fs.readFileSync(path.join(dir, "config"), "utf8"), /IdentityFile ~\/\.ssh\/pi-web-up1/);
  assert.equal(JSON.stringify(r).includes(key.split(LF)[1]), false, "the response never contains the key text");
});

test("addHost refuses a bad key, a key plus a key name, and an existing key file, and leaves nothing behind", { skip: !HAVE }, () => {
  const dir = tmp(), key = gen(["-t", "ed25519", "-N", ""]), s = rig(dir);
  assert.equal(s.addHost({ alias: "b1", host: "h1", keyText: "not a key" }).ok, false);
  assert.match(s.addHost({ alias: "b2", host: "h1", key: "id_x", keyText: key }).error, /not both/);
  fs.writeFileSync(path.join(dir, "pi-web-b3"), "existing");
  assert.match(s.addHost({ alias: "b3", host: "h1", keyText: key }).error, /already in \.ssh/);
  assert.equal(fs.readFileSync(path.join(dir, "pi-web-b3"), "utf8"), "existing", "an existing file is never overwritten");
  assert.deepEqual(fs.readdirSync(dir).sort(), ["pi-web-b3"], "no config, no backup, no stray key");
});

test("addHost removes the saved key when the config cannot be written", { skip: !HAVE }, () => {
  const dir = tmp(), key = gen(["-t", "ed25519", "-N", ""]);
  fs.mkdirSync(path.join(dir, "config.pi-web.tmp"));          // a folder where the temp file goes: the config write fails after the key was saved
  const r = rig(dir).addHost({ alias: "rb", host: "h1", keyText: key });
  assert.equal(r.ok, false); assert.equal(fs.existsSync(path.join(dir, "pi-web-rb")), false, "the key was rolled back");
});
