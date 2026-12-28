// The one engine under every transcript reader (claude.ts, codex.ts, copilot.ts): each CLI's session file becomes the same item stream the v2 console renders.
// Pure and incremental: feed it bytes as the file grows; push() returns the items that changed. Shapes are in v2/terminal-bridge.README.md.
// What is the same for every CLI lives here: the item list (in first-seen order, an item replaced whole when it changes), the line splitter (a line without its newline
// waits for the next push; flush() takes a complete last line), the JSON parse with its error count, and the blocks a tool call is drawn with.
// What each CLI says differently is its hooks: line(record) for one parsed line, plus usage() and title() where that CLI has them.
import { StringDecoder } from "node:string_decoder";
import IMG from "../../../server/images.js";

/** A parsed transcript line, or one of its parts: JSON as it came. */
export type J = Record<string, any>;
export interface Block { type: string; id?: string; status?: string; result?: unknown; [k: string]: unknown }
export interface Item { type: string; id: string; at: number; blocks?: Block[]; [k: string]: unknown }

export const MAX_INPUT_STR = 4000, MAX_INPUT_JSON = 20000, MAX_RESULT = 8000, MAX_TEXT = 200000, MAX_COMPACT = 4000;
export const clip = (s: string, n: number): string => (s.length > n ? s.slice(0, n) : s);
export const str = (v: unknown): string => (typeof v === "string" ? v : v == null ? "" : String(v));
export const first = (v: unknown): string => clip(str(v).split("\n")[0]!.trim(), 80);
export const base = (p: unknown): string => String(p || "").split(/[\\/]/).filter(Boolean).pop() || "";
/** base() of str(p): the form the Codex and Copilot readers use (a non-string such as 0 keeps its text) */
export const strBase = (p: unknown): string => str(p).split(/[\\/]/).filter(Boolean).pop() || "";
export const ts = (j: J | null | undefined): number => { const n = Date.parse((j && j.timestamp) || ""); return Number.isFinite(n) ? n : 0; };
export const clean = (text: unknown): string => clip(String(text || ""), MAX_TEXT);
/** clean() of str(t): the Codex and Copilot form */
export const cleanStr = (t: unknown): string => clip(str(t), MAX_TEXT);

// A short, human label for a tool call (never the whole input). Claude Code's tool names; the other CLIs fall back to it for names they share.
export function toolLabel(name: unknown, input: unknown): string {
  const i: J = input && typeof input === "object" ? (input as J) : {};
  const first = (v: unknown): string => clip(String(v == null ? "" : v).split("\n")[0]!.trim(), 80);
  switch (name) {
    case "Write": case "Edit": case "MultiEdit": case "Read": case "NotebookEdit": return base(i.file_path || i.notebook_path);
    case "Bash": case "PowerShell": return first(i.command);
    case "Glob": case "Grep": return first(i.pattern);
    case "WebFetch": { try { return new URL(String(i.url)).hostname; } catch { return first(i.url); } }
    case "WebSearch": return first(i.query);
    case "Task": case "Agent": return first(i.description || i.subagent_type);
    case "TodoWrite": return "todo list";
    default: for (const v of Object.values(i)) if (typeof v === "string" && v) return first(v); return "";
  }
}

// What the activity card reads off a tool_use block, beside its fields above. Each is left out when the session file does not say it (v2/terminal-bridge.README.md).
/** "mcp__<server>__<tool>" -> { server, tool }: split at the first double underscore after the prefix, so single underscores in the server's name survive. */
export function mcpFromName(name: unknown): { server: string; tool: string } | null {
  const n = str(name); if (!n.startsWith("mcp__")) return null;
  const i = n.indexOf("__", 5); return i > 5 && i + 2 < n.length ? { server: n.slice(5, i), tool: n.slice(i + 2) } : null;
}
/** How many lines a whole new file has. */
export const lineCount = (text: string): number => (text ? text.split("\n").length - (text.endsWith("\n") ? 1 : 0) : 0);

