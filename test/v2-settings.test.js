// v2 settings: strict validation, per-login storage, defaults, and a file that cannot be used to smuggle values in.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const S = require("../v2/settings");

test("validate accepts only a #rrggbb accent and the known theme/density values, and rejects everything else", () => {
  assert.deepEqual(S.validate({ accent: "#2A6FD0" }), { ok: true, value: { accent: "#2a6fd0" } });
  assert.deepEqual(S.validate({ theme: "light", density: "compact" }), { ok: true, value: { theme: "light", density: "compact" } });
  for (const bad of [{ accent: "red" }, { accent: "#fff" }, { accent: "#12345g" }, { accent: "#2a6fd0; x:y" }, { accent: 5 }, { theme: "blue" }, { density: "tiny" }, { extra: 1 }, { accent: "#2a6fd0", extra: 1 }, {}, [], null, "x", { __proto__x: 1 }]) assert.equal(S.validate(bad).ok, false, JSON.stringify(bad));
  assert.match(S.validate({ accent: "red" }).error, /accent/); assert.match(S.validate({ extra: 1 }).error, /unknown setting/);
});

test("settings are stored per login with defaults, merged on update, and survive a reload", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "set-")), file = path.join(dir, "data", "settings.json");
  try {
    let t = 5; const s = S.createSettings({ file, now: () => t++ });
    assert.deepEqual(s.get("me@example.com"), S.DEFAULTS);
    assert.deepEqual(s.set("Me@example.com", { accent: "#0F7A70" }), { ok: true, settings: { ...S.DEFAULTS, accent: "#0f7a70", updatedAt: 5 } });
    assert.equal(s.get("me@example.com").accent, "#0f7a70", "logins are case-insensitive");
    s.set("me@example.com", { theme: "light" });
    assert.deepEqual(s.get("me@example.com"), { accent: "#0f7a70", theme: "light", density: "comfortable", updatedAt: 6 });
    assert.deepEqual(s.get("other@example.com"), S.DEFAULTS, "another person is unaffected");
    assert.equal(s.set("me@example.com", { accent: "nope" }).ok, false); assert.equal(s.get("me@example.com").accent, "#0f7a70", "a rejected update changes nothing");
    assert.equal(s.get("").accent, S.DEFAULTS.accent); s.set("", { density: "compact" }); assert.equal(s.get(undefined).density, "compact", "no login means the 'local' bucket");
    assert.equal(fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith(".tmp")).length, 0);
    assert.equal(S.createSettings({ file }).get("me@example.com").theme, "light");
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("a hand-edited or corrupt file cannot inject invalid values or crash the server", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "set-")), file = path.join(dir, "settings.json");
  try {
    fs.writeFileSync(file, JSON.stringify({ "me@example.com": { accent: "javascript:alert(1)", theme: "dark", density: "huge", evil: "<script>", updatedAt: 9 }, "__proto__": { accent: "#ffffff" } }));
    const s = S.createSettings({ file });
    assert.deepEqual(s.get("me@example.com"), { ...S.DEFAULTS, theme: "dark", updatedAt: 9 }, "only the valid values survive");
    assert.equal({}.accent, undefined, "no prototype pollution");
    fs.writeFileSync(file, "{broken"); const logs = [];
    assert.deepEqual(S.createSettings({ file, log: (m) => logs.push(m) }).get("x"), S.DEFAULTS); assert.match(logs[0], /could not read/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("sidebar layout: the server order, folders, filing and project colours are accepted, de-duplicated and kept through a reload", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "set-")), file = path.join(dir, "settings.json");
  try {
    const s = S.createSettings({ file }), sidebar = { serverOrder: ["b", "a", "b"], serverFolders: ["Lab"], serverIn: ["a=Lab"], projectColors: ["/work/app=#46d6c8"] };
    assert.equal(s.set("me@example.com", { sidebar }).ok, true);
    const want = { serverOrder: ["b", "a"], serverFolders: ["Lab"], serverIn: ["a=Lab"], projectColors: ["/work/app=#46d6c8"] };
    assert.deepEqual(s.get("me@example.com").sidebar, want, "kept, with the repeated alias dropped");
    assert.deepEqual(S.createSettings({ file }).get("me@example.com").sidebar, want, "and read back from the file");
    for (const bad of [{ serverOrder: "a" }, { serverFolders: [""] }, { serverIn: [5] }, { projectColors: ["x".repeat(301)] }]) assert.equal(S.validate({ sidebar: bad }).ok, false, JSON.stringify(bad));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("sidebar pinned: a known list of up to 500, kept per login in its order through a reload, and given to a Read only device", () => {
  const list = (n) => Array.from({ length: n }, (_, i) => "t" + i);
  assert.equal(S.validate({ sidebar: { pinned: list(500) } }).ok, true);
  assert.equal(S.validate({ sidebar: { pinned: list(501) } }).ok, false);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "set-")), file = path.join(dir, "settings.json"), pinned = ["srv/t1", "t2", "t1"];
  try {
    assert.equal(S.createSettings({ file }).set("me@example.com", { sidebar: { pinned } }).ok, true);
    const again = S.createSettings({ file });
    assert.deepEqual(again.get("me@example.com").sidebar.pinned, pinned); assert.equal(again.get("other@example.com").sidebar, undefined, "another login has none");
    assert.deepEqual(S.reducedSettings(again.get("me@example.com"), { folder: () => false, skill: () => false }).sidebar.pinned, pinned);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test("sidebar spaces: up to 3000 short entries; the other lists keep their 500", () => {
  const list = (n) => Array.from({ length: n }, (_, i) => "c\tt" + i + "\ta");
  assert.equal(S.validate({ sidebar: { spaces: list(3000) } }).ok, true);
  assert.equal(S.validate({ sidebar: { spaces: list(3001) } }).ok, false);
  assert.equal(S.validate({ sidebar: { names: list(501) } }).ok, false);
});

test("loginKey strips anything odd and is never empty", () => {
  assert.equal(S.loginKey("Me@example.com"), "me@example.com"); assert.equal(S.loginKey("a b/c"), "a_b_c"); assert.equal(S.loginKey(""), "local"); assert.equal(S.loginKey(null), "local");
  assert.equal(S.loginKey("x".repeat(500)).length, 120);
});

test("sidebar layout: widths are whole numbers inside the allowed range and the collapse flags are booleans; anything else is rejected", () => {
  const ok = (sidebar) => S.validate({ sidebar });
  assert.deepEqual(ok({ width: 300, panelWidth: 420, hidden: true }), { ok: true, value: { sidebar: { width: 300, panelWidth: 420, hidden: true } } });
  assert.deepEqual(ok({ width: 200 }).value, { sidebar: { width: 200 } }); assert.deepEqual(ok({ width: 420 }).value, { sidebar: { width: 420 } });
  assert.deepEqual(ok({ panelWidth: 280 }).value, { sidebar: { panelWidth: 280 } }); assert.deepEqual(ok({ panelWidth: 1200 }).value, { sidebar: { panelWidth: 1200 } });
  for (const bad of [{ width: 199 }, { width: 421 }, { width: 300.5 }, { width: "300" }, { width: null }, { width: NaN }, { width: Infinity }, { panelWidth: 279 }, { panelWidth: 1201 }, { hidden: "yes" }, { hidden: 1 }, { panelHidden: false }])
    assert.equal(ok(bad).ok, false, JSON.stringify(bad));
  assert.deepEqual(ok({ hidden: false, order: ["a"] }).value, { sidebar: { hidden: false, order: ["a"] } }, "mixes with the list settings");
});

test("what a Read only device gets: every list of the sidebar is said to hold folders, skills or neither, and one that is not is left out", () => {
  assert.deepEqual(Object.values(S.SIDEBAR_HOLDS).flat().sort(), [...S.SIDEBAR_KEYS].sort());
  const sidebar = Object.fromEntries(S.SIDEBAR_KEYS.map((k) => [k, k === "projectColors" ? ["/w/a=#112233", "/w/b=#112233"] : ["/w/a", "/w/b"]])), only = (x) => x === "/w/a";
  const r = S.reducedSettings({ ...S.DEFAULTS, tabs: { mux: "{}" }, later: "/w/b", sidebar: { ...sidebar, width: 300, hidden: true, sectionOrder: ["recent"], later: ["/w/b"] } }, { folder: only, skill: only });
  assert.deepEqual(Object.keys(r).sort(), ["accent", "density", "sidebar", "tabs", "theme"]); assert.deepEqual([r.sidebar.order, r.sidebar.collapsed, r.sidebar.projectColors, r.sidebar.archivedSkills], [["/w/a"], ["/w/a"], ["/w/a=#112233"], ["/w/a"]]);
  assert.deepEqual([r.sidebar.names, r.sidebar.width, r.sidebar.hidden, r.sidebar.sectionOrder, "later" in r.sidebar], [["/w/a", "/w/b"], 300, true, ["recent"], false]); assert.deepEqual(S.reducedSettings({ ...S.DEFAULTS }, {}), { ...S.DEFAULTS });
});
