// The setup map's pure shaping (no DOM, node-tested: test/v2-setup-map-web.test.js). The map is the front of the Library: what the scan found across the accounts,
// one row per item, with where it was found and its state (a source that is not in an account, a plugin, a project or the store is the app's own copy). The answers it shapes: GET /api/v2/setup (the inventory), /api/v2/setup/adopt, /api/v2/setup/mcp and
// /api/v2/setup/memory (each with a history). Nothing here holds a value of a secret: the scan only ever answers the NAMES of variables.

// No sentence here names the app: a visible name goes through the brand helper, which needs the DOM (test/v2-byx-rule.test.js), so those words live in ui/setupMap.js.

/** The groups of the map, in the order they are shown. */
export const GROUPS = [
  { key: "skills", label: "Skills", kinds: ["skill"], none: "No skills were found." },
  { key: "mcp", label: "MCP servers", kinds: ["mcp"], none: "No MCP servers were found." },
  { key: "instructions", label: "Instructions, commands and agents", kinds: ["instructions", "command", "agent"], none: "No instructions, commands or agents were found." },
  { key: "memory", label: "Memory", kinds: ["memory"], none: "No memory folders were found." },
  { key: "folders", label: "Project folders", kinds: ["folder"], none: "No project folders were found." },
];
export const KIND_WORD = { skill: "Skill", mcp: "MCP server", instructions: "Instructions", command: "Command", agent: "Agent", memory: "Memory", folder: "Project folder" };
const STORE_KINDS = new Set(["skill", "instructions", "command", "agent"]);
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === "string" ? v : "");
const plural = (n, one, many) => n + " " + (n === 1 ? one : many || one + "s");
const listWords = (a) => (a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]);

/** One account's name and colour as the scan answered them; a folder that is not an account yet goes by its folder's label. */
export function accountOf(inventory, source) {
  const rows = arr(inventory && inventory.accounts), s = source || {};
  const a = s.account ? rows.find((r) => r.id === s.account) : s.found ? rows.find((r) => !r.inTable && r.found === s.found) : null;
  return { id: str(s.account), label: (a && str(a.label)) || str(s.account) || str(s.found) || "", color: (a && str(a.color)) || "", inTable: !!(a ? a.inTable : s.account) };
}
/** The ids of the accounts a source stands for: its own, or every account whose whole folder is the same link. */
const accountIds = (s) => (arr(s.accounts).length ? arr(s.accounts) : s.account ? [s.account] : s.found ? ["found:" + s.found] : []);
const inAccount = (s) => s.where === "account" || s.where === "plugin";

/** The accounts an item was found in, once each, for the row's account chips. */
export function rowAccounts(item, inventory) {
  const out = [], seen = new Set();
  for (const s of arr(item && item.sources)) {
    if (!inAccount(s)) continue;
    for (const id of accountIds(s)) {
      if (seen.has(id)) continue; seen.add(id);
      out.push(accountOf(inventory, id.startsWith("found:") ? { found: id.slice(6) } : { account: id }));
    }
  }
  return out;
}
/** The projects an item was found in (a repo's own skills folder or .mcp.json). */
export const rowProjects = (item) => [...new Set(arr(item && item.sources).filter((s) => s.where === "project" && s.project).map((s) => String(s.project)))];

/** The row's title and one line under it. */
export function rowText(item) {
  const it = item || {};
  if (it.kind === "memory") {
    const s = arr(it.sources).find((x) => x.where === "account" && x.hubTitle) || {};
    return { title: (str(it.title) && it.title !== it.name ? it.title : "") || str(s.hubTitle) || str(it.title) || str(it.name), sub: memoryLine(it) };
  }
  if (it.kind === "folder") return { title: str(it.title) || str(it.name), sub: str(it.path), mono: true };
  if (it.kind === "mcp") { const s = arr(it.sources).find((x) => x.hint) || {}; return { title: str(it.name), sub: str(it.description) || str(s.hint), mono: !it.description && !!s.hint }; }
  const name = it.kind === "instructions" ? "Instructions" : str(it.title) || str(it.name);
  return { title: name, sub: str(it.description) || (it.kind === "instructions" ? "The file every chat of an account reads first" : (it.kind === "command" || it.kind === "agent") && it.name !== name ? str(it.name) : "") };
}

