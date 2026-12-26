"use strict";
// The rules of npm run test:changed. Pure: no file system, no git. scripts/tests/changed.js reads both and prints the answer.
const path = require("path").posix;
const { GUARDS } = require("./suite");

// a change here can touch any test
const EVERYTHING = [/(^|\/)package\.json$/, /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock)$/, /(^|\/)tsconfig[^/]*\.json$/, /^scripts\//, /^test\/helpers\//, /^test\/fixtures\//];
// feature names too broad to match a test's file name on
const BROAD = new Set(["index", "main", "types", "utils", "util", "app", "web", "server", "v2", "readme", "test"]);
const SERVER_HELPER = "test/helpers/server.js";
// the server's code: every code file in these folders counts as loaded by the server (some are started by a computed path, so following
// require and import would miss them), and so do the two files at the root that only load it
const SERVER_CODE = /^((server|v2|src)\/.+\.(js|mjs|cjs|ts|json)|server\.js|ts-hook\.js)$/;
// the tests of the picker hold made-up repos: a path in one of them is not a test of that file
const PICKER = /scripts\/tests\/pick\b/;
const DOC_OR_IMAGE = /\.(md|txt|png|jpe?g|gif|svg|ico|webp)$/i;
// the tests that check the console build itself, for a public/v2 change that comes with its source
const BUILD_CHECKS = ["test/start.test.js", "test/v2-private-gate.test.js", "test/v2-route.test.js", "test/desktop-config.test.js"];
// documents that tests read without naming the file
const DOC_TABLE = [
  [/^(docs\/[^/]+\.md|README\.md)$/, "test/desktop-features.test.js"],
  [/^docs\/platform-differences\.md$/, "test/parity/table.test.js"],
  [/^docs\/(library|memory|mcp|copilot|codex|accounts)\.md$/, "test/restored.test.js"],
];

// tests that walk a whole folder and name no file in it. test/test-changed.test.js fails when a test that lists web/src, docs or test
// is neither here nor on its "not a scanner" list.
const SCAN_TABLE = [
  [/^web\/src\//, ["test/v2-byx-rule.test.js", "test/v2-redesign-overlays.test.js", "test/v2-redesign-css-split.test.js", "test/v2-redesign-tokens.test.js", "test/web-transport.test.js",
    "test/v2-view-split.test.js", "test/v2-theme.test.js", "test/v2-private-gate.test.js", "test/v2-topbar.test.js", "test/v2-setup-map-web.test.js"]],
  [/^(docs\/.+\.md|README\.md)$/, ["test/version-sync.test.js", "test/desktop-features.test.js"]],
  [/^test\/.+\.(js|ts)$/, ["test/test-chrome-dir.test.js", "test/run-tests.test.js", "test/test-tiers.test.js"]],
  [/^test\/parity\/.+\.js$/, ["test/parity/table.test.js"]],
  [/^src\/.+\.ts$/, ["test/prestrip.test.js"]],      // loads every .ts file of the engine
  [/^desktop\/src-tauri\/src\/.+\.rs$/, ["test/desktop-config.test.js"]],
  [/^desktop\/setup\//, ["test/desktop-setup.test.js"]],
];

