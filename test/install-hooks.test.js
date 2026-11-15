const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { spawnSync } = require("child_process");
const { install, MARK } = require("../scripts/install-hooks");

const repo = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "piweb-hook-")); spawnSync("git", ["init", "-q", "-b", "main"], { cwd: d }); return d; };

test("install-hooks writes a pre-push hook that scans the files and the commits being pushed, and is idempotent", () => {
  const d = repo(); try {
    const f = install(d); install(d);
    const t = fs.readFileSync(f, "utf8");
    assert.ok(t.startsWith("#!/bin/sh") && t.includes(MARK));
    assert.match(t, /prepush-scan\.js" --pushed/);
    assert.match(t, /exit 1/);
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
});

test("install-hooks does not overwrite someone else's pre-push hook, and refuses a non-repo", () => {
  const d = repo(); try {
    const f = path.join(d, ".git", "hooks", "pre-push"); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, "#!/bin/sh\nexit 0\n");
    assert.throws(() => install(d), /already exists/);
    assert.equal(fs.readFileSync(f, "utf8"), "#!/bin/sh\nexit 0\n");
  } finally { fs.rmSync(d, { recursive: true, force: true }); }
  const plain = fs.mkdtempSync(path.join(os.tmpdir(), "piweb-nogit-"));
  try { assert.throws(() => install(plain), /not a git repository/); } finally { fs.rmSync(plain, { recursive: true, force: true }); }
});
