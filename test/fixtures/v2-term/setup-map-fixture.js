"use strict";
// Made-up answers for the setup map (web/src/ui/setupMap.js), in the shapes of the real routes (v2/setup-scan.js, setup-adopt.js, setup-mcp.js, setup-memory.js):
// two Claude accounts (Work, Home), a Codex one and a found folder, with every state the map draws: differs, same in two accounts, adopted, from plugin, duplicates
// a local skill, typed only, a server that cannot be adopted, memory folders, project folders, a shared-folder offer and a history. It keeps a little state, so
// Scan, Adopt, Adopt all that match, Undo, the MCP switch and Turn off scanning can be pressed. No real name, path or secret: only "you", work, home, web-shop.
//   the fake server:  BYX_FAKE_SETUP_MAP=1 node test/fixtures/v2-term/fake-server.js      (the map then answers at #/library/map; "=scanned" starts with a scan done)
//   a test:           createSetupFixture({ now }).answer(method, path, body) -> { status, body } | null
const HOME = "~";
const LONG_NAME = "weekly-customer-newsletter-draft-and-translation-checklist-for-the-web-shop-team-and-the-docs-site-reviewers-v2";
const A = (id, kind, label, color) => ({ id, kind, label, color, inTable: true });
const own = (account, hash, extra = {}) => ({ where: "account", account, state: "own", hash, files: 3, bytes: 5120, adoptable: true, why: "", ...extra });
const flags = (o = {}) => ({ inStore: false, duplicate: false, differs: false, typedOnly: false, fromPlugin: false, shadowsLocal: false, adoptable: true, match: false, ...o });

