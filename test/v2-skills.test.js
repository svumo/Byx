// v2 skill discovery: user profiles (~/.claude*/skills) and project folders, frontmatter parsing, dedupe, symlinks.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { discoverSkills, parseFrontmatter } = require("../v2/skills");

function skill(root, name, fm, body = "body") { const d = path.join(root, name); fs.mkdirSync(d, { recursive: true }); fs.writeFileSync(path.join(d, "SKILL.md"), fm == null ? body : "---\n" + fm + "\n---\n" + body); }

test("parseFrontmatter reads plain, quoted and folded values and ignores files without frontmatter", () => {
  assert.deepEqual(parseFrontmatter('---\nname: ui-check\ndescription: "Verify a UI: widths"\nother: \'x\'\n---\nbody'), { name: "ui-check", description: "Verify a UI: widths", other: "x" });
  assert.equal(parseFrontmatter("---\ndescription: >\n  first line\n  second line\nname: n\n---\n").description, "first line second line");
  assert.deepEqual(parseFrontmatter("no frontmatter here"), {});
  assert.deepEqual(parseFrontmatter(null), {});
});

test("discoverSkills: finds user and project skills, dedupes by name, lists every source, skips junk", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-")), proj = path.join(home, "work", "example-app");
  try {
    skill(path.join(home, ".claude", "skills"), "ui-check", "name: ui-check\ndescription: Verify UI");
    skill(path.join(home, ".claude-work", "skills"), "ui-check", "name: ui-check\ndescription: Verify UI");
    skill(path.join(home, ".claude-work", "skills"), "tldr", "description: Short status");          // no name: the folder name is the id
    skill(path.join(home, ".claude", "skills"), "no-frontmatter", null);                              // still a skill, no description
    fs.mkdirSync(path.join(home, ".claude", "skills", "empty-folder"), { recursive: true });         // no SKILL.md: not a skill
    fs.mkdirSync(path.join(home, ".other", "skills", "x"), { recursive: true });                      // not a .claude* profile
    skill(path.join(proj, ".claude", "skills"), "deploy-app", "name: deploy-app\ndescription: Deploy this repo");
    skill(path.join(proj, ".claude", "skills"), "ui-check", "name: ui-check\ndescription: project copy");
    const r = discoverSkills({ home, projects: [{ name: "example-app", path: proj }, { name: "gone", path: path.join(home, "missing") }] });
    assert.deepEqual(r.map((s) => s.id), ["deploy-app", "no-frontmatter", "tldr", "ui-check"]);
    const ui = r.find((s) => s.id === "ui-check");
    assert.equal(ui.description, "Verify UI");
    assert.deepEqual(ui.sources, [{ kind: "user", root: ".claude" }, { kind: "user", root: ".claude-work" }, { kind: "project", root: "example-app" }]);
    assert.equal(r.find((s) => s.id === "tldr").description, "Short status");
    assert.deepEqual(r.find((s) => s.id === "deploy-app").sources, [{ kind: "project", root: "example-app" }]);
    assert.ok(!JSON.stringify(r).includes(home.replace(/\\/g, "\\\\")), "no absolute paths in the result");
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

test("discoverSkills follows a symlinked skills folder (shared skills) and copes with a missing home", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sk-")), shared = path.join(home, "shared");
  try {
    skill(shared, "graphify", "name: graphify\ndescription: Knowledge graph");
    fs.mkdirSync(path.join(home, ".claude-work"), { recursive: true });
    try { fs.symlinkSync(shared, path.join(home, ".claude-work", "skills"), "junction"); } catch (e) { return; }   // cannot create links here: nothing to prove
    assert.deepEqual(discoverSkills({ home }).map((s) => s.id), ["graphify"]);
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
  assert.deepEqual(discoverSkills({ home: path.join(os.tmpdir(), "definitely-not-here-" + Date.now()) }), []);
});
