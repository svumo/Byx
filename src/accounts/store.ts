// The account table as one immutable snapshot (accounts.js is the facade every module calls; this is the state behind it).
//   const store = createStore(rows, { log });
//   store.get()            -> the current Snapshot: frozen rows in table order, an id index and the lists derived from them
//   store.replace(rows)    -> checks the whole list first; a list that fails any check throws and leaves the old snapshot in place (and nobody is told).
//                             A good list becomes the new snapshot in one assignment, then every subscriber is called with (next, prev).
//   store.subscribe(fn)    -> fn(next, prev) after each replace; returns the function that unsubscribes. A subscriber that throws is logged and the others still run.
// A row may leave out label, colour and default (a provider row from a test, say); one it gives must be of the right kind.
// Nothing here picks an account, moves a chat or reads a login: a snapshot is only the list of names, folders and kinds (docs/COMPLIANCE.md).
// A chat keeps the account id it was started with; a replace that drops that id only makes later lookups of it return null.

export type AccountKind = "claude" | "copilot" | "codex" | "api";

/** One row of the table. Claude rows have no terminal; Copilot, Codex and provider rows carry one (cli and dir, or a provider's endpoint, models and key getter). */
export interface AccountRow {
  readonly id: string;
  readonly kind: AccountKind;
  readonly label?: string;
  readonly color?: string;
  readonly default?: boolean;
  readonly dir?: string | null;
  readonly terminal?: Readonly<Record<string, unknown>>;
  readonly [extra: string]: unknown;
}

export interface Snapshot {
  /** 1 for the first table, one more for each replace. */
  readonly version: number;
  /** Every row in table order: Claude logins, Copilot, Codex, further Copilot / Codex logins, then the providers added in Settings. */
  readonly rows: readonly AccountRow[];
  readonly byId: ReadonlyMap<string, AccountRow>;
  /** Every id, in table order (also the accounts a New chat can start on). */
  readonly ids: readonly string[];
  readonly claudeIds: readonly string[];
  /** Claude logins and providers: the accounts a Claude Code terminal can run on. */
  readonly terminalIds: readonly string[];
  readonly defaultId: string;
}

export type Listener = (next: Snapshot, prev: Snapshot) => void;

export interface Store {
  get(): Snapshot;
  replace(rows: readonly unknown[]): Snapshot;
  subscribe(fn: Listener): () => void;
}

const KINDS: readonly string[] = Object.freeze(["claude", "copilot", "codex", "api"]);
/** Account ids (accounts.js, 1-20) and provider ids (v2/custom-providers.js, up to 24): one shape both fit. */
const ID = /^[A-Za-z0-9_-]{1,24}$/;
const COLOR = /^#[0-9a-fA-F]{6}$/;
const MAX_ROWS = 500;

const isObject = (x: unknown): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x);

/** Why a list of rows cannot be the table, or "" when it can. Every row is checked before anything changes. */
export function problemWith(rows: unknown): string {
  if (!Array.isArray(rows)) return "the account table must be a list";
  if (rows.length > MAX_ROWS) return "the account table has more than " + MAX_ROWS + " rows";
  const seen = new Set<string>();
  let defaults = 0, claude = 0;
  for (let i = 0; i < rows.length; i++) {
    const r: unknown = rows[i], at = "row " + i;
    if (!isObject(r)) return at + " is not an object";
    if (typeof r.id !== "string" || !ID.test(r.id)) return at + " has no valid id";
    const name = at + " (" + r.id + ")";
    if (seen.has(r.id)) return name + " repeats an id";
    seen.add(r.id);
    if (typeof r.kind !== "string" || !KINDS.includes(r.kind)) return name + " has an unknown kind";
    if (r.label != null && typeof r.label !== "string") return name + ": label must be text";
    if (r.color != null && (typeof r.color !== "string" || !COLOR.test(r.color))) return name + ": colour must be #rrggbb";
    if (r.default != null && typeof r.default !== "boolean") return name + ": default must be true or false";
    if (r.dir != null && typeof r.dir !== "string") return name + ": dir must be a folder or null";
    if (r.kind === "claude") claude++;
    else {
      if (r.id === "default") return name + ": only a Claude login may be the default account";
      if (!isObject(r.terminal)) return name + " has no terminal";
    }
    if (r.default) { defaults++; if (r.kind !== "claude") return name + ": only a Claude login may be the default account"; }
  }
  if (!claude) return "the account table has no Claude login";
  if (defaults !== 1) return "the account table needs exactly one default account (it has " + defaults + ")";
  return "";
}

function snapshotOf(input: readonly unknown[], version: number): Snapshot {
  const rows = Object.freeze(input.map((r) => (Object.isFrozen(r) ? r : Object.freeze({ ...(r as AccountRow) })) as AccountRow));
  const pick = (f: (r: AccountRow) => boolean) => Object.freeze(rows.filter(f).map((r) => r.id));
  const byId: ReadonlyMap<string, AccountRow> = new Map(rows.map((r) => [r.id, r]));
  return Object.freeze({
    version, rows, byId,
    ids: pick(() => true),
    claudeIds: pick((r) => r.kind === "claude"),
    terminalIds: pick((r) => r.kind === "claude" || r.kind === "api"),
    defaultId: (rows.find((r) => r.default) as AccountRow).id,
  });
}

export function createStore(initial: readonly unknown[], o: { log?: (line: string) => void } = {}): Store {
  const log = o.log || (() => {});
  const first = problemWith(initial);
  if (first) throw new Error("accounts: " + first);
  let current = snapshotOf(initial, 1);
  const listeners = new Set<Listener>();
  return {
    get: () => current,
    replace(rows) {
      const why = problemWith(rows);
      if (why) throw Object.assign(new Error("accounts: " + why), { code: "bad_accounts" });
      const prev = current, next = snapshotOf(rows, prev.version + 1);
      current = next;
      for (const fn of [...listeners]) {
        try { fn(next, prev); } catch (e) { log("accounts: a subscriber failed: " + String((e as Error)?.message || e).slice(0, 200)); }
      }
      return next;
    },
    subscribe(fn) {
      if (typeof fn !== "function") throw new TypeError("accounts: subscribe needs a function");
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
  };
}