function inventory(now) {
  const skill = (name, description, sources, f) => ({ id: "skill:" + name, kind: "skill", name, title: name, description, sources, flags: flags(f) });
  const mcp = (name, sources, f) => ({ id: "mcp:" + name, kind: "mcp", name, title: name, description: "", sources, flags: flags(f) });
  const server = (account, hash, o = {}) => ({ where: "account", account, state: "own", hash, transport: "command", hint: "npx -y " + (o.pkg || "example-mcp"), env: [], headers: [], secrets: 0, scope: "user", adoptable: true, why: "", ...o });
  const items = [
    skill("release-notes", "Writes release notes from merged pull requests", [own("work", "AB12"), own("home", "CD34", { bytes: 5010 })], { differs: true }),
    skill("grilling", "Interviews you about a plan until it holds", [own("work", "EE01", { files: 1, bytes: 2100 }), own("home", "EE01", { files: 1, bytes: 2100 })], { duplicate: true, match: true }),
    skill("ui-check", "Checks a UI change at the project's widths", [own("work", "F0F0", { files: 2, bytes: 3300 }), { where: "account", account: "home", state: "linked", hash: "F0F0", files: 2, bytes: 3300, adoptable: false, why: "linked" }, { where: "store", state: "store", hash: "F0F0" }], { inStore: true, duplicate: true, match: true }),
    skill("deploy", "Ships the current branch. Run it yourself: it is never picked up on its own.", [own("work", "D1D1", { files: 4, bytes: 9800 })], { typedOnly: true, match: true }),
    skill("code-review", "Reviews the diff against the house rules", [own("home", "C0DE", { files: 2, bytes: 4100 }), { where: "plugin", account: "work", plugin: "review-tools", state: "plugin", hash: "C0DE", adoptable: false, why: "plugin" }], { duplicate: true, shadowsLocal: true, match: true }),
    skill("pdf-tools", "Reads and fills in PDF files", [{ where: "plugin", account: "work", plugin: "doc-tools", state: "plugin", hash: "9A9A", adoptable: false, why: "plugin" }], { fromPlugin: true, adoptable: false }),
    skill("site-audit", "Checks the shop's pages for broken links", [{ where: "project", project: "web-shop", state: "project", hash: "5151", files: 2, bytes: 1900, adoptable: false, why: "project" }], { adoptable: false }),
    // a very long name (the scan allows 120 characters): on a phone it has to wrap inside its row, never run past the edge
    skill(LONG_NAME, "Drafts the weekly newsletter and its checklist", [{ where: "project", project: "docs-site", state: "project", hash: "7171", files: 1, bytes: 900, adoptable: false, why: "project" }], { adoptable: false }),
    mcp("tracker", [server("work", "M1", { pkg: "tracker-mcp", env: ["TRACKER_TOKEN"], secrets: 1 }), server("home", "M1", { pkg: "tracker-mcp", env: ["TRACKER_TOKEN"], secrets: 1 })], { duplicate: true, match: true }),
    mcp("files", [server("work", "M2", { pkg: "files-mcp" }), { where: "byx", state: "byx", hash: "M2", transport: "command", hint: "npx -y files-mcp", env: [], headers: [] }], { inStore: true, duplicate: true, adoptable: true, match: true, alsoIn: ["work"] }),
    mcp("search", [{ where: "byx", state: "byx", hash: "M3", transport: "http", hint: "https://search.example.ts.net/mcp", env: [], headers: ["SEARCH_KEY"] }], { inStore: true, adoptable: false }),
    mcp("tickets", [server("home", "", { hint: "npx tickets-mcp --key \u2022\u2022\u2022", adoptable: false, why: "secret-in-args" })], { adoptable: false }),
    mcp("docs", [server("work", "M5", { transport: "http", hint: "https://docs.example.ts.net/mcp" }), server("cx", "M6", { transport: "http", hint: "https://docs.example.ts.net/v2/mcp" })], { differs: true }),
    { id: "instructions:instructions", kind: "instructions", name: "instructions", title: "instructions", description: "", flags: flags({ differs: true }),
      sources: [own("work", "1A1A", { files: 1, bytes: 2400, file: "CLAUDE.md" }), own("home", "2B2B", { files: 1, bytes: 1800, file: "CLAUDE.md" }), own("cx", "1A1A", { files: 1, bytes: 2400, file: "AGENTS.md" })] },
    { id: "command:review.md", kind: "command", name: "review.md", title: "review", description: "Review the diff before a commit", sources: [own("work", "3C3C", { files: 1, bytes: 700 })], flags: flags({ match: true }) },
    { id: "command:git/sync.md", kind: "command", name: "git/sync.md", title: "sync", description: "Rebase on main and push", sources: [own("work", "4D4D", { files: 1, bytes: 420 }), own("home", "4D4D", { files: 1, bytes: 420 })], flags: flags({ duplicate: true, match: true }) },
    { id: "agent:explore.md", kind: "agent", name: "explore.md", title: "explore", description: "Read-only search through a codebase", sources: [own("home", "5E5E", { files: 1, bytes: 1300 })], flags: flags({ match: true }) },
    { id: "memory:-home-you-projects-web-shop", kind: "memory", name: "-home-you-projects-web-shop", title: "-home-you-projects-web-shop", description: "", flags: flags({ inStore: true }),
      sources: [{ where: "account", account: "work", state: "own", slug: "-home-you-projects-web-shop", notes: 8, bytes: 14200, hash: "AA", hub: "-home-you-projects-web-shop", hubTitle: "web-shop", same: 2, new: 5, differ: 1, aliasFrom: "same", adoptable: true, why: "" },
        { where: "byx", state: "byx", notes: 6, hash: "BB" }] },
    { id: "memory:-home-you-projects-docs-site", kind: "memory", name: "-home-you-projects-docs-site", title: "-home-you-projects-docs-site", description: "", flags: flags({ match: true }),
      sources: [{ where: "account", account: "home", state: "own", slug: "-home-you-projects-docs-site", notes: 3, bytes: 2900, hash: "CC", hub: "", hubTitle: "", same: 0, new: 3, differ: 0, aliasFrom: "new", adoptable: true, why: "" }] },
    { id: "memory:codex:cx", kind: "memory", name: "codex:cx", title: "Codex memory", description: "", flags: flags({ adoptable: false }), sources: [{ where: "account", account: "cx", state: "own", adoptable: false, why: "database" }] },
    ...[["web-shop", true, ["work", "home"]], ["docs-site", false, ["home"]], ["notes", false, ["work"]]].map(([n, known, accounts], i) => ({ id: "folder:00000000000" + i, kind: "folder", name: "00000000000" + i, title: n, description: "", path: HOME + "/projects/" + n, known, accounts,
      sources: [...accounts.map((id) => ({ where: "account", account: id, state: "own", adoptable: false, why: "folder" })), ...(known ? [{ where: "byx", state: "byx" }] : [])], flags: flags({ adoptable: false, inStore: known }) })),
  ];
  return { scannedAt: now - 120000,
    accounts: [A("work", "claude", "Work", "#5db8ff"), A("home", "claude", "Home", "#ff8fb1"), A("cx", "codex", "Codex", "#ff9d5c"), { id: "", found: ".claude-old", kind: "claude", label: "old", inTable: false }],
    store: { dir: HOME + "/.byx/shared", exists: true, git: true, fixedByEnv: false },
    sharedFolders: [{ key: "9f2c41aa07be", dir: HOME + "/dotfiles/claude", accounts: ["work", "home"], names: ["agents"], usable: true, why: "" }],
    counts: { skill: 8, instructions: 3, command: 2, agent: 1, mcp: 5, memory: 3, folder: 3 }, items };
}