/** "8 notes: 5 new, 2 the same, 1 differs" for a memory folder; why it cannot be merged otherwise. */
export function memoryLine(item) {
  const src = arr(item && item.sources).filter((s) => s.where === "account");
  if (src.some((s) => s.why === "database")) return "Codex keeps its memory in a database.";
  const own = src.filter((s) => s.state === "own" && typeof s.notes === "number");
  if (!own.length) return src.some((s) => s.state === "linked") ? "Already a link into the memory store." : src.some((s) => s.state === "linked-other") ? "A link to another folder." : "";
  const sum = (k) => own.reduce((a, s) => a + (Number(s[k]) || 0), 0), n = sum("notes"), fresh = sum("new"), same = sum("same"), differ = sum("differ");
  const lines = sum("index");      // lines of the folder's index (MEMORY.md) its memory folder in the store does not have yet; the index is not counted as a note
  const parts = [fresh ? fresh + " new" : "", same ? same + " the same" : "", differ ? differ + (differ === 1 ? " differs" : " differ") : "", lines ? plural(lines, "index line") + " to add" : ""].filter(Boolean);
  return (n ? plural(n, "note") : "No notes") + (parts.length ? ": " + parts.join(", ") : "");
}

/**
 * The state chips of a row: [{ text, pill?: "run" | "info", warn?: true }]. A pill is a status (adopted, in the store); the rest are neutral tags, amber when the
 * person has something to decide. ctx.mcpServers: the rows of GET /api/v2/setup/mcp (what an adopted server still needs).
 */
export function rowTags(item, inventory, ctx = {}) {
  const it = item || {}, f = it.flags || {}, src = arr(it.sources), out = [];
  const acct = src.filter((s) => s.where === "account"), copies = acct.filter((s) => s.state === "own").flatMap(accountIds).length;
  const linked = acct.some((s) => s.state === "linked");
  if (it.kind === "folder") { if (it.known) out.push({ text: "Added as a project" }); return out; }
  const adopted = linked || (it.kind === "mcp" && !!f.inStore);
  if (adopted) out.push({ text: "Adopted", pill: "run" });
  else if (f.inStore) out.push({ text: it.kind === "memory" ? "In the memory store" : "In the store", pill: "info" });
  if (it.copies > 1) out.push({ text: it.copies + " copies in the store" });      // kept side by side (foldCopies): one row, and the detail's picker says which copy each account reads
  if (f.differs) out.push({ text: "Differs", warn: true });
  else if (f.duplicate && copies >= 2) out.push({ text: "Same in " + copies + " accounts" });
  else if (f.duplicate && copies === 1 && f.inStore && !adopted) out.push({ text: "Same as the store" });
  if (f.fromPlugin) out.push({ text: "From plugin" });
  if (f.shadowsLocal) out.push({ text: "Duplicates a local skill", warn: true });
  if (f.typedOnly) out.push({ text: "Typed only" });
  if (arr(f.alsoIn).length) { const names = f.alsoIn.map((id) => accountOf(inventory, { account: id }).label); out.push({ text: "Also set in " + (names.length > 2 ? names.length + " accounts" : names.join(" and ")) }); }
  if (acct.some((s) => s.state === "linked-other")) out.push({ text: "Linked elsewhere" });
  if (acct.some((s) => s.state === "broken")) out.push({ text: "Broken link", warn: true });
  if (it.kind === "mcp" && f.inStore) { const row = arr(ctx.mcpServers).find((r) => r && r.name === it.name), miss = arr(row && row.missingEnv); if (miss.length) out.push({ text: "Needs " + (miss.length > 2 ? miss.length + " variables" : miss.join(" and ")), warn: true }); }
  if (!f.adoptable && !f.fromPlugin && !adopted && !f.inStore && acct.length && !acct.some((s) => s.state !== "own")) out.push({ text: "Not adoptable" });
  return out;
}