const PATH_KEYS = ["file_path", "path", "notebook_path"];
// Keeps a tool input small enough to send to a browser. -> { input, truncated }
export function clampInput(input: unknown): { input: unknown; truncated: boolean } {
  if (!input || typeof input !== "object") return { input: input == null ? {} : input, truncated: false };
  let json = ""; try { json = JSON.stringify(input); } catch { return { input: {}, truncated: true }; }
  if (json.length > MAX_INPUT_JSON) {      // too large: the start of it as text, and the file it is about (the page counts and names files by these)
    const kept: J = {}; if (!Array.isArray(input)) for (const k of PATH_KEYS) { const v = (input as J)[k]; if (typeof v === "string" && v && v.length <= 1000) kept[k] = v; }
    const about = (input as J).description; if (typeof about === "string" && about) kept.description = clip(about, 1000);      // and what Claude said a large script does: the job's title (web/src/lib/jobs.js)
    return { input: { ...kept, preview: clip(json, 2000) }, truncated: true };
  }
  let truncated = false; const out: J = Array.isArray(input) ? [...input] : { ...(input as J) };
  for (const k of Object.keys(out)) if (typeof out[k] === "string" && out[k].length > MAX_INPUT_STR) { out[k] = clip(out[k], MAX_INPUT_STR); truncated = true; }
  return { input: out, truncated };
}

// Text Claude Code injects around a prompt that the person never typed.
const INJECTED = /^\s*<(system-reminder|local-command-caveat|command-message|bash-input|task-notification)[\s>]/;

// The bridge saves chat images as <dataDir>/term-images/<id>-<ms>-<hex>.<ext> and names them in the prompt as "[image: <path>]" lines (terminal-bridge withImages).
// Only a file in a folder called term-images with exactly that name shape is ours; the page gets the bare file name, never the path.
const IMG_LINE = /^\[image: (.+)\]$/, IMG_NAME = /^[A-Za-z0-9]+-\d+-[0-9a-f]{6}\.(?:png|jpg|webp|gif)$/;
function imageRefs(text: unknown): { imgs: Block[]; rest: string } | null {
  const parts = String(text).split("\n"), imgs: Block[] = []; let i = 0;
  for (; i < parts.length; i++) {
    const m = IMG_LINE.exec(parts[i]!); if (!m) break;
    const segs = m[1]!.split(/[\\/]/); if (segs.length < 2 || segs[segs.length - 2] !== "term-images" || !IMG_NAME.test(segs[segs.length - 1]!)) break;
    imgs.push({ type: "image", name: segs[segs.length - 1] });
  }
  return imgs.length ? { imgs, rest: parts.slice(i).join("\n") } : null;
}
// Files attached to a message (bridge/files.ts) come next as "[file: <path>]" lines: only a file in <...>/term-files/<chat>/ with the stored name shape is ours,
// and the page gets the name the person gave it (the stored name without its time and random part), never the path.
const FILE_LINE = /^\[file: (.+)\]$/, FILE_NAME = /^\d{10,15}-[0-9a-f]{6}-([A-Za-z0-9][A-Za-z0-9._-]{0,99})$/, FILE_CHAT = /^(t\d{1,8}|new)$/;
function fileRefs(text: string): { files: Block[]; rest: string } | null {
  const parts = text.split("\n"), files: Block[] = []; let i = 0;
  for (; i < parts.length; i++) {
    const m = FILE_LINE.exec(parts[i]!); if (!m) break;
    const segs = m[1]!.split(/[\\/]/), n = segs.length, nm = n >= 3 ? FILE_NAME.exec(segs[n - 1]!) : null;
    if (!nm || segs[n - 3] !== "term-files" || !FILE_CHAT.test(segs[n - 2]!)) break;
    files.push({ type: "file", name: nm[1] });
  }
  return files.length ? { files, rest: parts.slice(i).join("\n") } : null;
}
/** A prompt's text as blocks: the chat's own image lines first (as images), then its file lines (as files), then the rest as text; text Claude Code injected is dropped. */
export function textBlocks(text: unknown, cleanFn: (s: string) => string): Block[] {
  const r = imageRefs(text), after = r ? r.rest : String(text == null ? "" : text), f = fileRefs(after);
  if (!r && !f) return String(text || "").trim() && !INJECTED.test(text as string) ? [{ type: "text", text: cleanFn(text as string) }] : [];
  const rest = f ? f.rest : after;
  return [...(r ? r.imgs : []), ...(f ? f.files : []), ...(rest.trim() ? [{ type: "text", text: cleanFn(rest) }] : [])];
}

