// GitHub Copilot CLI (account kind "copilot"). On Windows it is an npm .cmd shim, which node-pty starts fine.
// Copilot has no hooks: it writes its own session log (<COPILOT_HOME>/session-state/<sid>/events.jsonl), which poll() translates into the hook-style events a Claude
// terminal gets (copilot-events.js) and appends to <id>.events.jsonl, so the bridge reads permission mode, model and failures from one place for every CLI.
import fs from "node:fs";
import path from "node:path";
import copilotEvents from "../../../server/copilot-events.js";
import jsonlTail from "../../../server/jsonl-tail.js";
import * as PLAT from "../../platform/index.ts";
import type { Env } from "../../platform/types.ts";
import * as reader from "../transcript/copilot.ts";
import { CLAUDE_ONLY_MODEL, emptyStats, watchScreen } from "./types.ts";
import type { Agent, Cli, Stats } from "./types.ts";

const { createTranslator } = copilotEvents, { createTail } = jsonlTail;

export function findCopilot(env: Env = process.env): string | null {
  if (env.BYX_COPILOT_BIN && fs.existsSync(env.BYX_COPILOT_BIN)) return env.BYX_COPILOT_BIN;
  return PLAT.findBinary("copilot", { env, shims: true });
}
// Byx never reads a GitHub token and never passes one on. A host GH_TOKEN / GITHUB_TOKEN would outrank Copilot's own stored login, so it is dropped here:
// the terminal uses whatever login the copilot program already has in COPILOT_HOME (which this module sets, and never opens).
export function copilotEnv(base: Env | null | undefined): Record<string, string> {
  const e: Record<string, string> = {};
  for (const [k, v] of Object.entries(base || {})) { if (/^(?:GH_TOKEN|GITHUB_TOKEN)$/i.test(k) || /^COPILOT_HOME$/i.test(k)) continue; if (v != null) e[k] = String(v); }
  return e;
}
export const COPILOT_NOT_LOGGED = /Please use \/login to sign in|You must be logged in to send messages/i;
// Copilot is ready for a first message when its status bar offers "/ commands" and no turn is running (events.jsonl does not exist before the first message).
export const copilotReady = (rows: string[]): boolean => { const s = rows.join("\n"); return /\/\s*commands/.test(s) && !/ctrl\+c\s*interrupt/i.test(s) && /❯/.test(s); };

// Tokens a Copilot session used from `fromByte` on: one session.usage_record per model call (inputTokens already includes the cache).
export function copilotStats(file: string, fromByte = 0): Stats {
  const out = emptyStats();
  let raw: string; try { const b = fs.readFileSync(file); raw = (fromByte > 0 ? b.subarray(fromByte) : b).toString("utf8"); } catch { return out; }
  for (const line of raw.split("\n")) {
    if (!line || line.charCodeAt(0) !== 123) continue;
    let j; try { j = JSON.parse(line); } catch { continue; }
    const d = j && j.data;
    if (j.type === "session.usage_record" && d && d.usage) { const u = d.usage, cr = u.cacheReadTokens || 0, cw = u.cacheWriteTokens || 0; out.input += Math.max(0, (u.inputTokens || 0) - cr - cw); out.output += u.outputTokens || 0; out.cacheRead += cr; out.cacheWrite += cw; }
    else if (j.type === "assistant.message" && d && typeof d.content === "string" && d.content.trim() && !(Array.isArray(d.toolRequests) && d.toolRequests.length)) out.text = d.content;
  }
  out.tokens = out.input + out.output + out.cacheWrite; return out;
}

// The modes the mode chip offers on a Copilot terminal: acceptEdits and auto have no Copilot equivalent. args() below gives each its flag.
export const COPILOT_MODES: readonly string[] = ["plan", "default", "bypassPermissions"];