/** A source's state in words (the detail's "Where it was found"). */
export function stateWords(source, kind = "") {
  const s = source || {};
  if (s.where === "plugin") return "From the plugin " + (str(s.plugin) || "of this account");
  if (s.where === "project") return "In the project " + (str(s.project) || "folder");
  if (s.where === "store") return "In the store";
  if (s.where !== "account") return kind === "mcp" ? "The adopted copy, in the one MCP file" : kind === "memory" ? "In the memory store" : kind === "folder" ? "Added as a project" : "Adopted";
  if (s.state === "linked") return kind === "memory" ? "A link into the memory store" : "A link into the store";
  if (s.state === "linked-other") return "A link to another folder";
  if (s.state === "broken") return "A broken link";
  if (kind === "mcp") return s.scope === "project" ? "Set for the project " + (str(s.project) || "folder") : "Set for every project";
  if (kind === "folder") return "Used with this account";
  return s.parent ? "Its own copy, in a folder that is a link" : "Its own copy";
}
const WHY = {
  name: "Its name has characters that cannot go into the store.",
  "too-big": "It is too big to adopt: over 5,000 files or 200 MB.",
  "too-big-file": "It is too big to adopt: over 64 KB.",
  "parent-link": "This account's whole folder is a link to another folder. Use that folder as the store, or unlink it.",
  "not-account": "This folder is not an account yet. Add it under Settings, Accounts first.",
  "secret-in-args": "Its command line has a value that could be a password or a key. Add this one by hand, with that value as a ${NAME} reference.",
  "secret-in-helper": "Its headers helper command has a value that could be a password or a key. Add this one by hand.",
  "secret-in-url": "A secret sits in its address. Add this one by hand, with the secret as a ${NAME} reference.",
  unreadable: "Its settings could not be read.",
  database: "Codex keeps its memory in a database.",
  plugin: "It belongs to a plugin, so it stays where the plugin put it.",
  project: "It belongs to the project, so it stays in the project.",
};
const LINKED_OTHER = "This is a link to another folder, so it stays where it is.";
/** Why a source cannot be adopted, as one sentence ("" when it can, or when the state already says it: adopted, or a broken link). */
export const whyWords = (source) => { const s = source; if (!s || s.adoptable) return ""; return s.why === "linked" && s.state === "linked-other" ? LINKED_OTHER : WHY[s.why] || ""; };
/** "3 files, 5 KB" / "8 notes, 12 KB" / "" when the scan gave no size. over: the count stopped at adopt's own limit, so both numbers are said as "or more" ("5,000+ files, 200.0+ MB"); a size that had hardly begun is left out. */
export function sizeWords(source) {
  const s = source || {}, more = s.over === true ? "+" : "";
  const kb = typeof s.bytes === "number" && s.bytes > 0 && !(more && s.bytes < 1048576) ? (s.bytes < 1024 ? s.bytes + more + " bytes" : s.bytes < 1048576 ? Math.round(s.bytes / 1024) + more + " KB" : (s.bytes / 1048576).toFixed(1) + more + " MB") : "";
  const files = typeof s.files !== "number" ? "" : more ? (s.files >= 5000 ? "5,000" : String(s.files)) + "+ files" : plural(s.files, "file");
  return [typeof s.notes === "number" ? plural(s.notes, "note") : files, kb].filter(Boolean).join(", ");
}

/**
 * The request that adopts one source: which route's module it goes to and its entry. null when the source cannot be adopted, or has nothing left to adopt:
 * an MCP adopt leaves the account's own entry in place, and a memory merge leaves the folder, so the scan goes on calling them adoptable. A server whose
 * adopted copy says the same, and a memory folder whose every note is already in its memory folder, are done.
 * ctx.memoryStore === false: there is no memory store yet, so no memory folder can be merged (the map says so once, with the way to the Memory page).
 */
export function entryOf(item, source, ctx = {}) {
  const it = item || {}, s = source || {};
  if (!s.adoptable || s.where !== "account" || !s.account) return null;
  if (it.kind === "memory" && ctx && ctx.memoryStore === false) return null;
  if (STORE_KINDS.has(it.kind)) return { to: "adopt", entry: { item: it.id, account: s.account } };
  if (it.kind === "mcp" && s.hash && arr(it.sources).some((x) => x.where !== "account" && x.where !== "plugin" && x.where !== "project" && x.where !== "store" && x.hash === s.hash)) return null;
  if (it.kind === "memory" && s.hub && typeof s.notes === "number" && !s.new && !s.differ && !s.index) return null;
  if (it.kind === "mcp") return { to: "mcp", entry: { account: s.account, name: it.name, scope: s.scope === "project" ? "project" : "user", ...(s.scope === "project" ? { project: str(s.project) } : {}) } };
  if (it.kind === "memory" && s.slug) return { to: "memory", entry: { account: s.account, slug: s.slug } };
  return null;
}

