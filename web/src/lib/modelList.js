// The model picker's pure parts: the lists as they arrive (v2_models, per Server and account), their order and groups, search, labels and the saved choice.
// A list: { account, source, fetchedAt, defaults: [model], models: [model] }; a model: { id, label, group, section, resolves?, disabled?, why? }.

const lists = new Map(), asked = new Set(), subs = new Set();
const key = (origin, account) => (origin || "") + "|" + (account || "");

/** A v2_models answer from a Server ("" = this one). It also ends a Refresh that waits for it; a v2_denied one is passed in for that alone. */
export function putList(origin, m) {
  const ok = keep(origin, m), w = m && waits.get(m.rid);
  if (w) w.end(!ok ? "Refresh was refused" : m.failed ? "Could not read the list" : "");
  return ok;
}
function keep(origin, m) {
  if (!m || m.type !== "v2_models" || m.error || !Array.isArray(m.defaults) || !Array.isArray(m.models)) return false;
  lists.set(key(origin, m.account), m); for (const fn of [...subs]) fn(origin || "", m);
  return true;
}
export const listFor = (origin, account) => lists.get(key(origin, account)) || null;
export const onLists = (fn) => { subs.add(fn); return () => subs.delete(fn); };
/** Ask for an account's list once per connection (again: ask even so, as opening the menu does; the Server decides whether to read it again). link: { origin, send } or null (an older Server). */
export function askList(link, account, again = false) {
  if (!link || !account) return;
  const k = key(link.origin, account); if (!again && asked.has(k)) return;
  if (link.send({ type: "v2_models", account }) !== false) asked.add(k);
}
/** A new connection to a Server: its lists are asked for again, and a Refresh sent on the old one gets no answer. */
export const forgetAsked = (origin) => { for (const k of [...asked]) if (k.startsWith((origin || "") + "|")) asked.delete(k); for (const w of [...waits.values()]) if (w.origin === (origin || "")) w.end("Not connected"); };

/** A Server's account table was read again or changed ("" = this computer's): a login or a folder's settings may have changed, so each list is asked for once more. A Refresh that waits goes on waiting. */
export const relist = (origin = "") => { for (const k of [...asked]) if (k.startsWith((origin || "") + "|")) asked.delete(k); };

// Refresh: always ends with one call of done(why), "" when a list came, else why not. The wait covers a Server that runs two listing commands of 15 s each.
const waits = new Map(); let seq = 0;
/** -> stop(): nobody waits any more (the menu closed). */
export function refreshList(link, account, done, ms = 45000) {
  const rid = "ml" + (++seq), stop = () => { clearTimeout(timer); waits.delete(rid); }, end = (why) => { stop(); done(why); };
  const timer = setTimeout(() => end("No answer"), ms);
  waits.set(rid, { origin: link.origin || "", end });
  if (link.send({ type: "v2_models_refresh", account, rid }) === false) end("Not connected");
  return stop;
}
export const forgetLists = () => { lists.clear(); asked.clear(); };

const bare = (id) => String(id || "").replace(/\[1m\]$/i, ""), undated = (id) => bare(id).replace(/-\d{8}$/, "");
/** The row that stands for a model id: the id itself, without [1m], the default that means it, or the same version with another date. */
const rowFor = (id, defaults, models) => {
  const rows = [...defaults, ...models], b = bare(id), u = undated(id); if (!b) return undefined;
  return rows.find((m) => m.id === id) || rows.find((m) => m.id === b) || rows.find((m) => undated(m.id) === u) || defaults.find((d) => d.resolves && undated(d.resolves) === u);
};
const all = (list) => (list ? [...list.defaults, ...list.models] : []);
/** The name of a model id in a list ("" when it is not there). A 1M-context id says so. */
export function labelIn(list, id) {
  const hit = list && rowFor(id, list.defaults, list.models);
  return hit ? hit.label + (bare(id) !== String(id) ? " (1M)" : "") : "";
}
/** What a chat is on: its pick (the Server's `picked`), or the running model from an older Server, which sends no pick. No pick on Codex is Auto. */
export const pickOf = (s, kind) => (s.picked === undefined ? s.model || "" : s.picked || (kind === "codex" ? "auto" : ""));
/** Do two ids name the same model in this list? */
export const sameModel = (list, a, b) => { const [x, y] = [a, b].map((id) => rowFor(id, list.defaults, list.models)); return x && y ? x === y : undated(a) === undated(b); };

/** The saved id when the list still offers it, else its first usable row. A bundled list (Codex could not fetch the full one) is no proof that a saved id is gone. */
export function pickFrom(list, want) {
  if (list && list.bundled && want && !all(list).some((m) => m.id === want)) return want;
  const rows = all(list).filter((m) => !m.disabled);
  return rows.some((m) => m.id === want) ? want : rows.length ? rows[0].id : "";
}

