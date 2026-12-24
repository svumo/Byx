"use strict";
// R3: the console's stylesheets are split by area. main.js imports every one of them, in cascade order; the old mixed files are gone.
const test = require("node:test"), assert = require("node:assert/strict"), fs = require("fs"), path = require("path");
const src = (f) => path.join(__dirname, "..", "web", "src", f);
const AREAS = ["tokens", "components", "shell", "sidebar", "chat", "composer", "details", "split", "newchat", "pages", "fleet", "library", "setup", "memory", "settings", "states", "web"];

test("main.js imports the area stylesheets in cascade order, and nothing else imports a stylesheet", () => {
  const main = fs.readFileSync(src("main.js"), "utf8");
  const got = [...main.matchAll(/^import "\.\/([\w-]+)\.css";/gm)].map((m) => m[1]);
  assert.deepEqual(got, AREAS);
  for (const a of AREAS) assert.ok(fs.existsSync(src(a + ".css")), a + ".css exists");
  const js = (d) => fs.readdirSync(src(d)).filter((f) => f.endsWith(".js")).map((f) => path.join(d, f));
  for (const f of [...js("ui"), ...js("lib"), "app.js"]) assert.ok(!/^import\s+"[^"]+\.css";/m.test(fs.readFileSync(src(f), "utf8")), f + " imports no stylesheet (main.js holds the order)");
});

test("the old mixed stylesheets are gone", () => {
  for (const f of ["app.css", "screens.css", "term.css", "security.css", "usage.css"]) assert.ok(!fs.existsSync(src(f)), f + " was split");
  const listed = fs.readdirSync(src(".")).filter((f) => f.endsWith(".css")).map((f) => f.replace(/\.css$/, "")).sort();
  assert.deepEqual(listed, AREAS.slice().sort(), "every stylesheet in web/src is imported");
});