function createSetupFixture({ now = Date.now(), scanned = false } = {}) {
  let n = 0;
  const id = () => "op" + String(++n).padStart(3, "0");
  const S = { consent: scanned ? { granted: true, at: now - 600000, who: "you" } : { granted: false, at: 0, who: "" }, inv: scanned ? inventory(now) : null, only: null, onlySetBy: null,
    adoptOps: scanned ? [{ op: "op000", type: "adopt", at: now - 3600000, who: "you", what: "Adopt skill ui-check from home", items: ["skill:ui-check"], status: "done", undoable: true, why: "", undo: null }] : [],
    mcpOps: [], memOps: [], aliases: {}, storeKey: "", memoryAvailable: true, use: { work: "release-notes", home: "release-notes-home" }, keepOnUndo: [],
    project: [{ project: "web-shop", name: "db", hint: "npx -y db-mcp --read-only", approved: false, changed: false, hash: "P1", transport: "command", valid: true, missingEnv: ["DB_URL"], why: "needs DB_URL: until it is set, chats start without this server" },
      { project: "web-shop", name: "browser", hint: "npx -y browser-mcp", approved: true, changed: true, hash: "P2", transport: "command", valid: true }] };
  const item = (itemId) => (S.inv ? S.inv.items.find((x) => x.id === itemId) : null);
  const label = (acc) => ((S.inv && S.inv.accounts.find((a) => a.id === acc)) || { label: acc }).label;
  const refresh = (it) => { const can = it.sources.filter((s) => s.adoptable); it.flags.adoptable = can.length > 0; if (!can.length) it.flags.match = false; };
  const shown = (o) => { const { undo, ...rest } = o; return rest; };
  const servers = () => [{ name: "files", transport: "command", hint: "npx -y files-mcp", valid: true, needsEnv: [], missingEnv: [], claude: true, codex: true, why: "" },
    { name: "search", transport: "http", hint: "https://search.example.ts.net/mcp", valid: true, needsEnv: ["SEARCH_KEY"], missingEnv: ["SEARCH_KEY"], claude: false, codex: false, why: "needs SEARCH_KEY: add it under Credentials (load into the chat) or set it on this machine" },
    ...S.mcpOps.filter((o) => o.status === "done").flatMap((o) => o.names).map((name) => ({ name, transport: "command", hint: "npx -y " + name + "-mcp", valid: true, needsEnv: name === "tracker" ? ["TRACKER_TOKEN"] : [], missingEnv: name === "tracker" ? ["TRACKER_TOKEN"] : [], claude: name !== "tracker", codex: name !== "tracker", why: name === "tracker" ? "needs TRACKER_TOKEN: add it under Credentials (load into the chat) or set it on this machine" : "" }))];
  const views = {
    setup: () => ({ ok: true, consent: S.consent, scannedAt: S.inv ? S.inv.scannedAt : 0, inventory: S.inv }),
    adopt: () => ({ ok: true, store: { dir: S.storeKey ? "/home/you/dotfiles/claude" : "/home/you/.byx/shared", exists: true, git: true, head: "a1b2c3d", fixedByEnv: false, chosen: !!S.storeKey },
      items: [{ id: "skill:ui-check", kind: "skill", name: "ui-check", files: 2, hash: "F0F0", variants: [], links: ["home"], using: [{ account: "home", variant: "ui-check", folder: false }] }, ...(S.sideBySide ? [{ id: "skill:release-notes", kind: "skill", name: "release-notes", files: 3, hash: "AB12", variants: ["release-notes-home"], links: ["work", "home"], using: [{ account: "work", variant: S.use.work, folder: false }, { account: "home", variant: S.use.home, folder: false }] }] : [])],
      history: [...S.adoptOps].reverse().map(shown), candidates: S.storeKey ? [] : [{ key: "9f2c41aa07be", dir: "/home/you/dotfiles/claude", accounts: ["work", "home"], usable: true, why: "" }], recovery: null }),
    mcp: () => ({ ok: true, only: S.only, onlySetBy: S.onlySetBy, codexNeedsScan: !S.consent.granted, stateLost: null, file: "/home/you/.byx/mcp.json", servers: servers(), project: S.project, history: [...S.mcpOps].reverse().map(shown) }),
    memory: () => ({ ok: true, available: S.memoryAvailable, aliases: S.aliases, history: [...S.memOps].reverse().map(shown) }),
  };
  // Adopt one source: it becomes a link (or, for MCP and memory, the app's own copy appears) and the item is put back as it was by Undo.
  function take(it, account) {
    const s = it.sources.find((x) => x.where === "account" && x.account === account && x.adoptable);
    if (!s) return null;
    const before = JSON.stringify(it), inStore = it.flags.inStore, had = it.sources.some((x) => x.where === "byx");
    // as the real scan answers after an adopt: the account's own entry (or memory folder) is still there and still "adoptable", beside the app's copy
    if (it.kind === "mcp") { if (!had) it.sources.push({ where: "byx", state: "byx", hash: s.hash, transport: s.transport, hint: s.hint, env: s.env, headers: [] }); it.flags.alsoIn = [...new Set([...(it.flags.alsoIn || []), ...it.sources.filter((x) => x.where === "account").map((x) => x.account)])]; }
    else if (it.kind === "memory") { Object.assign(s, { same: s.notes, new: 0, differ: 0, hub: s.hub || s.slug, hubTitle: s.hubTitle || "docs-site" }); if (!had) it.sources.push({ where: "byx", state: "byx", notes: s.notes, hash: s.hash }); }
    else { Object.assign(s, { state: "linked", adoptable: false, why: "linked" }); if (!it.sources.some((x) => x.where === "store")) it.sources.push({ where: "store", state: "store", hash: s.hash }); }
    it.flags.inStore = true; refresh(it);
    return { before, outcome: it.kind === "mcp" ? (had ? "already" : "adopted") : it.kind === "memory" ? "adopted" : !inStore ? "adopted" : it.flags.differs ? "side-by-side" : "linked", source: s };
  }
  function adopt(kind, entries) {
    if (!S.consent.granted) return { status: 403, body: { ok: false, error: "Scanning is off.", code: "consent" } };
    if (kind === "memory" && !S.memoryAvailable) return { status: 404, body: { ok: false, error: "There is no memory store yet. Create it on the Memory page.", code: "missing" } };
    const op = id(), result = [], undo = [];
    for (const e of entries) {
      const it = item(kind === "adopt" ? e.item : kind === "mcp" ? "mcp:" + e.name : "memory:" + e.slug) || (kind === "memory" && S.inv ? S.inv.items.find((x) => x.kind === "memory" && x.sources.some((s) => s.slug === e.slug)) : null);
      const t = it && take(it, e.account);
      if (!t) return { status: 400, body: { ok: false, error: "That item is not here to adopt.", code: "bad" } };
      if (t.outcome === "side-by-side") {
        S.sideBySide = true;
        // as the real scan answers after "Keep both": the second folder in the store is listed as a skill of its own, under the title its SKILL.md gives it (the same one)
        const side = it.name + "-" + e.account;
        if (S.inv && !S.inv.items.some((x) => x.id === it.kind + ":" + side)) { S.inv.items.push({ id: it.kind + ":" + side, kind: it.kind, name: side, title: it.title, description: it.description, sources: [{ where: "store", state: "store", hash: t.source.hash }], flags: flags({ inStore: true, adoptable: false }) }); S.inv.counts[it.kind]++; }
      }
      undo.push({ id: it.id, before: t.before }); result.push({ item: it.id, account: e.account, name: it.name, outcome: t.outcome, needsEnv: t.source.env || [], notes: t.source.notes || 0 });
    }
    const one = result.length === 1 ? item(result[0].item) : null, what = (verb, many) => (one ? verb + " " + (one.kind === "mcp" || one.kind === "memory" ? "" : one.kind + " ") + (one.title || one.name) + " from " + label(result[0].account) : many);
    const base = { op, at: now, who: "you", items: result.map((r) => r.item), status: "done", undoable: true, why: "", undo };
    if (kind === "adopt") { S.adoptOps.push({ ...base, type: "adopt", what: what("Adopt", "Adopt " + result.length + " items") }); return { status: 200, body: { ok: true, op, result: result.map(({ item: i, account, outcome }) => ({ item: i, account, outcome })), problems: [], store: views.adopt().store, history: views.adopt().history } }; }
    if (kind === "mcp") {
      const turnedOn = S.only === null; if (turnedOn) { S.only = true; S.onlySetBy = "adopt"; }
      S.mcpOps.push({ ...base, type: "adopt", what: what("Adopted", "Adopted " + result.length + " MCP servers"), names: result.map((r) => r.name) });
      const needsEnv = [...new Set(result.flatMap((r) => r.needsEnv))];
      return { status: 200, body: { ok: true, op, name: result[0].name, outcome: result[0].outcome, result: result.map((r) => ({ account: r.account, name: r.name, outcome: r.outcome, needsEnv: r.needsEnv })), problems: [], needsEnv, only: S.only, onlySetBy: S.onlySetBy, turnedOn, servers: servers() } };
    }
    const rows = result.map((r) => { const o = id(); S.memOps.push({ id: o, kind: "adopt", at: now, who: "you", account: r.account, slug: item(r.item).sources[0].slug, hub: item(r.item).name, hubTitle: item(r.item).sources[0].hubTitle, copied: r.notes, same: 0, renamed: 0, index: r.notes, alias: false, status: "done", undoable: true, undo: undo.filter((u) => u.id === r.item) }); return { ok: true, op: o, hub: item(r.item).name, copied: r.notes, same: 0, renamed: 0, index: r.notes }; });
    return { status: 200, body: entries.length === 1 ? rows[0] : { ok: true, results: rows } };
  }
  function undo(list, opId) {
    const o = list.find((x) => (x.op || x.id) === opId);
    if (!o) return { status: 404, body: { ok: false, error: "That change is not in the history.", code: "missing" } };
    if (o.status !== "done") return { status: 409, body: { ok: false, error: "That change was already undone.", code: "undone" } };
    for (const u of o.undo || []) { const i = S.inv ? S.inv.items.findIndex((x) => x.id === u.id) : -1; if (i >= 0) S.inv.items[i] = JSON.parse(u.before); }
    o.status = "undone"; o.undoable = false; o.why = "undone";
    // the memory route's own answer: what was kept sits under undone (a note edited since the merge stays)
    if (list === S.memOps) { const kept = S.keepOnUndo.slice(); o.kept = kept; delete o.why; return { status: 200, body: { ok: true, undone: { id: opId, removed: Math.max(0, (o.copied || 0) - kept.length), kept, lines: o.index || 0, alias: false } } }; }
    if (list === S.adoptOps && o.undo && o.undo.some((u) => u.id === "skill:release-notes")) { S.sideBySide = false; S.use = { work: "release-notes", home: "release-notes-home" }; if (S.inv) { const i = S.inv.items.findIndex((x) => x.id === "skill:release-notes-home"); if (i >= 0) { S.inv.items.splice(i, 1); S.inv.counts.skill--; } } }
    return { status: 200, body: { ok: true, undone: opId, problems: [], kept: [], history: [] } };
  }
  /** One request -> { status, body }, or null when the path is not the setup map's. */
  function answer(method, path, body = {}) {
    const p = String(path).split("?")[0], post = method === "POST", b = body || {};
    if (p === "/api/v2/claude-memory" && !post) return { status: 200, body: { ok: true, available: true, head: "a1b2c3d", hubs: [{ id: "-home-you-projects-web-shop", title: "web-shop", notes: 6, updatedAt: now - 86400000 }, { id: "-home-you-projects-tools", title: "tools", notes: 2, updatedAt: now - 3 * 86400000 }] } };
    if (!p.startsWith("/api/v2/setup")) return null;
    const bad = { status: 400, body: { ok: false, error: "bad op", code: "bad" } };
    if (p === "/api/v2/setup") {
      if (!post) return { status: 200, body: views.setup() };
      if (b.op === "consent") { S.consent = b.granted ? { granted: true, at: now, who: "you" } : { granted: false, at: 0, who: "" }; if (!b.granted) S.inv = null; return { status: 200, body: { ok: true, consent: S.consent } }; }
      if (b.op === "scan") { if (!S.consent.granted) return { status: 403, body: { ok: false, error: "Scanning is off.", code: "consent" } }; if (!S.inv) S.inv = inventory(now); return { status: 200, body: views.setup() }; }
      return bad;
    }
    if (p === "/api/v2/setup/adopt") {
      if (!post) return { status: 200, body: views.adopt() };
      if (b.op === "adopt") return adopt("adopt", [{ item: b.item, account: b.account }]);
      if (b.op === "adopt-all") return adopt("adopt", b.entries || []);
      if (b.op === "undo") return undo(S.adoptOps, b.id);
      if (b.op === "pick") { if (!["release-notes", "release-notes-home"].includes(b.variant) || b.item !== "skill:release-notes") return { status: 404, body: { ok: false, error: "The store has no such copy.", code: "missing" } }; S.use = { work: b.variant, home: b.variant }; const o = id(); S.adoptOps.push({ op: o, type: "pick", at: now, who: "you", what: "Use " + b.variant + " for skill " + String(b.item).replace(/^skill:/, ""), items: [b.item], status: "done", undoable: true, why: "", undo: [] }); return { status: 200, body: { ok: true, op: o, result: [], problems: [] } }; }
      if (b.op === "use-store") { const o = id(); S.storeKey = b.key; if (S.inv) { S.inv.sharedFolders = []; S.inv.store = { ...S.inv.store, dir: HOME + "/dotfiles/claude" }; } S.adoptOps.push({ op: o, type: "use-store", at: now, who: "you", what: "Use the folder 2 accounts already share as the store", items: [], status: "done", undoable: true, why: "", undo: [] }); return { status: 200, body: { ok: true, op: o } }; }
      if (b.op === "recover") return { status: 200, body: { ok: true, recovered: [] } };
      return bad;
    }
    if (p === "/api/v2/setup/mcp") {
      if (!post) return { status: 200, body: views.mcp() };
      if (b.op === "adopt") return adopt("mcp", [b]);
      if (b.op === "adopt-all") return adopt("mcp", b.entries || []);
      if (b.op === "only") { S.only = !!b.on; S.onlySetBy = "you"; return { status: 200, body: { ok: true, only: S.only, onlySetBy: "you" } }; }
      if (b.op === "approve") { const r = S.project.find((x) => x.project === b.project && x.name === b.name); if (!r) return bad; if (b.hash && b.hash !== r.hash) return { status: 409, body: { ok: false, error: "It changed.", code: "stale", current: r.hash } }; r.approved = !!b.on; r.changed = false; return { status: 200, body: { ok: true, project: S.project } }; }
      if (b.op === "undo") return undo(S.mcpOps, b.id);
      return bad;
    }
    if (p === "/api/v2/setup/memory") {
      if (!post) return { status: 200, body: views.memory() };
      if (b.op === "adopt") return adopt("memory", [b]);
      if (b.op === "adopt-all") return adopt("memory", b.entries || []);
      if (b.op === "undo") return undo(S.memOps, b.id);
      return bad;
    }
    return { status: 404, body: { ok: false, error: "not found" } };
  }
  return { answer, state: S };
}

let shared = null;
/** The fake server's hook: answers the setup routes when BYX_FAKE_SETUP_MAP is set ("1": nothing scanned yet; "scanned": a scan is there). true when it answered. */
async function handle(req, res, p, json, now) {
  const flag = process.env.BYX_FAKE_SETUP_MAP;
  if (!flag || (!p.startsWith("/api/v2/setup") && p !== "/api/v2/claude-memory")) return false;
  if (p === "/api/v2/claude-memory" && process.env.BYX_FAKE_MEMORY === "1") return false;
  if (!shared) shared = createSetupFixture({ now, scanned: flag === "scanned" });
  let body = {};
  if (req.method === "POST") { let raw = ""; for await (const ch of req) raw += ch; try { body = JSON.parse(raw || "{}") || {}; } catch { body = {}; } }
  const a = shared.answer(req.method, p, body);
  if (!a) return false;
  json(res, a.status, a.body); return true;
}

module.exports = { createSetupFixture, inventory, handle, LONG_NAME };
