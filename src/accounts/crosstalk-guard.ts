// Crosstalk's shared setup.json: the usage guard it holds. Only that one file of the shared folder is opened; usage, sessions, inbox and handoffs never are.
// The format is claude-crosstalk's docs/setup-json.md (PR #11, commit 15a49d9, version 1.10.0), and the profile name follows profileName() of its hooks/core.mjs:
//   usageStop (0 = off, missing = 93), usageProfiles { profile: 0..100 } (1.10.0 on), usageLarge { stop, context } | false (missing = 85 at 60; stop 0 = off).
//   From 1.10.0 a profile that is off has no large-session stop either; before it, the large-session rule works on its own.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { Env } from "../platform/types.ts";

export const PER_ACCOUNT_SINCE = "1.10.0";
const STOP = 93, LARGE = { stop: 85, context: 60 };
export const FIRST_SETUP = JSON.stringify({ usageStop: 0, usageLarge: false }, null, 2) + "\n";

export type Setup = Record<string, any>;
export type Read = { problem: "" | "link" | "invalid"; text: string | null; setup: Setup };
export interface Guard { scope: "account" | "shared"; state: "on" | "off" | "partly"; stop: number; large: { stop: number; context: number } | null; locked: "" | "env" | "link" | "invalid" | "shared_name" }

const fail = (code: string, message: string) => Object.assign(new Error(message), { code });
const percent = (v: unknown, min = 0): number | null => (typeof v === "number" && Number.isInteger(v) && v >= min && v <= 100 ? v : null);
const isObject = (v: unknown): v is Setup => !!v && typeof v === "object" && !Array.isArray(v);

export function sharedDir(env: Env = process.env, home: string = os.homedir()): string {
  return env.CLAUDE_CROSSTALK_DIR || path.join(env.CLAUDE_CROSSTALK_HOME || home, ".claude-crosstalk");
}

/** CLAUDE_CROSSTALK_USAGE_STOP as Byx's chats get it: it wins over the file. null when unset or not a value Crosstalk takes. */
export function envStop(env: Env): number | null {
  const v = String(env.CLAUDE_CROSSTALK_USAGE_STOP || "").trim().toLowerCase().replace(/%$/, "");
  if (v === "off") return 0;
  return /^\d+$/.test(v) ? percent(Number(v), 1) : null;
}