// Pictures a tool returned (Claude Code's Read of a .png, an MCP screenshot, Codex's and Copilot's image results). The transcript holds their bytes as base64; the page
// never gets those bytes, and never a data: URL. The reader checks each picture with the one image rule's limits (images.js: png, jpeg, gif or webp by their magic bytes,
// at most MAX_BASE64 characters of base64) and hands it to the reader's `image` option, which saves it next to the chat's pasted pictures and returns the file name it
// was saved under (the bridge: bridge/images.ts saveToolImage, served by GET /api/v2/term-images/<name> exactly like a pasted picture). No `image` option (a synced
// record, a test): nothing is saved and the result keeps only its "[image]" text. At most MAX_RESULT_IMAGES pictures a result; the rest are counted in imagesLeft.
/** saves one checked picture, returns the file name the page asks for, or null when it could not be saved */
export type ImageSaver = (buf: Buffer, mediaType: string) => string | null;
/** What a reader can be given: image, where a tool's pictures go (no image: they are not shown). */
export interface ReaderOptions { image?: ImageSaver | null; keep?: string }
/** A call's input and result text as a reader keeps them: shortened, except for the one call named by keep (Show all, bridge/call-text.ts). */
export const toolInput = (input: unknown, id: unknown, keep?: string): { input: unknown; truncated: boolean } => (keep && id === keep ? { input: input == null ? {} : input, truncated: false } : clampInput(input));
export const resultClip = (text: string, id: unknown, keep?: string): string => (keep && id === keep ? text : clip(text, MAX_RESULT));
export const MAX_RESULT_IMAGES = 4;
/** One picture of a tool result as the page gets it: the saved file's name and its type, never the bytes. */
export interface ResultImage { name: string; mediaType: string }
/**
 * pics: the pictures of one tool result as the transcript gives them ({ data: base64, mediaType: what the CLI said }). -> { images, left }: the ones saved (in order, at
 * most MAX_RESULT_IMAGES) and how many were not (over the cap, not a real png/jpeg/gif/webp, too big, or no saver). The type used is the one the bytes say, never the claim.
 */
export function resultImages(pics: { data: unknown; mediaType?: unknown }[], save?: ImageSaver | null): { images: ResultImage[]; left: number } {
  const images: ResultImage[] = []; let left = 0;
  for (const p of pics) {
    if (!save || images.length >= MAX_RESULT_IMAGES) { left++; continue; }
    const d = typeof p.data === "string" ? p.data.replace(/\s+/g, "") : "";
    if (!d || d.length > IMG.MAX_BASE64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(d)) { left++; continue; }
    const buf = Buffer.from(d, "base64"), type = IMG.sniff(buf) as string | null;
    let name: string | null = null; if (type) { try { name = save(buf, type); } catch { name = null; } }
    if (name) images.push({ name, mediaType: type! }); else left++;
  }
  return { images, left };
}
/** A tool result with its pictures, when it has any: { images } (and imagesLeft) are added to res; nothing changes when there are none. */
export function withImages(res: J, pics: { data: unknown; mediaType?: unknown }[], save?: ImageSaver | null): J {
  if (!pics.length) return res;
  const r = resultImages(pics, save);
  if (r.images.length) res.images = r.images;
  if (r.left) res.imagesLeft = r.left;
  return res;
}
/** "data:image/png;base64,...." -> { data, mediaType }, or null for anything else (Codex's input_image items carry their picture this way). */
export function dataUrlPicture(u: unknown): { data: string; mediaType: string } | null {
  const m = typeof u === "string" ? /^data:(image\/[a-z+.-]+);base64,([A-Za-z0-9+/=\s]+)$/i.exec(u) : null;
  return m ? { data: m[2]!, mediaType: m[1]!.toLowerCase() } : null;
}

/** The items read so far, and what changed during the current push(). */
export interface Store {
  readonly order: string[];
  readonly byId: Map<string, Item>;
  /** tool call id -> the id of the item that holds its tool_use block */
  readonly tools: Map<string, string>;
  /** add or replace an item (a changed item is always a new object) */
  touch(item: Item): void;
  /** replace the tool_use block of a call with fn(block); false when the call is not known */
  setBlock(callId: string, fn: (b: Block) => Block): boolean;
  /** tools that were started and never completed (an interrupt, a crash) would show as running for ever: close them as errors with this text */
  closeRunning(text: string): void;
}

/** One CLI's reading of its own lines. make() is called again on reset(), so all of a reader's state lives inside it. */
export interface Hooks {
  /** one line, parsed (it may be any JSON value) */
  line(j: unknown): void;
  /** the chat's title, where the CLI writes one */
  title?(): string | null;
  /** context size and window (and cost where the CLI says it), where the CLI reports them in its own lines */
  usage?(): unknown;
}

export interface Normalizer {
  push(chunk: Buffer | string): Item[];
  flush(): Item[];
  reset(): void;
  items(): Item[];
  readonly title: string | null;
  readonly errors: number;
  usage?: () => unknown;
}