/** The rows shown before a list arrives. Only Copilot's starts with Auto and names other models: those sit under their maker, as in its real list. */
export function fallbackList(rows) {
  const all = rows.map(([id, label]) => ({ id, label })), grouped = all.length > 1 && all[0].id === "auto";
  return { source: "builtin", fetchedAt: 0, defaults: grouped ? all.slice(0, 1) : all, models: grouped ? all.slice(1).map((m) => ({ ...m, group: /^claude/i.test(m.id) ? "Claude" : "Other" })) : [] };
}

/** What pressing a row asks for: the row the current model ticks keeps that model's 1M window, any other row is taken as it is. */
export const pressed = (list, current, id) => (/\[1m\]$/i.test(current || "") && modelRows(list, { current }).some((r) => r.selected && r.id === id) ? id + "[1m]" : id);

export const OLDER = "Older versions";
/**
 * The picker's rows in order: defaults, other current models, the selected model when its group is closed, then one group row per maker (Copilot) and one for older and
 * deprecated versions, each followed by its models when it is in `open`. With a search: every match, flat, with its maker.
 * running: the model that answers now. When it is not the current choice (Auto, or the tool moved by itself) its row has the note "running now" and shows without opening a group too;
 * with no current choice it has the tick.
 * -> [{ group, count, open } | { id, label, disabled, why, note, selected, pinned? }]
 */
export function modelRows(list, { current = "", running = "", query = "", open = new Set() } = {}) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const match = (m) => words.every((w) => (m.label + " " + m.id + " " + (m.group || "")).toLowerCase().includes(w));
  for (const id of new Set([current, running])) if (list.bundled && id && !rowFor(id, list.defaults, list.models)) list = { ...list, models: [...list.models, { id, label: id, section: "current" }] };
  const covered = new Set(list.defaults.map((d) => d.resolves).filter(Boolean));
  const rest = list.models.filter((m) => !covered.has(m.id));
  const runs = (rowFor(running, list.defaults, rest) || {}).id, selected = current ? (rowFor(current, list.defaults, rest) || {}).id : runs;
  const copilot = list.models.some((m) => m.group);      // only Copilot's list names makers: its Auto says what it does
  const row = (m, note = m.section === "deprecated" ? "Deprecated" : "") => ({ id: m.id, label: m.label, disabled: !!m.disabled, why: m.why || "", note: [note, m.id === runs && runs !== selected ? "running now" : ""].filter(Boolean).join(" · "), selected: m.id === selected });
  const first = (d) => row(d, copilot && d.id === "auto" ? "Copilot picks the model" : "");
  const recent = rest.filter((m) => (m.section || "current") === "current");
  const older = [...rest.filter((m) => m.section === "older"), ...rest.filter((m) => m.section === "deprecated")];
  if (words.length) return [...list.defaults.filter(match).map(first),
    ...[...recent, ...older].filter(match).map((m) => row(m, [m.group, m.section === "deprecated" ? "Deprecated" : ""].filter(Boolean).join(" · ")))];
  const groups = [...new Set(recent.map((m) => m.group).filter(Boolean))].map((name) => [name, recent.filter((m) => m.group === name)]);
  if (older.length) groups.push([OLDER, older]);
  const out = [...list.defaults.map(first), ...recent.filter((m) => !m.group).map((m) => row(m))];
  const hidden = groups.flatMap(([, models]) => models).filter((m) => m.id === selected || m.id === runs);
  // the current choice and the running model show without opening anything. It stays while its group is open, so the group row does not move under the pointer.
  out.push(...hidden.map((m) => ({ ...row(m), pinned: true })));
  for (const [name, models] of groups) {
    out.push({ group: name, count: models.length, open: open.has(name) });
    if (open.has(name)) out.push(...models.map((m) => row(m)));
  }
  return out;
}
export const SEARCH_ABOVE = 12;

/** "Updated 14:05", "Updated 3 Dec", or "Built-in list". */
export function updatedText(list, now = Date.now()) {
  if (!list || !list.fetchedAt) return list && list.source === "settings" ? "From this provider's settings" : "Built-in list";
  const d = new Date(list.fetchedAt);
  return "Updated " + (now - list.fetchedAt < 86400000 ? d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : d.toLocaleDateString(undefined, { day: "numeric", month: "short" }));
}

/** The saved choice is kept per account; the old per-tool key is the starting value. store: { get(k, d), set(k, v) }. */
export const choiceKey = (account) => "byx.v2.model.account." + account;
export const loadChoice = (store, account, oldKey) => store.get(choiceKey(account), "") || store.get(oldKey, "");
export const saveChoice = (store, account, id) => store.set(choiceKey(account), id);
