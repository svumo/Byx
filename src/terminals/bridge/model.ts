// The model of one chat: what the person picked (t.model, the launch value) and what answers (t.running), kept apart so the chat shows the truth and resumes on the choice.
// Pure: works on the terminal's record. Claude is fed from its session file (claudeModelReader, on the bytes followActivity reads); Copilot and Codex from their translated events.
type Any = any;

export type ModelEvent = { type: "pick"; id?: string; label?: string; at?: number } | { type: "answer"; model: string; at?: number };

const ONE_M = /\[1m\]$/i;
const base = (id: string) => String(id || "").replace(ONE_M, "");
const undated = (id: string) => base(id).replace(/-\d{8}$/, "");
const LABEL_1M = " (1M)";      // how a name not in the list says its 1M window, until the answer gives the id
const NEVER_PINNED = new Set(["", "auto", "default", "opusplan"]);
const LIST_FRESH_MS = 24 * 3600 * 1000;
const FAMILY = /^(sonnet|opus|haiku|fable)$/;

/** Is `running` what the pick `picked` means? */
export function matches(picked: string, running: string): boolean {
  const p = base(picked);
  if (NEVER_PINNED.has(p)) return false;
  if (FAMILY.test(p)) return String(running).startsWith("claude-" + p);
  return undated(running) === undated(p);
}
const pinOf = (picked: string, running: string) => base(running) + (ONE_M.test(picked) ? "[1m]" : "");

export function pickModel(t: Any, id: string, at = Date.now()): void {
  t.model = id; t.pinned = ""; t.pickNewer = true; t.waitLabel = ""; t.resumeNote = ""; t.oldPin = false; t.modelAt = Math.max(t.modelAt || 0, at);
}

/**
 * Said before this run of the tool started, in a chat with nothing recorded from a run of its own yet (saved by an older Byx, or taken over). Such history is only read to know what the chat
 * last ran: its picks do not count (the run was started with the saved choice), and its pin (t.oldPin) follows the newest answer and gives way to the first matching answer of this run.
 */
const isHistory = (t: Any, at: number): boolean => at > 0 && !(t.launchedAt && at >= t.launchedAt) && (!t.modelAt || !!t.oldPin);

/** -> true when something changed. An event older than the last change applied is a replay of the session file: ignored. */
export function applyModel(t: Any, ev: ModelEvent): boolean {
  const at = ev.at || 0;
  if (at && t.modelAt && at < t.modelAt) return false;
  const past = isHistory(t, at);
  if (ev.type === "pick") {
    if (past) return false;
    if (ev.id) pickModel(t, ev.id, at);
    else { t.waitLabel = ev.label || ""; t.pickNewer = true; t.pinned = ""; t.resumeNote = ""; t.oldPin = false; t.modelAt = Math.max(t.modelAt || 0, at); }
    return true;
  }
  const before = JSON.stringify([t.model, t.running, t.pinned, t.pickNewer, t.waitLabel]);
  t.running = ev.model; t.pickNewer = false;
  if (t.waitLabel) { t.model = ev.model + (t.waitLabel.endsWith(LABEL_1M) ? "[1m]" : ""); t.waitLabel = ""; }
  const fits = matches(t.model, ev.model);
  if (past) { t.pinned = fits ? pinOf(t.model, ev.model) : ""; t.oldPin = true; }
  else if (fits && (!t.pinned || t.oldPin)) { t.pinned = pinOf(t.model, ev.model); t.oldPin = false; }
  if (at) t.modelAt = at;
  return before !== JSON.stringify([t.model, t.running, t.pinned, t.pickNewer, t.waitLabel]);
}

/** The "no longer offered" line has been read once the model it names has answered: it goes with the person's next message or the next start. */
export function settleNote(t: Any): void { if (t.resumeNote && !t.pickNewer) t.resumeNote = ""; }

/** The model the chat shows: the newer of what answers and the last pick; before the first answer, the pick. An answer never names the 1M window, so that comes from the pick it matches. */
export function shownModel(t: Any): string {
  if (!t) return "";
  if (t.pickNewer) return t.waitLabel || t.model || "";
  return t.running ? (matches(t.model, t.running) ? pinOf(t.model, t.running) : t.running) : t.model || "";
}

/** The model the person is on by choice, sent beside the shown one: the version the pick is pinned to, else the pick itself ("" = none). It is what a resume goes back to. */
export const pickedModel = (t: Any): string => (t && (t.waitLabel || t.pinned || t.model)) || "";

/** Claude Code moved off the pick by itself, so picking the same one again is a real change. */
export const switchedAway = (t: Any): boolean => !!(t.running && !t.pickNewer && t.model && !NEVER_PINNED.has(base(t.model)) && !matches(t.model, t.running));

/**
 * Is picking `picked`, the chat's own pick, still a real change? Yes when Claude Code moved off it, and when it is a family ("opus") that now means another version than the chat
 * runs or is pinned to. When the list does not say what it means, a pinned chat is moved: Claude Code decides.
 */
export function pickMoves(t: Any, picked: string, list: Any): boolean {
  if (t.waitLabel || switchedAway(t)) return true;
  const fam = base(picked), on = [t.pinned, t.pickNewer ? "" : t.running].filter(Boolean);
  if (!FAMILY.test(fam) || !on.length) return false;
  const row = ((list && list.defaults) || []).find((d: Any) => d.id === fam);
  return row && row.resolves ? on.some((v: string) => undated(v) !== undated(row.resolves)) : !!t.pinned;
}