/**
 * What the row offers: { adopt: [{ label, account, to, entry, source }], verb, together, keepBoth, undo, edit }.
 * adopt: one entry per source that can be adopted. together: every entry is the same thing, so one press takes them all. keepBoth: they differ, so
 * "Keep both" stores each beside the other. undo: the newest change to this item that can still be undone (from mergeHistory). edit: the store holds it.
 */
export function rowActions(item, history, inventory, ctx = {}) {
  const it = item || {}, f = it.flags || {};
  const adopt = [];
  for (const s of arr(it.sources)) { const e = entryOf(it, s, ctx); if (e) adopt.push({ ...e, account: s.account, label: accountOf(inventory, s).label, source: s }); }
  const verb = it.kind === "memory" ? "Merge" : "Adopt";
  const undo = arr(history).find((o) => o && o.undoable && arr(o.items).includes(it.id)) || null;
  return { adopt, verb, together: adopt.length > 1 && !!f.match, keepBoth: adopt.length > 1 && !f.match && it.kind !== "memory", undo, edit: STORE_KINDS.has(it.kind) && !!f.inStore };
}

/**
 * "Adopt all that match": exactly the adoptable sources of the items with match: true, sorted by the module each goes to.
 * -> { adopt: [{ item, account }], mcp: [{ account, name, scope, project? }], memory: [{ account, slug }], total, byKind: [{ key, label, n }] }
 */
export function matchEntries(inventory, ctx = {}) {
  const out = { adopt: [], mcp: [], memory: [], total: 0, byKind: [] }, per = new Map();
  for (const it of arr(inventory && inventory.items)) {
    if (!it || !it.flags || !it.flags.match) continue;
    for (const s of arr(it.sources)) {
      const e = entryOf(it, s, ctx); if (!e) continue;
      out[e.to].push(e.entry); out.total++;
      const g = GROUPS.find((x) => x.kinds.includes(it.kind)); per.set(g.key, (per.get(g.key) || 0) + 1);
    }
  }
  out.byKind = GROUPS.filter((g) => per.has(g.key)).map((g) => ({ key: g.key, label: g.label, n: per.get(g.key) }));
  return out;
}

/**
 * The inventory with each side-by-side copy folded into its item. After "Keep both" the store holds the item twice (ui-check and ui-check-work), and the scan
 * lists the second folder as a skill of its own, with the same title: two rows nobody can tell apart, and one skill too many in the count. The adopt view knows
 * which store names are copies of which item (its variants), so such a row is left out, the count goes down by one, and the item says how many copies there are.
 */
export function foldCopies(inventory, adoptView) {
  const inv = inventory;
  if (!inv || !Array.isArray(inv.items)) return inv || null;
  const side = new Map(), copies = new Map();      // a copy's id -> the item it is a copy of; an item's id -> how many copies the store holds
  for (const s of arr(adoptView && adoptView.items)) {
    if (!s || typeof s.id !== "string" || typeof s.kind !== "string") continue;
    const vs = [...new Set(arr(s.variants).filter((v) => typeof v === "string" && v && s.kind + ":" + v !== s.id))];
    for (const v of vs) side.set(s.kind + ":" + v, s.id);
    if (vs.length) copies.set(s.id, vs.length + 1);
  }
  if (!side.size) return inv;
  const have = new Set(inv.items.filter((x) => x && typeof x.id === "string").map((x) => x.id)), counts = { ...(inv.counts || {}) }, items = [];
  for (const it of inv.items) {
    if (it && side.has(it.id) && have.has(side.get(it.id)) && !arr(it.sources).some((s) => s && s.where !== "store")) { if (typeof counts[it.kind] === "number" && counts[it.kind] > 0) counts[it.kind]--; continue; }
    items.push(it && copies.has(it.id) ? { ...it, copies: copies.get(it.id) } : it);
  }
  return { ...inv, items, counts };
}

