// A stand-in for `claude plugin ...` (test/crosstalk.test.js). It logs its arguments, folder, variable names and Crosstalk's setup.json as it is at
// that moment, and keeps each account's "installed" plugins in plugins.json in that account's folder. STANDIN_FAIL=1: install fails (=touch: after leaving a
// file in the shared folder; =late: after the plugin is in; =update: install works, an update fails; =unread: after a remove the list cannot be read). STANDIN_SLOW: a file; the one list that finds it takes it away and answers late. STANDIN_HANG=1: a change never ends (=list: the list never does).
"use strict";
const fs = require("fs"), path = require("path");
const args = process.argv.slice(2), dir = process.env.CLAUDE_CONFIG_DIR || process.env.STANDIN_DEFAULT;
let setup = null;
try { setup = fs.readFileSync(path.join(process.env.CLAUDE_CROSSTALK_DIR, "setup.json"), "utf8"); } catch { /* none */ }
fs.appendFileSync(process.env.STANDIN_LOG, JSON.stringify({ args, cwd: process.cwd(), configDir: process.env.CLAUDE_CONFIG_DIR || "", env: Object.keys(process.env), git: process.env.GIT_TERMINAL_PROMPT, setup }) + "\n");
const file = path.join(dir, "plugins.json");
let list = [];
try { list = JSON.parse(fs.readFileSync(file, "utf8")); } catch { /* none */ }
const save = () => fs.writeFileSync(file, JSON.stringify(list));
const verb = args[1];
const HANG = process.env.STANDIN_HANG, FAIL = process.env.STANDIN_FAIL;
if (HANG === "list" ? verb === "list" : HANG === "1" && verb !== "list") setInterval(() => {}, 1000);
else if (verb === "list" && process.env.STANDIN_SLOW && fs.existsSync(process.env.STANDIN_SLOW)) { fs.unlinkSync(process.env.STANDIN_SLOW); setTimeout(() => process.stdout.write(JSON.stringify(list)), 2500); }
else if (verb === "list") process.stdout.write(JSON.stringify(list));
else if (FAIL === "update" && args.includes("update")) { process.stderr.write("could not reach the marketplace\n"); process.exitCode = 1; }
else if (verb === "install") {
  if (FAIL === "touch") fs.writeFileSync(path.join(process.env.CLAUDE_CROSSTALK_DIR, "other.json"), "{}");
  if (FAIL && !["late", "update", "unread"].includes(FAIL)) { process.stderr.write("\u001b[31mcould not clone the marketplace\u001b[0m\n"); process.exit(1); }
  list.push({ id: "crosstalk@claude-crosstalk", version: process.env.STANDIN_VERSION || "1.10.0", scope: "user", enabled: true }); save();
  if (FAIL === "late") { process.stderr.write("a last step went wrong\n"); process.exitCode = 1; }
} else if (verb === "uninstall" && FAIL === "unread") { fs.writeFileSync(file, '{"not":"a list"}'); process.stdout.write("Successfully uninstalled plugin: crosstalk\n"); }
else if (verb === "uninstall") { list = list.filter((p) => p.id !== "crosstalk@claude-crosstalk" || p.scope !== "user"); save(); }
