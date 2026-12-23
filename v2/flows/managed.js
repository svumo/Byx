"use strict";
// Managed Claude Code settings belong to the computer's administrator, and no flag switches them off (--setting-sources "" does not). They can add a plan
// token to a step's requests, or send the key to another address, so a computer whose managed settings choose the sign-in is refused, before a run and before
// every AI step. Read here: managed-settings.json and managed-settings.d/*.json, on Windows the policy value in the registry, on macOS the managed
// preferences. Not read: settings an organisation serves from Anthropic (Claude Code does not fetch those for a key from an
// apiKeyHelper), and the Windows policy seen from inside WSL (.github/SECURITY.md).
const fs = require("fs"), path = require("path"), os = require("os"), cp = require("child_process");

const CHOOSES = "This computer's managed Claude Code settings choose the sign-in, so Workflows cannot promise that only the API key is used.";
const UNREADABLE = "Byx could not read this computer's managed Claude Code settings, so Workflows cannot promise that only the API key is used.";

// Every ANTHROPIC_* variable counts (sign-ins, keys, addresses, headers, and whatever comes next) except the ones that only name models or set logging.
const HARMLESS = /^ANTHROPIC_(LOG$|((DEFAULT_[A-Z]+|SMALL_FAST|CUSTOM)_)?MODEL)|^CLAUDE_CODE_USE_(POWERSHELL_TOOL|NATIVE_FILE_SEARCH|COWORK_PLUGINS)$/i;
const SIGN_IN = /^(ANTHROPIC_|CLAUDE_CODE_(OAUTH_|USE_|API_KEY_FILE|API_BASE_URL))/i;
const isObject = (v) => !!v && typeof v === "object" && !Array.isArray(v);

// policyHelper is a program that writes such settings.
const KEYS = ["apiKeyHelper", "policyHelper", "enforceAnthropicSignIn", "allowedProviders", "inferenceIdpOidc", "customHeadersHelper"];

/** Does one managed settings object choose how a step signs in or where its requests go? */
function chooses(settings) {
  if (Object.keys(settings).some((k) => KEYS.includes(k) || k.startsWith("forceLogin"))) return true;
  return Object.keys(isObject(settings.env) ? settings.env : {}).some((name) => SIGN_IN.test(name) && !HARMLESS.test(name));
}
function judge(text) {
  let settings; try { settings = JSON.parse(text.replace(/^\uFEFF/, "")); } catch { return UNREADABLE; }
  if (!isObject(settings) || (settings.env != null && !isObject(settings.env))) return UNREADABLE;
  return chooses(settings) ? CHOOSES : "";
}

/** The folders Claude Code reads managed settings from. */
function defaultDirs(platform, env) {
  if (platform === "win32") return [path.join(env.ProgramW6432 || env.ProgramFiles || "C:\\Program Files", "ClaudeCode")];
  return [platform === "darwin" ? "/Library/Application Support/ClaudeCode" : "/etc/claude-code"];
}

const missing = (e) => e.code === "ENOENT" || e.code === "ENOTDIR";
const run = (file, args) => new Promise((resolve) => { cp.execFile(file, args, { encoding: "utf8", windowsHide: true, timeout: 10000 }, (error, stdout) => resolve({ error, stdout: String(stdout || "") })); });

/** -> "" when nothing managed touches the sign-in, else the one sentence to show. The arguments are for tests. */
async function problem({ platform = process.platform, env = process.env, dirs = defaultDirs(platform, env), prefs = "/Library/Managed Preferences", exec = run } = {}) {
  for (const dir of dirs) {
    let extra = [];
    try { extra = fs.readdirSync(path.join(dir, "managed-settings.d")).filter((n) => n.endsWith(".json") && !n.startsWith(".")); }
    catch (e) { if (!missing(e)) return UNREADABLE; }
    for (const file of [path.join(dir, "managed-settings.json"), ...extra.sort().map((n) => path.join(dir, "managed-settings.d", n))]) {
      let text; try { text = fs.readFileSync(file, "utf8"); } catch (e) { if (missing(e)) continue; return UNREADABLE; }
      const why = judge(text); if (why) return why;
    }
  }
  if (platform === "win32") {
    const reg = path.join(env.SystemRoot || "C:\\Windows", "System32", "reg.exe");
    for (const hive of ["HKLM", "HKCU"]) {
      const { error, stdout } = await exec(reg, ["query", hive + "\\SOFTWARE\\Policies\\ClaudeCode", "/v", "Settings", "/reg:64"]);
      if (error) { if (error.code === 1) continue; return UNREADABLE; }      // 1: there is no such value
      const value = /^\s+Settings\s+REG_\w+\s+([\s\S]*)$/m.exec(stdout);
      const why = value ? judge(value[1].trim()) : UNREADABLE; if (why) return why;
    }
  }
  if (platform === "darwin") {
    let user = ""; try { user = os.userInfo().username; } catch { /* no name: the computer's own file only */ }
    for (const at of [prefs, ...(user ? [path.join(prefs, user)] : [])]) {
      const file = path.join(at, "com.anthropic.claudecode.plist");
      try { fs.statSync(file); } catch (e) { if (missing(e)) continue; return UNREADABLE; }
      const { error, stdout } = await exec("/usr/bin/plutil", ["-convert", "json", "-o", "-", file]);
      const why = error ? UNREADABLE : judge(stdout); if (why) return why;
    }
  }
  return "";
}

module.exports = { problem, defaultDirs, CHOOSES, UNREADABLE };
