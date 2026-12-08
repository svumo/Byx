// The one parser for the leading YAML-ish "front matter" block of a markdown file (skills, prompts, agents, memory notes):
//
//   ---
//   name: ui-check
//   description: >
//     folded onto one line
//   ---
//
// It is not a YAML parser: every value is a string, a key is letters, digits, _ and -, and only the block between the first two --- lines is read.
// Three callers used to have their own copy, and each one's output is kept exactly through the options below (the defaults are v2/skills.js's):
//   v2/skills.js          parseFrontmatter(text)                                   > and | block scalars, quotes stripped only in matching pairs
//   library.js            parseFrontmatter(text, { continuation: "append", quotes: "ends-raw" })
//   v2/claude-memory.js   parseFrontmatter(text, MEMORY)                            indented keys, first one wins, an empty value takes the next line
// Never throws: text that is not a string (null, undefined) has no front matter.

export interface FrontmatterOptions {
  /** What an indented line under a key does.
   *  "block" (default): only a > or | block scalar (with an optional + or -) reads the indented lines under it, joined with spaces; any other indented line is ignored.
   *  "append": every indented line is added to the last key's value with a space (a block scalar marker stays at the front: "> one two").
   *  "none": indented lines are not read for a value (with indentedKeys they can still be keys). */
  continuation?: "block" | "append" | "none";
  /** How quotes come off a value.
   *  "paired" (default): the value is trimmed, then one pair of matching quotes ("..." or '...') around all of it is removed.
   *  "ends": the value is trimmed, then a leading and a trailing quote are removed each on its own (they need not match).
   *  "ends-raw": as "ends", but on the value as written after the colon and before trimming, so a quote followed by trailing spaces stays. */
  quotes?: "paired" | "ends" | "ends-raw";
  /** A key may be indented ("  name: x" is the key name). Default false: only a key at the start of the line counts. */
  indentedKeys?: boolean;
  /** When a key appears twice, the first value is kept. Default false: the last one is. */
  firstWins?: boolean;
  /** A key with nothing after the colon takes the next non-blank line of the block (trimmed) as its value, whatever that line is. Default false. */
  emptyTakesNext?: boolean;
}

/** The options v2/claude-memory.js reads notes with. */
export const MEMORY: Readonly<FrontmatterOptions> = Object.freeze({ continuation: "none", quotes: "ends", indentedKeys: true, firstWins: true, emptyTakesNext: true });

const BLOCK = /^---\r?\n([\s\S]*?)\r?\n---/;
const KEY = /^([\w-]+):\s*(.*)$/;
const INDENTED_KEY = /^\s*([\w-]+):\s*(.*)$/;
const INDENTED = /^\s+\S/;
const SCALAR = /^[>|][+-]?$/;
const ENDS = /^["']|["']$/g;

/** The text between the opening and closing --- lines, or null when the text does not start with a front matter block. */
export function frontmatterBlock(text: unknown): string | null {
  const m = BLOCK.exec(String(text || ""));
  return m ? m[1]! : null;
}

function unquote(raw: string, quotes: NonNullable<FrontmatterOptions["quotes"]>): string {
  if (quotes === "ends-raw") return raw.replace(ENDS, "").trim();
  const v = raw.trim();
  if (quotes === "ends") return v.replace(ENDS, "");
  return v.length > 1 && ((v[0] === '"' && v.endsWith('"')) || (v[0] === "'" && v.endsWith("'"))) ? v.slice(1, -1) : v;
}

/** The front matter as { key: value } (a plain object; {} when there is none). */
export function parseFrontmatter(text: unknown, opts: FrontmatterOptions = {}): Record<string, string> {
  const { continuation = "block", quotes = "paired", indentedKeys = false, firstWins = false, emptyTakesNext = false } = opts;
  const out: Record<string, string> = {};
  const body = frontmatterBlock(text);
  if (body === null) return out;
  const lines = body.split(/\r?\n/), keyRe = indentedKeys ? INDENTED_KEY : KEY;
  let last: string | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!, kv = keyRe.exec(line);
    if (!kv) {
      if (continuation === "append" && last !== null && INDENTED.test(line)) out[last] = (out[last] + " " + line.trim()).trim();
      continue;
    }
    const key = kv[1]!;
    let raw = kv[2]!;
    if (emptyTakesNext && raw.trim() === "") { const next = lines.slice(i + 1).find((l) => l.trim() !== ""); raw = next === undefined ? "" : next.trim(); }
    let v: string;
    if (continuation === "block" && SCALAR.test(raw.trim())) {
      const buf: string[] = [];
      while (i + 1 < lines.length && INDENTED.test(lines[i + 1]!)) buf.push(lines[++i]!.trim());
      v = buf.join(" ");
    } else v = unquote(raw, quotes);
    last = key;
    if (firstWins && Object.hasOwn(out, key)) continue;
    out[key] = v;
  }
  return out;
}