const nameOf = (id: string, list: Any): string => {
  const hit = [...(list.models || []), ...(list.defaults || [])].find((m: Any) => m.id === base(id));
  if (hit) return hit.label;
  const v = /^claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?:-\d{8})?$/.exec(base(id));
  return v ? v[1]!.charAt(0).toUpperCase() + v[1]!.slice(1) + " " + v[2] + (v[3] ? "." + v[3] : "") : base(id);
};

/**
 * The model a launch passes. The pinned version, unless a list read from the tool no longer offers it (or offers it only as disabled): then the current default of the same
 * family (Copilot and Codex: Auto) and a line for the chat. A built-in, bundled or missing list never does this, nor one that is over a day old or was made before the chat's last answer
 * (list.asOf): a version newer than the list is not "gone". Nor when the family's default is no better (the same version, or disabled too).
 */
export function resumeChoice(t: Any, list: Any, now = Date.now()): { model: string; note: string } {
  const pinned = String(t.pinned || "");
  if (!pinned || !list || list.source !== "tool" || list.bundled) return { model: pinned || t.model || "", note: "" };
  if (list.fetchedAt && now - list.fetchedAt > LIST_FRESH_MS || list.asOf && t.modelAt && list.asOf < t.modelAt) return { model: pinned, note: "" };
  const hit = list.models.find((m: Any) => undated(m.id) === undated(pinned));
  if (hit && !hit.disabled) return { model: pinned, note: "" };
  const fam = /^claude-(sonnet|opus|haiku|fable)-/.exec(pinned), alias = list.defaults.find((d: Any) => fam && d.id === fam[1]);
  if (alias && (alias.disabled || undated(alias.resolves || "") === undated(pinned))) return { model: pinned, note: "" };
  const model = alias ? alias.id + (ONE_M.test(pinned) ? "[1m]" : "") : list.defaults.some((d: Any) => d.id === "auto") ? "auto" : "default";
  const to = alias ? alias.label : model === "auto" ? "Auto" : "the default model";
  return { model, note: nameOf(pinned, list) + " is no longer offered, so this chat resumed on " + to + "." };
}

/** The newest main-thread answer in the end of a session file, applied as history: a chat saved by an older Byx then resumes on the version it last ran. -> false when there is none. */
export function lastRun(t: Any, tail: string): boolean {
  let last: ModelEvent | null = null;
  for (const ev of claudeModelReader(() => null).push(tail)) if (ev.type === "answer" && ev.at) last = ev;
  return !!last && (applyModel(t, last), true);
}

const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const textOf = (c: Any): string => (typeof c === "string" ? c : Array.isArray(c) ? c.map((b: Any) => (b && b.type === "text" && typeof b.text === "string" ? b.text : "")).join("") : "");

/** The id for the name Claude Code printed after "Set model to", or the name itself as a label when the list does not have it. */
function idOf(name: string, list: Any): { id?: string; label?: string } {
  const oneM = /\s*\((?:with )?1M context\)|\[1m\]$/i.test(name), plain = name.replace(/\s*\([^)]*\)\s*$/, "").replace(ONE_M, "").trim(), tail = oneM ? "[1m]" : "";
  if (/^claude-[\w.\-]+$/.test(plain) || /^(sonnet|opus|haiku|fable|opusplan|default)$/.test(plain)) return { id: plain + tail };
  if (/^default$/i.test(plain)) return { id: "default" };
  const low = plain.toLowerCase(), hit = [...((list && list.models) || []), ...((list && list.defaults) || [])].find((m: Any) => m.label.toLowerCase() === low || m.id.toLowerCase() === low);
  return hit ? { id: hit.id + tail } : { label: plain.slice(0, 60) + (oneM ? LABEL_1M : "") };
}

/** Claude Code's session file -> model events. push(text): more of the file (a cut line waits for the rest). */
export function claudeModelReader(listOf: () => Any) {
  let rest = "", command = false;
  return {
    push(chunk: string): ModelEvent[] {
      const all = rest + chunk, cut = all.lastIndexOf("\n"), out: ModelEvent[] = [];
      if (cut < 0) { rest = all.length > (4 << 20) ? "" : all; return out; }
      rest = all.slice(cut + 1);
      for (const l of all.slice(0, cut).split("\n")) {
        if (l.indexOf('"model"') < 0 && l.indexOf("/model") < 0 && l.indexOf("Set model to") < 0 && !(command && l.indexOf('"user"') >= 0)) continue;
        let e: Any; try { e = JSON.parse(l); } catch { continue; }
        if (!e || e.isSidechain) continue;
        const at = Date.parse(e.timestamp) || 0;
        if (e.type === "assistant") {
          command = false;
          const model = e.message && e.message.model;
          if (typeof model === "string" && /^[\w.:/@\-]{1,100}$/.test(model)) out.push({ type: "answer", model, at });      // "<synthetic>" does not pass
          continue;
        }
        if (!(e.type === "user" || (e.type === "system" && e.subtype === "local_command"))) continue;
        const s = textOf(e.message ? e.message.content : e.content);
        if (/^\s*<command-name>\/model<\/command-name>/.test(s)) { command = true; continue; }
        if (command && s.startsWith("<local-command-stdout>")) {
          command = false;
          const clean = s.slice("<local-command-stdout>".length).replace(ANSI, "");
          const m = /^Set model to\s+(?:`([^`]+)`|(.+?))(?=\s+and saved|\s+for this session|\s*<\/local-command-stdout>|\s*$)/.exec(clean);
          if (m) out.push({ type: "pick", ...idOf((m[1] || m[2] || "").trim(), listOf()), at });
        } else if (!e.isMeta) command = false;
      }
      return out;
    },
  };
}
