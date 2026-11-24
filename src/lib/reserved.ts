// Names no account or provider may take: words the console and the API use themselves, the ids of the built-in programs, and the names of
// Object's own properties (an id is used as a key). Lower case; callers compare a lower-cased id.
import { ReadOnlySet } from "./readonly-set.ts";

/** What both lists refuse. */
export const RESERVED_BASE: readonly string[] = Object.freeze(["copilot", "new", "me", "all", "everywhere", "constructor", "prototype", "__proto__"]);

/** Account ids (accounts.js): also "codex", the built-in Codex account. "default" is allowed there: it is the one built-in Claude id, and an entry with it relabels that account. */
export const ACCOUNT_RESERVED: ReadonlySet<string> = new ReadOnlySet([...RESERVED_BASE, "codex"]);

/** Provider ids (v2/custom-providers.js): also "default". A new provider is checked against the account table as well (accounts.isTaken), which refuses "codex" too. */
export const PROVIDER_RESERVED: ReadonlySet<string> = new ReadOnlySet([...RESERVED_BASE, "default"]);