export function createNormalizer(make: (s: Store) => Hooks): Normalizer {
  let order: string[] = [], byId = new Map<string, Item>(), tools = new Map<string, string>(), partial = "", decoder = new StringDecoder("utf8"), errors = 0;
  const changed = new Map<string, Item>();           // id -> item, in the order first changed during one push()
  const s: Store = {
    get order() { return order; }, get byId() { return byId; }, get tools() { return tools; },
    touch(item) { if (!byId.has(item.id)) order.push(item.id); byId.set(item.id, item); changed.set(item.id, item); },
    setBlock(callId, fn) {
      const home = tools.get(callId), msg = home && byId.get(home); if (!msg || !msg.blocks) return false;
      const i = msg.blocks.findIndex((b) => b.type === "tool_use" && b.id === callId); if (i < 0) return false;
      const blocks = msg.blocks.slice(); blocks[i] = fn(blocks[i]!); s.touch({ ...msg, blocks }); return true;
    },
    closeRunning(text) {
      for (const msg of [...byId.values()]) {
        if (msg.type !== "message" || !msg.blocks || !msg.blocks.some((b) => b.type === "tool_use" && b.status === "running")) continue;
        s.touch({ ...msg, blocks: msg.blocks.map((b) => (b.type === "tool_use" && b.status === "running" ? { ...b, status: "error", result: { text, isError: true, decision: null } } : b)) });
      }
    },
  };
  let h = make(s);
  function line(raw: string): void {
    if (!raw) return;
    let j: unknown; try { j = JSON.parse(raw); } catch { errors++; return; }
    h.line(j);
  }
  // Feed bytes (Buffer) or text. A line that is not finished yet (no trailing newline) waits for the next call.
  function push(chunk: Buffer | string): Item[] {
    changed.clear();
    const text = typeof chunk === "string" ? chunk : decoder.write(chunk);
    const lines = (partial + text).split("\n"); partial = lines.pop()!;
    for (const l of lines) line(l);
    return [...changed.values()];
  }
  // The file ended without a newline: use the last line if it is complete JSON.
  function flush(): Item[] { changed.clear(); const p = partial; partial = ""; if (p) { try { JSON.parse(p); line(p); } catch { partial = p; } } return [...changed.values()]; }
  function reset(): void { order = []; byId = new Map(); tools = new Map(); partial = ""; decoder = new StringDecoder("utf8"); errors = 0; changed.clear(); h = make(s); }
  const out: Normalizer = { push, flush, reset, items: () => order.map((id) => byId.get(id)!), get title() { return h.title ? h.title() : null; }, get errors() { return errors; } };
  if (h.usage) out.usage = () => (h.usage ? h.usage() : null);
  return out;
}

// Insert out-of-band items (account swaps) at the right place by time. Stable: equal times keep their order, markers after messages.
export function mergeMarkers<T extends { at: number }>(items: T[], markers: T[] | null | undefined): T[] {
  if (!markers || !markers.length) return items;
  const out = [...items];
  for (const mk of [...markers].sort((a, b) => a.at - b.at)) {
    let i = out.length; while (i > 0 && out[i - 1]!.at > mk.at) i--;
    out.splice(i, 0, mk);
  }
  return out;
}

// Newest `limit` items. truncatedBefore says how many older ones were left out.
export function snapshot<T>(items: T[], limit = 300): { items: T[]; truncatedBefore: number } {
  const n = Math.max(1, Math.min(20000, (limit | 0) || 300));      // the page pages back 500 at a time, so a long chat can be read all the way to its first message
  return items.length > n ? { items: items.slice(items.length - n), truncatedBefore: items.length - n } : { items, truncatedBefore: 0 };
}

// Context size of the newest main-thread assistant message (what the next request will carry). The window is a guess from the model name.
export const contextWindowFor = (model: unknown): number => (/\[1m\]|-1m\b/i.test(String(model || "")) ? 1000000 : 200000);
export function contextStats(items: J[]): { tokens: number; window: number; pct: number; model: string | null } {
  for (let i = items.length - 1; i >= 0; i--) {
    const it = items[i]!;
    if (it.type === "message" && it.role === "assistant" && !it.sidechain && it.usage) {
      const tokens = it.usage.input + it.usage.cacheWrite + it.usage.cacheRead, window = contextWindowFor(it.model);
      return { tokens, window, pct: Math.min(100, Math.round((tokens / window) * 100)), model: it.model || null };
    }
  }
  return { tokens: 0, window: 200000, pct: 0, model: null };
}
