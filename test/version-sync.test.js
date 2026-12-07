// The release guard: every shipped version field says what package.json says, and the docs read well with no history behind them
// (no PR numbers, no link to a version that has no entry). Reads the files only; no Rust toolchain needed.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { pathToFileURL } = require("url");

const root = path.join(__dirname, "..");
const read = (rel) => fs.readFileSync(path.join(root, rel), "utf8").replace(/\r\n/g, "\n");
const json = (rel) => JSON.parse(read(rel));
const VERSION = json("package.json").version;
const CHANGELOG = read("CHANGELOG.md");

const crateVersion = (rel) => (/^\[package\]\n(?:(?!\[).*\n)*?version = "([^"]+)"/m.exec(read(rel)) || [])[1];
const lockedVersion = (rel, name) => (new RegExp('^name = "' + name + '"\\nversion = "([^"]+)"', "m").exec(read(rel)) || [])[1];

test("every shipped version field matches package.json", () => {
  const lock = json("package-lock.json"), web = json("web/package-lock.json");
  const got = {
    "package-lock.json": lock.version,
    'package-lock.json packages[""]': lock.packages[""].version,
    "web/package.json": json("web/package.json").version,
    "web/package-lock.json": web.version,
    'web/package-lock.json packages[""]': web.packages[""].version,
    "desktop/src-tauri/Cargo.toml": crateVersion("desktop/src-tauri/Cargo.toml"),
    "desktop/setup/src-tauri/Cargo.toml": crateVersion("desktop/setup/src-tauri/Cargo.toml"),
    "desktop/src-tauri/Cargo.lock byx-desktop": lockedVersion("desktop/src-tauri/Cargo.lock", "byx-desktop"),
  };
  assert.deepEqual(got, Object.fromEntries(Object.keys(got).map((k) => [k, VERSION])));
});

test("the newest released CHANGELOG entry is this version, with a real date", () => {
  const m = /^## \[(\d+\.\d+\.\d+)\] - (\S+)$/m.exec(CHANGELOG);
  assert.ok(m, "a heading like ## [1.2.3] - YYYY-MM-DD");
  assert.equal(m[1], VERSION);
  assert.match(m[2], /^\d{4}-\d{2}-\d{2}$/);
  const day = new Date(m[2] + "T00:00:00Z");
  assert.ok(!Number.isNaN(day.getTime()) && day.toISOString().startsWith(m[2]), m[2] + " is not a date");
});

test("What's new starts at this release: its oldest built-in entry names the version, on the CHANGELOG's date", async () => {
  const { CHANGELOG: built, versionOf } = await import(pathToFileURL(path.join(root, "web", "src", "lib", "changelog.js")).href);
  const first = built[built.length - 1];
  assert.equal(versionOf(first), "2.0.0");
  assert.match(first.text, /first public release/);
  assert.ok(CHANGELOG.includes("\n## [2.0.0] - " + first.date + "\n"), first.date + " is not the 2.0.0 date in CHANGELOG.md");
});

test("the public docs name no pull request", () => {
  const docs = fs.readdirSync(path.join(root, "docs"), { recursive: true }).map((f) => "docs/" + String(f).replace(/\\/g, "/")).filter((f) => f.endsWith(".md"));
  assert.ok(docs.length > 5, "found the docs (" + docs.length + ")");
  const bad = ["CHANGELOG.md", "README.md", "CONTRIBUTING.md", ...docs].flatMap((f) =>
    read(f).split("\n").flatMap((line, i) => (/\(#\d+\)/.test(line) ? [f + ":" + (i + 1)] : [])));
  assert.deepEqual(bad, []);
});

test("the CHANGELOG has no em dash", () => {
  assert.deepEqual(CHANGELOG.split("\n").flatMap((line, i) => (line.includes("\u2014") ? [i + 1] : [])), []);
});

test("every CHANGELOG link points at a version the file has", () => {
  const refs = [...CHANGELOG.matchAll(/^\[([^\]]+)\]:\s*(\S+)/gm)];
  assert.ok(refs.length, "the current version is linked");
  for (const [, name, url] of refs) {
    assert.ok(CHANGELOG.includes("\n## [" + name + "]"), "[" + name + "] has a link and no entry");
    const tag = /\/tag\/v(.+)$/.exec(url);
    if (tag) assert.equal(tag[1], name, "[" + name + "] links to another tag");
  }
});