/** What is known about Copilot CLI with nothing started (agents/types.ts Cli). */
export const COPILOT: Cli = {
  kind: "copilot",
  label: "copilot",
  name: "Copilot",
  product: "GitHub Copilot",
  find: findCopilot,
  notFound: "copilot executable not found (npm i -g @github/copilot, or set BYX_COPILOT_BIN)",
  adoptsSid: false,
  interruptKey: "\x03",      // Copilot: Ctrl+C once stops a running turn (Esc does nothing there)
  readsBox: false,
  lockSid: (t) => t.sid,
  modes: COPILOT_MODES,
  modelIsFlag: true,
  ignoresModel: (model) => CLAUDE_ONLY_MODEL.test(model),      // not Claude Code's own aliases ("sonnet"): Copilot says Model "sonnet" is not available
  modelId: (name) => name,
  refusesModel: (name, listed) => (listed ? "" : name.slice(0, 40) + " is not a model a Copilot terminal offers"),      // only what the account's list has
  reader: (o) => reader.createNormalizer(o),
};

export interface CopilotDeps { imagesDir: string; modes: () => string[]; fail: (msg: string, extra?: { code?: string; noRetry?: boolean }) => Error }

export function createCopilot(d: CopilotDeps): Agent {
  return {
    ...COPILOT,
    notLoggedMsg: () => "Copilot is not signed in on this machine. Run `copilot login` in a terminal (or /login in a Copilot chat), then try again",
    // Copilot launch flags. Modes: plan -> --mode plan, bypass -> --allow-all-tools (only with BYX_ALLOW_BYPASS=1), anything else asks each time. The model
    // is a flag (a change restarts the terminal); "auto" is passed as it is (Copilot picks), no model = the person's own Copilot default. imagesDir (<data>/term-images, src/terminals/imagesDir.ts) is the folder chat pictures are saved in: without --add-dir
    // Copilot stops on an "Allow path access" prompt when the prompt names one.
    args(t, l) {
      const a = ["--no-auto-update"]; if (l.resume) a.push("--resume=" + t.sid); else a.push("--session-id", t.sid);
      if (t.model && !COPILOT.ignoresModel(t.model)) a.push("--model", t.model);
      const mode = d.modes().includes(t.permissionMode) ? t.permissionMode : "default";
      if (mode === "plan") a.push("--mode", "plan"); else if (mode === "bypassPermissions") a.push("--allow-all-tools");
      const imgs = d.imagesDir; try { fs.mkdirSync(imgs, { recursive: true }); } catch {}
      for (const x of [...(t.addDirs || []), imgs]) a.push("--add-dir", x);
      return a;
    },
    // `copilot login` opens the browser with a loopback callback on this machine; from another machine the device code (`--device-code`)
    loginArgs: (l) => (l.remote ? ["login", "--device-code"] : ["login"]),
    env: (base) => copilotEnv(base),
    finish(t, env, l) {
      if (!l.dir) throw d.fail("unknown account: " + t.account, { noRetry: true });
      env.COPILOT_HOME = l.dir;      // the folder the copilot program keeps its own login and session logs in; only <session>/events.jsonl is ever read here
      const sess = path.join(l.dir, "session-state", t.sid, "events.jsonl");
      t.transcript = sess; t.cop = { tr: createTranslator(), tail: createTail(sess, l.resume && fs.existsSync(sess) ? { lastBytes: 0 } : {}), loginChk: -1 };
    },
    poll(t, core, o) {
      const c = t.cop; if (!c) return;
      for (const l of c.tail.read(o).lines) for (const ev of c.tr.push(l)) { try { fs.appendFileSync(t.eventsFile, JSON.stringify(ev) + "\n"); } catch {} core.onEvent(t, ev); }
      watchScreen(t, core, c, { ready: copilotReady, signedOut: (rows) => COPILOT_NOT_LOGGED.test(rows.join("\n")) });
    },
    stats: (t, _since, from) => copilotStats(t.transcript || "", from),
  };
}
