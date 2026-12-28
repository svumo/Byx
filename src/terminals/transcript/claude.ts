// Claude Code transcript lines (the <session id>.jsonl a real terminal writes) -> the item stream (base.ts does the reading; this is what Claude Code's lines mean).
// Built from one real capture (test/fixtures/v2-term/); compaction lines are handled from Claude Code's documented names and are not
// covered by a live capture (their fixture is synthetic).
import { MAX_COMPACT, clean, clip, createNormalizer as makeNormalizer, lineCount, mcpFromName, resultClip, textBlocks, toolInput, toolLabel, ts, withImages } from "./base.ts";
import type { Block, Hooks, J, Normalizer, ReaderOptions, Store } from "./base.ts";

export { mergeMarkers, snapshot, contextStats, contextWindowFor, toolLabel, clampInput, textBlocks } from "./base.ts";

function resultText(c: unknown): string {
  if (typeof c === "string") return c;
  if (!Array.isArray(c)) return "";
  return c.map((b: J) => (b && b.type === "text" ? String(b.text || "") : b && b.type === "image" ? "[image]" : "")).filter(Boolean).join("\n");
}
// The pictures in a tool_result's content: Claude Code writes an image block { type: "image", source: { type: "base64", media_type, data } } for a Read of a picture and for
// an MCP tool's screenshot. A source of any other kind (a synced record's byx-image, sync-redact.js) has no bytes here and stays "[image]" in the text.
function resultPictures(c: unknown): { data: unknown; mediaType: unknown }[] {
  if (!Array.isArray(c)) return [];
  return c.filter((b: J) => b && b.type === "image" && b.source && b.source.type === "base64").map((b: J) => ({ data: b.source.data, mediaType: b.source.media_type }));
}
// permissionDecision on the tool_result line: { decision:"accept", grantScope:"once" } -> "once" | "session" | "denied" | null
export function decisionOf(d: unknown): "once" | "session" | "denied" | null {
  if (!d || typeof d !== "object") return null;
  const x = d as J, v = String(x.decision || "").toLowerCase();
  if (v === "accept" || v === "allow") return x.grantScope && x.grantScope !== "once" ? "session" : "once";
  if (v === "reject" || v === "deny" || v === "denied") return "denied";
  return null;
}
const usageOf = (u: J | null | undefined) => (u && typeof u === "object" ? { input: u.input_tokens || 0, output: u.output_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0 } : null);

// The exact +/- of a finished edit, from the patch Claude Code wrote with its result (the input may be shortened; this is not). null when the file does not say.
function changedLines(name: unknown, r: J | null | undefined): { add: number; del: number } | null {
  if (!r || typeof r !== "object" || !/^(Edit|MultiEdit|Write|NotebookEdit)$/.test(String(name))) return null;
  if (r.type === "create" && typeof r.content === "string") return { add: lineCount(r.content), del: 0 };
  if (!Array.isArray(r.structuredPatch) || !r.structuredPatch.length) return null;
  let add = 0, del = 0;
  for (const hunk of r.structuredPatch as J[]) for (const l of (hunk && Array.isArray(hunk.lines) ? hunk.lines : []) as unknown[]) { const c = String(l)[0]; if (c === "+") add++; else if (c === "-") del++; }
  return { add, del };
}
// The script events a poll_events attachment or a Poll result delivered: <event kind="repl-eval" eval="N">. Text quoted inside an event body has its "<" escaped, so it never matches.
function scriptEvents(text: string): { evalId: string; failed: boolean }[] {
  const out: { evalId: string; failed: boolean }[] = [];
  for (const m of text.matchAll(/<event\b[^<>]*>/g)) {
    const tag = m[0], id = / eval="([^"]*)"/.exec(tag);
    if (!id || !/ kind="repl-eval"/.test(tag) || / status="running"/.test(tag)) continue;
    const end = text.indexOf("</event>", m.index);
    out.push({ evalId: id[1]!, failed: text.slice(m.index, end < 0 ? undefined : end).includes("<error>") });
  }
  return out;
}
/** A line on the way from a script's inner call back to the script: what it proves (script), what it delivered (evals), or where to look next (parent; neither: stop). */
interface Link { parent?: string; script?: string; asyncOf?: string; evals?: string[] }