const hay = (it, inventory) => [it.name, it.title, it.description, it.path, KIND_WORD[it.kind], ...rowAccounts(it, inventory).map((a) => a.label), ...rowProjects(it)].filter(Boolean).join("\n").toLowerCase();
/**
 * The map's groups: [{ key, label, none, n, items }] in the fixed order. With a search (every word must be in the name, the description, an account or a project)
 * only the groups with a hit are answered. Inside a group: what needs a choice first (differs), then what can be adopted, then the rest, each by name.
 */
export function groupsOf(inventory, q = "") {
  const items = arr(inventory && inventory.items).filter((x) => x && typeof x.id === "string"), words = String(q || "").toLowerCase().split(/\s+/).filter(Boolean);
  const rank = (it) => { const f = it.flags || {}; return f.differs ? 0 : f.adoptable ? 1 : f.inStore ? 2 : 3; };
  const out = [];
  for (const g of GROUPS) {
    let rows = items.filter((it) => g.kinds.includes(it.kind));
    if (words.length) { rows = rows.filter((it) => { const t = hay(it, inventory); return words.every((w) => t.includes(w)); }); if (!rows.length) continue; }
    rows.sort((a, b) => rank(a) - rank(b) || g.kinds.indexOf(a.kind) - g.kinds.indexOf(b.kind) || rowText(a).title.localeCompare(rowText(b).title) || a.id.localeCompare(b.id));
    out.push({ key: g.key, label: g.label, none: g.none, n: rows.length, items: rows });
  }
  return out;
}

/** "2 minutes ago" for the summary and the recent changes. */
export function agoWords(at, now) {
  const s = Math.max(0, Math.round((Number(now) - Number(at)) / 1000));
  if (!at || !Number.isFinite(s)) return "";
  if (s < 60) return "just now";
  if (s < 3600) return plural(Math.floor(s / 60), "minute") + " ago";
  if (s < 86400) return plural(Math.floor(s / 3600), "hour") + " ago";
  return plural(Math.floor(s / 86400), "day") + " ago";
}
/** "12 skills, 5 MCP servers, 7 instructions, commands and agents, 3 memory folders and 9 project folders." A kind with nothing is left out. */
export function countsLine(counts) {
  const c = counts || {}, n = (k) => (typeof c[k] === "number" && c[k] > 0 ? c[k] : 0), files = n("instructions") + n("command") + n("agent");
  const parts = [n("skill") ? plural(n("skill"), "skill") : "", n("mcp") ? plural(n("mcp"), "MCP server") : "", files ? files + (files === 1 ? " instruction, command or agent" : " instructions, commands and agents") : "",
    n("memory") ? plural(n("memory"), "memory folder") : "", n("folder") ? plural(n("folder"), "project folder") : ""].filter(Boolean);
  return parts.length ? listWords(parts) + "." : "Nothing was found in the accounts.";
}
/** The summary row's sentence: what was found and when. */
export function summaryLine(counts, scannedAt, now) {
  const ago = agoWords(scannedAt, now);
  return countsLine(counts) + (ago ? " Scanned " + ago + "." : "");
}

/**
 * The three histories as one list, newest first: [{ key, src, op, at, what, items, status, undoable, why }]. src says which module undoes it
 * ("adopt", "mcp" or "memory"). An undone change stays in the list, marked, without Undo.
 */
export function mergeHistory(adopt, mcp, memory, max = 30) {
  const out = [];
  const add = (src, o) => { if (o && (o.op || o.id)) out.push({ key: src + ":" + (o.op || o.id), src, op: String(o.op || o.id), at: Number(o.at) || 0, what: str(o.what), items: arr(o.items).map(String), status: str(o.status) || "done", undoable: !!o.undoable, why: str(o.why) }); };
  for (const o of arr(adopt)) add("adopt", o);
  for (const o of arr(mcp)) add("mcp", o);
  for (const o of arr(memory)) {
    if (!o) continue;
    const n = (o.copied || 0) + (o.renamed || 0);
    add("memory", { ...o, what: "Merged " + plural(n, "note") + " into " + (str(o.hubTitle) || str(o.hub) || "the memory store") + (o.account ? " from " + o.account : ""), items: ["memory:" + str(o.hub)], why: o.status === "undone" && arr(o.kept).length ? plural(o.kept.length, "note was", "notes were") + " kept" : "" });
  }
  return out.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key)).slice(0, max);
}