const cleanName = (s: unknown): string => String(s ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]+/g, "-").replace(/^-+|-+$/g, "");
const norm = (p: unknown): string => String(p ?? "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
/** What Crosstalk calls an account's sessions. dir "" is the default login (CLAUDE_CONFIG_DIR unset). */
export function profileOf(dir: string, setup: Setup, env: Env, home: string): string {
  const names = isObject(setup.names) ? setup.names : {};
  const key = Object.keys(names).find((k) => norm(k).toLowerCase() === norm(dir || path.join(home, ".claude")).toLowerCase());
  const given = cleanName(env.CLAUDE_CROSSTALK_NAME || (key ? names[key] : ""));
  if (given) return given;
  const folder = norm(dir).split("/").pop() || "";
  if (!folder || folder === ".claude") return "default";
  return cleanName(folder.replace(/^\.claude-/, "").replace(/^\./, "")) || "default";
}

export function readSetup(folder: string): Read {
  const file = path.join(folder, "setup.json"), none = (problem: Read["problem"]): Read => ({ problem, text: null, setup: {} });
  try {
    if (fs.lstatSync(file).isSymbolicLink()) return none("link");
    const text = fs.readFileSync(file, "utf8");
    const setup = JSON.parse(text.replace(/^\uFEFF/, ""));
    return isObject(setup) ? { problem: "", text, setup } : { problem: "invalid", text, setup: {} };
  } catch (e: any) { return e && e.code === "ENOENT" ? none("") : none("invalid"); }
}

const atLeast = (version: string, min: string): boolean => {
  const a = version.split(".").map((n) => parseInt(n, 10) || 0), b = min.split(".").map(Number);
  for (let i = 0; i < 3; i++) if ((a[i] || 0) !== b[i]) return (a[i] || 0) > b[i]!;
  return true;
};
export const perAccount = (version: string): boolean => atLeast(version, PER_ACCOUNT_SINCE);

/** What the guard does for a profile, with the installed version's rules. */
export function guardOf(read: Read, profile: string, version: string, env: Env): Guard {
  const own = perAccount(version), s = read.setup, fromEnv = envStop(env);
  const entry = own && isObject(s.usageProfiles) && Object.hasOwn(s.usageProfiles, profile) ? percent(s.usageProfiles[profile]) : null;
  const stop = fromEnv ?? entry ?? percent(s.usageStop) ?? STOP;
  let large = s.usageLarge === false || s.usageLarge?.stop === 0 ? null : { stop: percent(s.usageLarge?.stop, 1) ?? LARGE.stop, context: percent(s.usageLarge?.context, 1) ?? LARGE.context };
  if (own && stop === 0) large = null;
  const state = stop === 0 ? (large ? "partly" : "off") : !own && !large ? "partly" : "on";
  return { scope: own ? "account" : "shared", state, stop, large, locked: read.problem || (fromEnv !== null ? "env" : "") };
}

/** Before a first install: the folder with both rules off. null when the folder is already there (nothing is written). The result takes it back, if nothing changed. */
export function firstSetup(folder: string): { takeBack(): boolean } | null {
  if (fs.existsSync(folder)) return null;
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "setup.json");
  try { fs.writeFileSync(file, FIRST_SETUP, { flag: "wx" }); } catch (e: any) {
    // a folder left behind would count as an existing one next time, and the guard would start on
    try { if (e?.code !== "EEXIST") fs.rmSync(file, { force: true }); fs.rmdirSync(folder); } catch { /* something else is in it */ }
    throw e;
  }
  return {
    takeBack() {
      try {
        if (fs.readdirSync(folder).join("/") !== "setup.json" || fs.readFileSync(file, "utf8") !== FIRST_SETUP) return false;
        fs.unlinkSync(file); fs.rmdirSync(folder); return true;
      } catch { return false; }
    },
  };
}

/** Turns one profile's guard on or off: its usageProfiles entry and nothing else. own: the percentage to put back when it is turned on. Gives the entry it replaced (0: none). */
export function writeGuard(folder: string, profile: string, on: boolean, own = 0): number {
  const before = readSetup(folder);
  if (before.problem === "link") throw fail("link", "setup.json is a link, so Byx does not write to it.");
  if (before.problem) throw fail("invalid", "setup.json is not valid JSON, so Byx does not write to it. Fix it, or delete it to start from the defaults.");
  const entries: Setup = isObject(before.setup.usageProfiles) ? { ...before.setup.usageProfiles } : {};
  const was = Object.hasOwn(entries, profile) ? percent(entries[profile]) ?? 0 : 0;
  if (on && was > 0) return was;      // on already, with a percentage of its own (set in a chat since the page read it): left as it is
  if (!on) entries[profile] = 0;
  else if (own > 0) entries[profile] = own;
  else if ((percent(before.setup.usageStop) ?? STOP) > 0) delete entries[profile];
  else entries[profile] = STOP;
  const next: Setup = { ...before.setup, usageProfiles: entries };
  if (!Object.keys(entries).length) delete next.usageProfiles;
  fs.mkdirSync(folder, { recursive: true });
  const file = path.join(folder, "setup.json"), temp = file + "." + process.pid + ".tmp";
  try {
    if (before.text !== null) fs.copyFileSync(file, temp);      // a copy has the file's permissions, so the rename does not open up a file its owner closed
    fs.writeFileSync(temp, JSON.stringify(next, null, 2) + "\n");
    const now = readSetup(folder);
    if (now.problem || now.text !== before.text) throw fail("changed", "setup.json changed while Byx was writing it. Try again.");
    fs.renameSync(temp, file);
  } catch (e: any) {
    // Windows refuses to replace a file another program has open; anywhere, the folder can be closed to Byx
    if (e && ["EPERM", "EACCES", "EBUSY", "EROFS"].includes(e.code)) throw fail("held", "setup.json is in use or closed to Byx, so nothing was changed. Try again.");
    throw e;
  } finally { fs.rmSync(temp, { force: true }); }
  return was;
}