// Claude Code puts pasted text (a message Byx sends is a paste) between <pasted_content id="a1b2"> and </pasted_content id="a1b2">, each on a line of its own. Those two lines
// go, the text between them stays as it is. Only a pair with one id counts: a tag inside a line, or without its other half, is the person's own text.
const PASTE_OPEN = /^<pasted_content id="([^"<>]+)">$/;
export function unwrapPasted(text: string): string {
  if (!text.includes("<pasted_content id=")) return text;
  const lines = text.split("\n"), out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const m = PASTE_OPEN.exec(lines[i]!), end = m ? lines.indexOf('</pasted_content id="' + m[1] + '">', i + 1) : -1;
    if (end < 0) { out.push(lines[i]!); continue; }
    if (out.every((l) => !l.trim())) out.length = 0;      // the blank lines Claude Code adds in front
    out.push(...lines.slice(i + 1, end)); i = end;
  }
  return out.join("\n");
}

function claudeHooks(s: Store, opts: ReaderOptions = {}): Hooks {
  const seen = new Set<string>();
  let title: string | null = null;
  const touch = s.touch;
  // A message taken from Claude Code's queue while it worked: the uuid it was queued under -> its item. After a Stop that came before the answer, Claude Code queues it again
  // by itself and writes it as an ordinary prompt with that very uuid: the same message, shown where it runs. One the person sends again has a uuid of its own.
  const midTurn = new Map<string, string>();
  // Scripts (REPL): most get an early result while they still run (toolUseResult.asyncDispatched), so "done" does not mean ended. open: still running.
  // evals: the script's eval number -> its call id. links: line uuid -> Link, to tie inner calls to their script only when the file proves it.
  const open = new Set<string>(), scripts = new Set<string>(), polls = new Set<string>(), evals = new Map<string, string>(), links = new Map<string, Link>();

  function endScript(callId: string, endedAt: number, failed: boolean): void {
    if (!open.delete(callId)) return;
    s.setBlock(callId, (b) => ({ ...b, script: { state: "ended", ...(failed ? { failed: true } : {}) }, ...(endedAt ? { endedAt } : {}) }));
  }
  const endAllScripts = (): void => { for (const id of [...open]) endScript(id, 0, false); };
  /** the evals a line delivered; each ends its script */
  function delivered(text: string, at: number): string[] {
    return scriptEvents(text).map((e) => { const call = evals.get(e.evalId); if (call) endScript(call, at, e.failed); return e.evalId; });
  }
  function scriptOf(uuid: unknown): string | undefined {
    for (let u = uuid, n = 0; typeof u === "string" && n < 500; n++) {
      const l = links.get(u); if (!l) return undefined;
      if (l.script) return l.script;
      if (l.asyncOf) return open.size === 1 && open.has(l.asyncOf) ? l.asyncOf : undefined;
      if (l.evals) return l.evals.length === 1 ? evals.get(l.evals[0]!) : undefined;
      u = l.parent;
    }
    return undefined;
  }

  const typed = (text: unknown): Block[] => textBlocks(unwrapPasted(String(text == null ? "" : text)), clean);
  function userLine(j: J): void {
    if (j.isMeta) return;
    if (j.isCompactSummary) { touch({ type: "compact", id: j.uuid || "compact-" + s.order.length, at: ts(j), text: clip(resultText(j.message && j.message.content), MAX_COMPACT) }); return; }
    const c = j.message && j.message.content, at = ts(j), blocks: Block[] = [], inner = !!j.isVirtual;
    let link: Link = inner ? { parent: j.parentUuid } : {};
    const results = Array.isArray(c) ? (c as J[]).filter((b) => b && b.type === "tool_result").length : 0;
    const tur: J | null = results === 1 && j.toolUseResult && typeof j.toolUseResult === "object" ? j.toolUseResult : null;      // the line's own structured result: only unambiguous with one result
    if (typeof c === "string") blocks.push(...typed(c));
    else if (Array.isArray(c)) {
      for (const b of c as J[]) {
        if (!b || typeof b !== "object") continue;
        if (b.type === "text") blocks.push(...typed(b.text));
        else if (b.type === "image") {
          const src = b.source || {}, blk: Block = { type: "image", mediaType: src.media_type || "image/*" };
          if (src.type === "byx-image" && typeof src.sha256 === "string" && /^[0-9a-f]{64}$/.test(src.sha256)) blk.sha256 = src.sha256;      // a picture a Byx Desktop synced (sync-redact.js): stored on the Server by its hash
          blocks.push(blk);
        }
        else if (b.type === "tool_result") {
          const whole = resultText(b.content), text = resultClip(whole, b.tool_use_id, opts.keep);
          const res: J = withImages({ text, isError: !!b.is_error, decision: decisionOf(j.permissionDecision) }, resultPictures(b.content), opts.image);      // its pictures by file name (base.ts resultImages)
          if (text.length < whole.length) res.truncated = true;
          const home = s.tools.get(b.tool_use_id), msg = home && s.byId.get(home);
          const blk = msg && msg.blocks && msg.blocks.find((x) => x.type === "tool_use" && x.id === b.tool_use_id);
          if (msg && msg.blocks && blk) {
            const nb = msg.blocks.slice(), next: Block = { ...blk, status: res.isError ? "error" : "done", result: res }, id = String(b.tool_use_id);
            const later = !!(tur && (tur.asyncDispatched || tur.isAsync || tur.status === "async_launched"));      // only started: the end comes some other way
            if (at && !blk.inner && !later) next.endedAt = at;
            const lines = res.isError ? null : changedLines(blk.name, tur);
            if (lines) next.lines = lines;
            if (scripts.has(id)) {
              if (later) { link = { asyncOf: id }; if (tur!.evalId != null) evals.set(String(tur!.evalId), id); }
              else { link = { script: id }; if (open.delete(id)) next.script = { state: "ended" }; }
            }
            nb[nb.indexOf(blk)] = next; touch({ ...msg, blocks: nb });
            if (polls.has(id)) { const got = delivered(resultText(b.content), at); if (got.length) link = { evals: got }; }
          }
          else blocks.push({ type: "tool_result", toolUseId: String(b.tool_use_id || ""), text: res.text, isError: res.isError });
        }
      }
    }
    if (j.uuid) links.set(j.uuid, link);
    if (!blocks.length) return;
    if (!j.isSidechain && blocks.some((b) => b.type === "text")) endAllScripts();      // a typed prompt or an interrupt: nothing is running any more
    const early = s.byId.get(midTurn.get(j.uuid) || "");
    if (early) { midTurn.delete(j.uuid); touch({ ...early, blocks: [] }); }      // (an item is never taken out of the stream; one without blocks draws nothing)
    touch({ type: "message", id: j.uuid || "user-" + s.order.length, role: "user", at, sidechain: !!j.isSidechain, blocks });
  }

  function assistantLine(j: J): void {
    const m = j.message; if (!m) return;
    const id = m.id || j.uuid || "assistant-" + s.order.length, at = ts(j);
    const prev = s.byId.get(id);
    const item: J = prev ? { ...prev, blocks: [...(prev.blocks || [])] } : { type: "message", id, role: "assistant", at, model: m.model || undefined, sidechain: !!j.isSidechain, blocks: [] };
    let added = false;
    const inner = !!j.isVirtual, of = inner ? scriptOf(j.parentUuid) : undefined;
    let link: Link = inner ? (of ? { script: of } : { parent: j.parentUuid }) : {};
    for (const b of (Array.isArray(m.content) ? m.content : []) as J[]) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "text") { if (String(b.text || "").trim()) { item.blocks.push({ type: "text", text: clean(b.text) }); added = true; } }
      else if (b.type === "thinking") { item.blocks.push({ type: "thinking", text: clean(b.thinking) }); added = true; }
      else if (b.type === "redacted_thinking") { item.blocks.push({ type: "thinking", text: "", redacted: true }); added = true; }
      else if (b.type === "tool_use" || b.type === "server_tool_use") {
        if (item.blocks.some((x: Block) => x.type === "tool_use" && x.id === b.id)) continue;
        const { input, truncated } = toolInput(b.input, b.id, opts.keep);
        const blk: Block = { type: "tool_use", id: String(b.id || ""), name: String(b.name || ""), label: toolLabel(b.name, b.input), input, status: "running", result: null };
        if (truncated) blk.truncated = true;
        if (at && !inner) blk.startedAt = at;
        const mcp = mcpFromName(b.name); if (mcp) blk.mcp = mcp;
        if (inner) { blk.inner = true; if (of) blk.scriptId = of; }
        else if (blk.name === "REPL") { blk.script = { state: "running" }; scripts.add(blk.id!); open.add(blk.id!); link = { script: blk.id! }; }
        else if (blk.name === "Poll") polls.add(blk.id!);
        item.blocks.push(blk); s.tools.set(blk.id!, id); added = true;
      }
    }
    const u = usageOf(m.usage); if (u) item.usage = u;
    if (m.stop_reason) item.stopReason = m.stop_reason;
    if (j.uuid) links.set(j.uuid, link);
    if (added || (u && prev)) touch(item as never);
  }

  return {
    line(raw) {
      const j = raw as J | null;
      if (!j || typeof j !== "object") return;
      if (j.uuid) { if (seen.has(j.uuid)) return; seen.add(j.uuid); }
      switch (j.type) {
        case "user": return userLine(j);
        case "assistant": return assistantLine(j);
        case "ai-title": if (typeof j.aiTitle === "string" && j.aiTitle) title = j.aiTitle.slice(0, 120); return;
        case "system":
          if (j.subtype === "turn_duration") endAllScripts();
          if (j.subtype === "turn_duration") touch({ type: "turn_end", id: j.uuid || "turn-" + s.order.length, at: ts(j), durationMs: j.durationMs || 0 });
          else if (j.subtype === "compact_boundary") touch({ type: "compact", id: j.uuid || "compact-" + s.order.length, at: ts(j), text: clip(String(j.content || ""), MAX_COMPACT) });
          return;
        case "attachment": {      // never shown, but a person's queued message; a poll_events one can deliver a script's end
          const a: J = j.attachment || {};
          // taken from Claude Code's queue while it worked: the person's message, where the line stands. No endAllScripts: the turn is still running.
          if (a.type === "queued_command" && a.commandMode === "prompt" && a.origin && a.origin.kind === "human" && !j.isSidechain) {
            const blocks: Block[] = [];
            for (const b of (Array.isArray(a.prompt) ? a.prompt : [{ type: "text", text: a.prompt }]) as J[]) {
              if (b && b.type === "text") blocks.push(...typed(b.text));
              else if (b && b.type === "image") blocks.push({ type: "image", mediaType: (b.source && b.source.media_type) || "image/*" });
            }
            const id = j.uuid || "queued-" + s.order.length;
            if (blocks.length) touch({ type: "message", id, role: "user", at: ts(j), sidechain: false, midTurn: true, blocks } as never);
            if (blocks.length && typeof a.source_uuid === "string" && a.source_uuid) midTurn.set(a.source_uuid, id);
          }
          const got = a.type === "poll_events" && Array.isArray(a.envelopes) ? delivered(a.envelopes.join("\n"), ts(j)) : [];
          if (j.uuid) links.set(j.uuid, got.length ? { evals: got } : { parent: j.parentUuid });
          return;
        }
        default: return;       // bookkeeping, api-request*, file-history-*, ... never reach the browser
      }
    },
    title: () => title,
  };
}

/** A reader for one Claude Code transcript: push(bytes) -> items that changed, flush, reset, items(), title, errors. opts.image: where a tool's pictures are saved (base.ts resultImages). */
export function createNormalizer(opts: ReaderOptions = {}): Normalizer { return makeNormalizer((s) => claudeHooks(s, opts)); }