/**
 * Which screen the map shows: "loading", "failed" (no answer), "read-only" (a Read only device: counts, nothing else), "ask" (not allowed yet: the consent
 * callout), "rescan" (allowed, but no scan is kept in memory, as after a restart) or "map".
 */
export function mapState({ loaded, setup } = {}) {
  if (!loaded) return "loading";
  if (!setup) return "failed";
  if (setup.device && setup.access === "read") return "read-only";
  if (!setup.consent || !setup.consent.granted) return "ask";
  return setup.inventory ? "map" : "rescan";
}

/** The folders several accounts already link to, that could be the store in place of the app's own folder: only the usable ones the adopt module also offers. */
export function storeOffers(inventory, adoptView) {
  const can = new Set(arr(adoptView && adoptView.candidates).filter((c) => c && c.usable).map((c) => c.key));
  return arr(inventory && inventory.sharedFolders).filter((f) => f && f.usable && can.has(f.key))
    .map((f) => ({ key: f.key, dir: str(f.dir), names: arr(f.accounts).map((id) => accountOf(inventory, { account: id }).label) }));
}

const OUTCOME = {
  adopted: (n, from) => "Adopted " + n + (from ? " from " + from : "") + ".",
  linked: (n, from) => "Adopted " + n + (from ? " from " + from : "") + ". The store already had the same copy.",
  "side-by-side": (n, from) => "Kept " + n + (from ? " from " + from : "") + " beside the other copy. Pick which one to use in its details.",
  already: (n) => n + " is already adopted.",
  skipped: (n) => n + " differs, so it waits for you.",
};
/**
 * The copies the store holds of one item, for "Use this copy everywhere": { options: [{ value, label }], current }. stored: the item's row of
 * GET /api/v2/setup/adopt, whose variants are the side-by-side copies WITHOUT the item's own (v2/setup-adopt.js storeItems), so the item's own name goes first:
 * pick takes it by that name. A label says which accounts read the copy now. current: the one copy every linking account reads, "" when they are split.
 * No options when there is nothing to choose between.
 */
export function copyOptions(stored, inventory) {
  const s = stored || {}, id = str(s.id), main = id.includes(":") ? id.slice(id.indexOf(":") + 1) : "";
  const side = [...new Set(arr(s.variants).filter((v) => typeof v === "string" && v && v !== main))];
  if (!main || !side.length) return { options: [], current: "" };
  const users = (v) => [...new Set(arr(s.using).filter((u) => u && u.variant === v && u.account).map((u) => accountOf(inventory, { account: u.account }).label))];
  const names = [main, ...side], used = names.filter((v) => users(v).length);
  return { options: names.map((v) => ({ value: v, label: v + (users(v).length ? ", used by " + listWords(users(v)) : "") })), current: used.length === 1 ? used[0] : "" };
}
/**
 * What an Undo left in place, as names or sentences. The adopt and MCP routes answer problems at the top; the memory route answers
 * { undone: { removed, kept: [file] } } (a note edited since, or the only copy left, is kept).
 */
export function keptOf(res) {
  const r = res || {}, u = r.undone && typeof r.undone === "object" ? r.undone : {};
  return [...arr(r.problems), ...arr(r.kept), ...arr(u.kept)].map((x) => (typeof x === "string" ? x : str(x && (x.error || x.why || x.file || x.name)))).filter(Boolean);
}
/** One sentence for an adopt answer's outcome. */
export const outcomeWords = (outcome, name, from) => (OUTCOME[outcome] || OUTCOME.adopted)(name, from);
/** A failed request as one sentence: the server's own fixed sentence, or what the code means. */
export function errorWords(res, doing = "do that") {
  const r = res || {};
  if (r.code === "consent") return "Scanning is off, so the account folders cannot be read. Press Scan my setup first.";
  if (r.code === "read-only") return "This device can only read.";
  if (r.error && r.error !== "internal error" && !/^HTTP|fetch|network|not connected/i.test(r.error)) { const t = String(r.error).trim().replace(/[.]$/, ""); return t.charAt(0).toUpperCase() + t.slice(1) + "."; }
  return "Could not " + doing + ". Try again.";
}