const esc = (s) => s.replace(/[.*+?^$\{\}()|[\]\\]/g, "\\$&");
/** "a", "b" (path.join parts) reads as "a/b" */
const joined = (text) => text.replace(/(["'`])\s*,\s*["'`]/g, "/");
const kebab = (s) => s.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/[._]+/g, "-").toLowerCase();

// names that say nothing on their own
const COMMON = new Set(["index.js", "index.ts", "index.html", "claude.ts", "claude.js", "web.css", "types.ts", "main.js", "README.md"]);
const said = (text, word) => new RegExp("(^|[^\\w.-])" + esc(word) + "(?![\\w-])").test(text);

/**
 * Does the text of a test say this file's base name, as a path part or a quoted string and not as part of a longer word ("files.js" is
 * not "sidebar-files.js")? Enough to RUN the test, also for a name many files share (index.js, main.js): the test may read this file
 * through a path it works out, and running one test too many is the cheaper mistake.
 */
const says = (text, file) => said(text, path.basename(file));

/**
 * Does the text of a test name this very file? Its base name when no other file has it and it is not a common one; otherwise its path
 * (for the console's source also the path below web/src, as in imp("ui/sidebar.js")). Only this, or an import, makes the test count as
 * the file's own: a file with no test of its own runs everything, whatever says its base name.
 */
function names(text, file, shared) {
  const base = path.basename(file);
  if (!shared.has(base) && !COMMON.has(base)) return said(text, base);
  const ways = [file];
  const web = /^web\/src\/(.+\/.+)$/.exec(file);
  if (web) ways.push(web[1]);
  // a file at the root: not the same name under some folder
  return ways.some((w) => new RegExp((w.includes("/") ? "(^|[^\\w-])" : "(^|[\"'`( ]|\\.\\./|\\./)") + esc(w) + "(?![\\w-])").test(text));
}

const SPEC = /(?:\brequire\s*\(\s*|\bimport\s*\(\s*|\bfrom\s+|\bimport\s+)(["'])(\.{1,2}\/[^"'\n]*)\1/g;
const LOADER = /\bimp\s*\(\s*(["'])([^"'\n]+)\1/g;

/** the repo files that `file` requires or imports */
function imports(file, text, has) {
  const out = [];
  const add = (p) => {
    const tries = [p, p + ".ts", p + ".js", p + ".mjs", p + ".cjs", p + "/index.js", p + "/index.ts"];
    if (p.endsWith(".js")) tries.push(p.slice(0, -3) + ".ts");
    const found = tries.find(has);
    if (found) out.push(found);
  };
  for (const m of text.matchAll(SPEC)) add(path.join(path.dirname(file), m[2]));
  // the suite's own loader: imp("ui/sidebar.js") is under web/src, under web/src/lib in some files
  if (file.startsWith("test/")) for (const m of text.matchAll(LOADER)) { add("web/src/" + m[2]); add("web/src/lib/" + m[2]); }
  return out;
}

/**
 * changed: repo paths with "/" (old and new path of a rename, deleted ones too). files: Map of repo path -> text ("" for a file not read).
 * tests: the files npm test runs. views: VIEWS of test/helpers/web-src.js.
 * -> { all: null | why everything runs, picked: [{ file, reasons }], left: [{ file, reason }] }
 */
function pick({ changed, files, tests, views = {} }) {
  const all = (why) => ({ all: why, picked: tests.map((file) => ({ file, reasons: [why] })), left: [] });
  const wide = changed.find((c) => EVERYTHING.some((re) => re.test(c)));
  if (wide) return all(wide + " changed");

  const isTest = new Set(tests), reasons = new Map();
  const add = (file, why) => { if (!isTest.has(file)) return false; if (!reasons.has(file)) reasons.set(file, new Set()); reasons.get(file).add(why); return true; };

  const known = new Set([...files.keys(), ...changed]);
  const counts = new Map();
  for (const f of known) counts.set(path.basename(f), (counts.get(path.basename(f)) || 0) + 1);
  const shared = new Set([...counts].filter(([, n]) => n > 1).map(([b]) => b));

  const memo = new Map();
  const deps = (f) => { if (!memo.has(f)) memo.set(f, imports(f, files.get(f) || "", (p) => known.has(p))); return memo.get(f); };
  const reach = new Map();      // test -> everything it reaches; the chain stops at the whole-server helper
  for (const t of tests) {
    const seen = new Set([t]);
    for (const f of seen) if (f !== SERVER_HELPER) for (const d of deps(f)) seen.add(d);
    reach.set(t, seen);
  }
  const texts = new Map(tests.map((t) => [t, joined(files.get(t) || "")]));
  const madeUp = new Set(tests.filter((t) => PICKER.test(texts.get(t))));
  const startsServer = tests.filter((t) => reach.get(t).has(SERVER_HELPER));
  let requiredSet = null;      // every file some other file requires or imports
  const required = () => { if (!requiredSet) { requiredSet = new Set(); for (const f of known) for (const d of deps(f)) requiredSet.add(d); } return requiredSet; };
  const each = (test, why) => { let hit = false; for (const t of tests) if (test(texts.get(t), t)) hit = add(t, why) || hit; return hit; };

  let built = false, source = false;
  for (const file of changed) {
    for (const [re, scanners] of SCAN_TABLE) if (re.test(file)) for (const t of scanners) add(t, "reads every file of that folder (" + file + ")");
    if (isTest.has(file)) { add(file, "changed"); continue; }
    if (/^test\/(parity\/)?[^/]+\.test\.js$/.test(file)) continue;      // a deleted test
    if (file.startsWith("public/v2/")) { built = true; continue; }
    let found = false;
    const count = (hit) => { found = hit || found; };
    for (const t of tests) {
      if (GUARDS.includes(t) || madeUp.has(t)) continue;      // the guards run anyway, and naming a file is not testing it
      if (names(texts.get(t), file, shared)) count(add(t, "names " + file));
      else if (reach.get(t).has(file)) count(add(t, "imports " + file));
      // run it, but it is not this file's own test: without one of those, everything runs (below)
      else if (says(texts.get(t), file)) add(t, "says " + path.basename(file) + ", a name other files have too");
    }
    const feature = kebab(path.basename(file).replace(/\.[^.]+$/, ""));
    if (!DOC_OR_IMAGE.test(file) && !BROAD.has(feature)) {
      // one word (store, files) is named only at the start of a test's name, after v2- or desktop- at most: account-store is another thing
      const re = new RegExp(feature.includes("-") ? "(^|-)" + esc(feature) + "(-|$)" : "^((v2|desktop)-)?" + esc(feature) + "(-|$)");
      count(each((_, t) => !GUARDS.includes(t) && re.test(path.basename(t, ".test.js")), "named after " + feature));
    }
    if (/^web\/src\/.+\.css$/.test(file)) count(each((s) => /\bweb\b/.test(s) && /\.css\b/.test(s), "reads the console's styles (" + file + ")"));
    const ui = /^web\/src\/ui\/([^/]+)$/.exec(file);
    if (ui) for (const [view, parts] of Object.entries(views)) {
      if (parts.includes(ui[1])) count(each((s) => s.includes("web-src") && new RegExp("[\"'`]" + esc(view) + "[\"'`]|VIEWS\\." + esc(view) + "\\b").test(s), "reads the " + view + " view (" + file + ")"));
    }
    for (const [re, t] of DOC_TABLE) if (re.test(file)) add(t, "reads " + file);
    // safety before speed: whatever the server loads can break any test that starts the whole server
    if (SERVER_CODE.test(file)) {
      for (const t of startsServer) add(t, "starts the whole server (" + file + " is its code)");
      // required by nothing: it is started by a path worked out at run time, most likely by a file next to it
      if (!required().has(file)) {
        const dir = path.dirname(file) + "/";
        for (const t of tests) if (!GUARDS.includes(t) && [...reach.get(t)].some((f) => f !== file && f.startsWith(dir) && !f.slice(dir.length).includes("/"))) add(t, "uses code next to " + file + ", which nothing requires by name");
      }
    }
    // the console's source is what public/v2 is built from
    if (file.startsWith("web/src/")) { built = true; source = true; }
    if (file === "web/index.html" || file.startsWith("web/public/")) built = true;      // inputs of the build too
    if (!found && !DOC_OR_IMAGE.test(file)) return all("no test found for " + file);
  }
  if (built) {
    for (const t of BUILD_CHECKS) add(t, "checks the console build");
    each((s, t) => !madeUp.has(t) && s.includes("public/v2"), "reads the built console (public/v2)");
  }
  // a browser test can load the console's source straight into the page, and what that source imports is not followed
  if (source) each((_, t) => t.endsWith("-browser.test.js"), "a browser test, and the console's source changed");
  for (const g of GUARDS) add(g, "whole-repo guard");

  const picked = [], left = [];
  for (const file of tests) {
    if (reasons.has(file)) picked.push({ file, reasons: [...reasons.get(file)] });
    else if (madeUp.has(file)) left.push({ file, reason: "a test of the picker: the paths in it are made up" });
    else left.push({ file, reason: reach.get(file).has(SERVER_HELPER) ? "starts the whole server, and no code of the server changed" : "names nothing that changed and does not import it; not known to read it some other way" });
  }
  return { all: null, picked, left };
}

module.exports = { pick, names, says, imports, GUARDS, SCAN_TABLE };
