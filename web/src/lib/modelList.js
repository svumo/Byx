// The model picker's pure parts: the lists as they arrive (v2_models, per Server and account), their order and groups, search, labels and the saved choice.
// A list: { account, source, fetchedAt, defaults: [model], models: [model] }; a model: { id, label, group, section, resolves?, disabled?, why? }.

const lists = new Map(), asked = new Set(), subs = new Set();
const key = (origin, account) => (origin || "") + "|" + (account || "");

/** A v2_models answer from a Server ("" = this one). */
export function putList(origin, m) {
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
export const forgetAsked = (origin) => { for (const k of [...asked]) if (k.startsWith((origin || "") + "|")) asked.delete(k); };
export const forgetLists = () => { lists.clear(); asked.clear(); };

const all = (list) => (list ? [...list.defaults, ...list.models] : []);
/** The name of a model id in a list ("" when it is not there). A 1M-context id says so. */
export function labelIn(list, id) {
  const raw = String(id || ""), base = raw.replace(/\[1m\]$/i, ""), undated = (s) => s.replace(/-\d{8}$/, "");
  const rows = all(list), hit = rows.find((m) => m.id === base) || rows.find((m) => undated(m.id) === undated(base));
  return hit ? hit.label + (base !== raw ? " (1M)" : "") : "";
}
/** The saved id when the list still offers it, else its first usable row. */
export function pickFrom(list, want) {
  const rows = all(list).filter((m) => !m.disabled);
  return rows.some((m) => m.id === want) ? want : rows.length ? rows[0].id : "";
}

/** The picker's rows in order: defaults, other current models (Copilot: by maker), "Older versions", then deprecated ones. -> [{ head } | { id, label, disabled, why, note, selected }] */
export function modelRows(list, { current = "", query = "" } = {}) {
  const words = String(query).toLowerCase().split(/\s+/).filter(Boolean);
  const match = (m) => words.every((w) => (m.label + " " + m.id + " " + (m.group || "")).toLowerCase().includes(w));
  const covered = new Set(list.defaults.map((d) => d.resolves).filter(Boolean));
  const rest = list.models.filter((m) => !covered.has(m.id));
  const selected = list.defaults.some((m) => m.id === current) || list.models.some((m) => m.id === current && !covered.has(m.id)) ? current
    : (list.defaults.find((d) => d.resolves === current) || {}).id;
  const row = (m) => ({ id: m.id, label: m.label, disabled: !!m.disabled, why: m.why || "", note: m.section === "deprecated" ? "Deprecated" : "", selected: m.id === selected });
  const out = list.defaults.filter(match).map(row);
  let group = "";
  for (const m of rest.filter((x) => (x.section || "current") === "current" && match(x))) { if (m.group && m.group !== group) out.push({ head: (group = m.group) }); out.push(row(m)); }
  const older = rest.filter((x) => x.section === "older" && match(x)), dead = rest.filter((x) => x.section === "deprecated" && match(x));
  if (older.length || dead.length) out.push({ head: "Older versions" }, ...older.map(row), ...dead.map(row));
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
