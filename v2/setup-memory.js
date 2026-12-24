"use strict";
// The setup map's memory part: adopt a memory folder the scan found into the git memory store (v2/claude-memory.js), through the path-alias table.
//   GET  /api/v2/setup/memory     { ok, available, aliases: { slug: hub }, history: [op] }      (a Read only device: counts only)
//   POST /api/v2/setup/memory     { op: "adopt", account, slug, hub? }             -> { ok, op, hub, hubTitle, copied, same, renamed, index, blocked }
//                                 { op: "adopt-all", entries: [{ account, slug, hub? }] } -> { ok, results: [the same per entry, or { ok: false, error, code }] }
//                                 { op: "alias", slug, hub }   (hub "" removes it)  -> { ok, aliases }
//                                 { op: "undo", id }                               -> { ok, undone: { removed, kept: [file], lines, alias } }      (kept: edited since, no longer in the account's own folder, or counted on by another adopt)
// What an adopt does: the notes of <account folder>/projects/<slug>/memory are COPIED into the hub the alias table resolves the slug to (store.hubFor: an alias, the
// same name, the same project under another home folder, else a new hub), so two names for one project land in one hub. A note the hub already has is counted, not
// copied; a note with the same name and other bytes is kept beside the hub's own as <name>-<account>.md; the MEMORY.md lines the hub does not have yet are added.
// Nothing is deleted and the account's folder is left exactly as it was. Each adopt is one commit in the store, written down in <dataDir>/setup/memory.json so Undo
// can take back exactly what it added: a note edited since is kept and reported, and so is a note the account's own folder no longer holds (Undo never removes the only copy).
// No path ever comes from a request: a request names an account id, a project slug and a hub id, and every path is built from the account table and those names.
// Errors answered to the page are fixed sentences with a code; the file system's own words go to the log only.
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const MEM = require("./claude-memory");
const { writeSecretFile } = require("../server/secure-file");

const KEEP = 200, MAX_ENTRIES = 200;
const SAY = {
  consent: "Byx may not look in the login folders yet. Press Scan my setup first.",
  store: "There is no memory store yet. Create it on the Memory page.",
  account: "That is not a Claude account Byx knows.",
  slug: "That project name is not one the memory store can hold.",
  none: "That account has no memory folder for this project.",
  linked: "That memory folder is a link already, so there is nothing to adopt.",
  outside: "That memory folder is not inside the account's folder.",
  hub: "That hub is not in the memory store.",
  hubs: "The memory store's hubs.json could not be read, so nothing was changed.",
  failed: "The notes could not be copied, so nothing was changed.",
  op: "bad op: must be adopt, adopt-all, alias or undo",
  entries: "bad entries: a list of up to " + MAX_ENTRIES + " { account, slug }",
  unknown: "That change is not in the history.",
  undone: "That change was undone already.",
  read: "This device may only read.",
};
const fail = (status, code, message) => Object.assign(new Error(message), { status, code, setup: true });
const one = (s, n = 200) => String(s == null ? "" : s).replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const str = (v) => (typeof v === "string" ? v : "");

function createSetupMemory({ home, dataDir, accounts = () => [], memoryDir, consent = null, git = true, log = () => {}, audit = () => {}, now = Date.now } = {}) {
  if (!home || !dataDir) throw new Error("createSetupMemory needs home and dataDir");      // never the real home by accident
  if (!memoryDir) throw new Error("createSetupMemory needs memoryDir");
  const store = MEM.createClaudeMemoryStore({ dir: memoryDir, git, log, home });
  const file = path.join(dataDir, "setup", "memory.json");
  // The consent contract of the setup modules: on only while <dataDir>/setup/consent.json says granted: true (the scan module writes it).
  const granted = consent || (() => { try { const j = JSON.parse(fs.readFileSync(path.join(dataDir, "setup", "consent.json"), "utf8")); return !!j && j.granted === true; } catch { return false; } });
  const record = (what, who) => { try { audit({ kind: "setup", what, who, res: "ok" }); } catch { /* the audit tap must never break a change */ } };
  let chain = Promise.resolve();                                       // one change at a time, so the journal is read and written in order
  const queued = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

  function load() {
    try { const j = JSON.parse(fs.readFileSync(file, "utf8")); return { v: 1, ops: Array.isArray(j && j.ops) ? j.ops.filter((o) => o && typeof o === "object" && typeof o.id === "string") : [] }; }
    catch (e) { if (e && e.code !== "ENOENT") log("setup memory: the history could not be read, so it starts empty (" + String(e.code || "bad JSON") + ")"); return { v: 1, ops: [] }; }
  }
  const save = (state) => writeSecretFile(file, JSON.stringify({ v: 1, ops: state.ops.slice(-KEEP) }, null, 1));
  const titleOf = (hub) => { try { return store.titleOf(hub) || hub; } catch { return hub; } };
  const isHub = (id) => store.isHub(id);      // a real folder directly inside the store, never a link
  // What the page gets of an op: never a path, never a note's text.
  const shown = (o) => ({ id: o.id, kind: "adopt", at: o.at, who: o.who || "", account: o.account, slug: o.slug, hub: o.hub, hubTitle: titleOf(o.hub), copied: o.copied || 0, same: o.same || 0, renamed: o.renamed || 0,
    index: (o.lines || []).length, alias: !!o.alias, status: o.status === "undone" ? "undone" : "done", undoable: o.status !== "undone", ...(o.status === "undone" ? { undoneAt: o.undoneAt || 0, kept: o.kept || [] } : {}) });

  function view() { return { ok: true, available: store.available(), aliases: store.aliases(), history: load().ops.map(shown).reverse() }; }

  const accountOf = (id) => {
    let list = []; try { list = accounts() || []; } catch { list = []; }
    const a = list.find((x) => x && typeof x.id === "string" && x.id === id);
    if (!a || a.kind !== "claude" || !a.folder || typeof a.folder !== "string") throw fail(400, "bad", SAY.account);
    return a;
  };
  // The account's own memory folder of one project: a real folder (a link is somebody else's, or the store's already), and really inside the account's folder.
  function sourceOf(a, slug) {
    if (!MEM.ALIAS(slug)) throw fail(400, "bad", SAY.slug);
    const dir = path.join(a.folder, "projects", slug, "memory");
    let st; try { st = fs.lstatSync(dir); } catch { throw fail(404, "missing", SAY.none); }
    if (st.isSymbolicLink()) throw fail(400, "bad", SAY.linked);
    if (!st.isDirectory()) throw fail(404, "missing", SAY.none);
    let rel; try { rel = path.relative(fs.realpathSync(a.folder), fs.realpathSync(dir)); } catch { throw fail(404, "missing", SAY.none); }
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw fail(400, "bad", SAY.outside);
    return dir;
  }
  const check = () => { if (!granted()) throw fail(403, "consent", SAY.consent); if (!store.available()) throw fail(404, "missing", SAY.store); };

  async function adoptOne(e, who) {
    const a = accountOf(str(e && e.account)), slug = str(e && e.slug), dir = sourceOf(a, slug), asked = str(e && e.hub);
    if (asked && (!MEM.ALIAS(asked) || (asked !== slug && !isHub(asked)))) throw fail(400, "bad", SAY.hub);
    const hub = asked || store.hubFor(slug).hub;
    let r;
    try { r = await store.adopt(hub, dir, a.id, { who, keep: true, alias: asked || hub !== slug ? { slug, hub } : null }); }      // a hub under another name is remembered, so the next run lands there too
    catch (er) {
      if (er && er.status === 409) throw fail(409, "busy", SAY.hubs);
      if (er && er.status === 404) throw fail(404, "missing", /store/.test(String(er.message)) ? SAY.store : SAY.none);
      if (er && er.status === 400) throw fail(400, "bad", er.code === "hub-link" ? SAY.hub : SAY.outside);
      throw er;
    }
    const out = { ok: true, op: "", account: a.id, slug, hub, hubTitle: titleOf(hub), copied: 0, same: 0, renamed: 0, index: 0, blocked: r.blocked };
    if (r.blocked.length) return out;                                  // all or nothing: something that is not a note is in the folder, so nothing was copied
    if (r.left) throw fail(500, "failed", SAY.failed);
    Object.assign(out, { copied: r.copied, same: r.same, renamed: r.renamed, index: r.index });
    // The hub has it all already: nothing was changed, so there is nothing to undo. One case is still written down: a note counted as the same is one another
    // account's adopt put there, so that adopt's Undo knows this account counts on the note and keeps it.
    const key = (f) => f.file + "\n" + f.hash;
    const leans = () => { const mine = new Set((r.uses || []).map(key)), ops = load().ops.filter((o) => o.status !== "undone" && o.hub === hub);
      return !ops.some((o) => o.account === a.id && o.slug === slug) && ops.some((o) => o.account !== a.id && (o.added || []).some((f) => f && mine.has(key(f)))); };
    if (!r.added.length && !r.lines.length && !r.alias && !(r.uses.length && leans())) return out;
    const op = { id: crypto.randomBytes(6).toString("hex"), kind: "adopt", at: now(), who: one(who, 120), account: a.id, slug, hub, copied: r.copied, same: r.same, renamed: r.renamed,
      added: r.added, uses: r.uses, lines: r.lines, indexMade: r.indexMade, alias: r.alias, commit: r.commit || "", status: "done" };
    try { const state = load(); state.ops.push(op); save(state); out.op = op.id; }
    catch (er) { log("setup memory: an adopt was not written down, so it has no Undo (" + one(er && er.message, 120) + ")"); }      // the notes are in, and in the store's git history
    const n = r.copied + r.renamed;
    record("Adopted the memory of " + one(out.hubTitle, 80) + " from account " + one(a.label || a.id, 40) + ": " + n + (n === 1 ? " note" : " notes") + " copied" + (r.renamed ? ", " + r.renamed + " kept side by side" : ""), who);
    return out;
  }
  /** Adopt the memory folders named by entries ([{ account, slug, hub? }]), one after the other: one op and one commit each. -> [result]; an entry that fails says why and stops no other. */
  const adopt = (entries, who = "") => queued(async () => {
    check();
    if (!Array.isArray(entries) || !entries.length || entries.length > MAX_ENTRIES) throw fail(400, "bad", SAY.entries);
    const out = [];
    for (const e of entries) {
      try { out.push(await adoptOne(e, who)); }
      catch (er) {
        if (!(er && er.setup)) log("setup memory: " + ((er && er.stack) || er));
        out.push({ ok: false, account: one(e && e.account, 80), slug: one(e && e.slug, 200), error: er && er.setup ? er.message : "internal error", code: er && er.setup ? er.code : "internal", status: er && er.setup ? er.status : 500 });
      }
    }
    return out;
  });
  /** Point a project slug at a hub (hub "" removes the alias). -> { ok, aliases } */
  const setAlias = (slug, hub, who = "") => queued(async () => {
    if (!store.available()) throw fail(404, "missing", SAY.store);
    slug = str(slug); hub = str(hub);
    if (!MEM.ALIAS(slug)) throw fail(400, "bad", SAY.slug);
    if (hub && (!MEM.ALIAS(hub) || !isHub(hub))) throw fail(400, "bad", SAY.hub);
    let r; try { r = await store.setAlias(slug, hub, { who }); } catch (er) { if (er && er.status === 409) throw fail(409, "busy", SAY.hubs); throw er; }
    if (r.changed) record(hub ? "Set the memory of " + one(slug, 80) + " to go to " + one(titleOf(hub), 80) : "Removed the memory alias of " + one(slug, 80), who);
    return { ok: true, aliases: r.aliases };
  });
  /** Take back one adopt: its index lines, its alias, and the notes it added. A note goes only while it is unchanged, the account's own folder still holds it as a real
   *  file with the same bytes, and no other adopt counts on it: Undo never removes what may be the only copy (the folder may have been merged into the hub and linked
   *  to it since, or removed). That check reads the account's folder, so Undo needs the consent like an adopt does. */
  const undo = (id, who = "") => queued(async () => {
    const state = load(), op = state.ops.find((o) => o.id === str(id));
    if (!op) throw fail(404, "missing", SAY.unknown);
    if (op.status === "undone") throw fail(409, "undone", SAY.undone);
    if (!granted()) throw fail(403, "consent", SAY.consent);
    if (!store.available()) throw fail(404, "missing", SAY.store);
    let source = ""; try { const a = accountOf(str(op.account)); if (MEM.ALIAS(str(op.slug))) source = path.join(a.folder, "projects", op.slug, "memory"); } catch { /* the account is gone: nothing can be checked, so every note is kept */ }
    const hold = state.ops.filter((o) => o !== op && o.status !== "undone" && o.hub === op.hub).flatMap((o) => (Array.isArray(o.uses) ? o.uses : []));
    let r; try { r = await store.unadopt(op.hub, { added: op.added, lines: op.lines, indexMade: op.indexMade, alias: op.alias, tag: op.account, source, hold }, { who }); }
    catch (er) { if (er && er.code === "hub-link") throw fail(400, "bad", SAY.hub); throw er; }
    Object.assign(op, { status: "undone", undoneAt: now(), kept: r.kept }); save(state);
    record("Undid adopting the memory of " + one(titleOf(op.hub), 80) + " from account " + one(op.account, 40) + (r.kept.length ? ": " + r.kept.length + (r.kept.length === 1 ? " note was" : " notes were") + " kept" : ""), who);
    return { ok: true, undone: { id: op.id, removed: r.removed, kept: r.kept, lines: r.lines, alias: r.alias } };
  });

  function routes(api, { readJson, sendJson, loginOf = () => "", deviceScope = () => "" }) {
    const P = "/api/v2/setup/memory";
    const refuse = (res, e) => {
      if (e && e.setup) return sendJson(res, e.status, { ok: false, error: e.message, code: e.code });
      if (e && e.code === "too_large") return sendJson(res, 413, { ok: false, error: "too large", code: "bad" });
      if (e && e.code === "bad_json") return sendJson(res, 400, { ok: false, error: "bad JSON", code: "bad" });
      log("setup memory: " + ((e && e.stack) || e));
      return sendJson(res, 500, { ok: false, error: "internal error", code: "internal" });
    };
    api.get(P, (req, res) => {
      try {
        const v = view(), scope = deviceScope(req);
        if (scope === "read") return sendJson(res, 200, { ok: true, device: true, access: "read", available: v.available, counts: { aliases: Object.keys(v.aliases).length, history: v.history.length } });
        return sendJson(res, 200, { ...v, ...(scope ? { device: true, access: scope } : {}) });
      } catch (e) { return refuse(res, e); }
    });
    api.post(P, async (req, res) => {
      try {
        if (deviceScope(req) === "read") throw fail(403, "read-only", SAY.read);
        const b = (await readJson(req, 65536)) || {}, who = loginOf(req), op = str(b.op);
        if (op === "adopt") { const [r] = await adopt([{ account: b.account, slug: b.slug, hub: b.hub }], who); if (!r.ok) return sendJson(res, r.status, { ok: false, error: r.error, code: r.code }); return sendJson(res, 200, r); }
        if (op === "adopt-all") return sendJson(res, 200, { ok: true, results: (await adopt(b.entries, who)).map(({ status, ...r }) => r) });
        if (op === "alias") return sendJson(res, 200, await setAlias(b.slug, b.hub, who));
        if (op === "undo") return sendJson(res, 200, await undo(b.id, who));
        throw fail(400, "bad", SAY.op);
      } catch (e) { return refuse(res, e); }
    });
    return api;
  }

  return { view, adopt, setAlias, undo, routes };
}

module.exports = { createSetupMemory };
