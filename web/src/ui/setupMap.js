// The setup map: the front of the Library ("My setup"). What the scan found in every account, grouped by kind, each item with where it was found and a state chip
// (adopted, in the store, same in N accounts, differs, from plugin, duplicates a local skill, typed only), and what can be done with it: Adopt, Adopt all that match,
// Undo, the copy to use, and "Use only the app's MCP servers". Nothing is read before the person presses Scan my setup, and Turn off scanning takes that back.
// The store is the app's own folder, said in one line under the summary; a folder the accounts already share can be used in its place, as a small link there.
// Sources: GET/POST /api/v2/setup (consent, scan), /api/v2/setup/adopt, /api/v2/setup/mcp, /api/v2/setup/memory. A secret's value never reaches this page:
// the scan answers only the NAMES of the variables a server needs. Text goes in as text. Pure shaping: lib/setupView.js.
// The Library puts el in its list card and detail in its detail pane (from 1100 px); below that a picked item opens as a sheet.
// Edit only announces itself (the event byx:lib-edit with the item's id): the editor is another file and listens for it.
import { h, clear, put } from "../lib/dom.js";
import { button, tag, pill, acct, ptag, card, item, kv, sec, callout, banner, sheet, menu, picker, switchEl, confirmDialog } from "../components.js";
import { byxText } from "../lib/brand.js";
import { icon } from "../lib/icons.js";
import { getJson, postJson } from "../lib/socket.js";
import { projColor } from "../lib/projColor.js";
import { groupsOf, rowText, rowTags, rowAccounts, rowProjects, rowActions, matchEntries, foldCopies, summaryLine, countsLine, mergeHistory, mapState, storeOffers, stateWords, whyWords, sizeWords, agoWords,
  accountOf, outcomeWords, errorWords, copyOptions, keptOf, KIND_WORD } from "../lib/setupView.js";

const URL_ = "/api/v2/setup", MAX_ROWS = 150;
const isWide = () => { try { return typeof matchMedia === "function" && matchMedia("(min-width: 1100px)").matches; } catch { return false; } };
const plural = (n, one, many) => n + " " + (n === 1 ? one : many || one + "s");
const listWords = (a) => (a.length < 2 ? a.join("") : a.slice(0, -1).join(", ") + " and " + a[a.length - 1]);
/** What the person agrees to before the first scan (the first-run step says the same words). */
export const consentText = () => byxText("Byx will look in each account's folder for skills, MCP servers, instructions, commands, agents and memory, and show them as one map. It does not read logins, and it never stores or shows a secret: only the names of the variables a server needs. Nothing changes until you press Adopt.");
// The adopt-all dialog's line per group: one and many.
const GROUP_WORDS = { skills: ["skill", "skills"], mcp: ["MCP server", "MCP servers"], instructions: ["instruction, command or agent", "instructions, commands and agents"], memory: ["memory folder", "memory folders"], folders: ["project folder", "project folders"] };
const ONLY_LABEL = "Use only Byx's MCP servers", onlyText = () => byxText(ONLY_LABEL);

/**
 * -> { el, detail, show(q), load(force), count() }. folds() / setFold(key, shut): the Library's fold state. wide(): the detail has its own pane.
 * onCount(n | null): how many items the map holds (the tab's count), told after every draw.
 */
export function createSetupMap({ folds = () => ({}), setFold = () => {}, wide = isWide, now = () => Date.now(), onCount = () => {} } = {}) {
  const S = { loaded: false, loading: false, setup: null, adopt: null, mcp: null, memory: null, hubs: [], busy: "", q: "", picked: "", problems: [], note: null, hub: {}, variant: {} };
  const el = h("div", { class: "smap" });
  const detail = h("div", { class: "sm-detail" });
  let open = null, openBody = null;      // the picked item's sheet on a narrow screen

  // The scan's answer with each side-by-side copy folded into its item (foldCopies): kept until the scan or the store's view changes.
  let folded = { of: null, by: null, inv: null };
  const inv = () => { const raw = (S.setup && S.setup.inventory) || null; if (folded.of !== raw || folded.by !== S.adopt) folded = { of: raw, by: S.adopt, inv: foldCopies(raw, S.adopt) }; return folded.inv; };
  // No memory store yet: no memory folder can be merged, so none is offered or counted (the banner with Open Memory says what to do).
  const ctx = () => ({ memoryStore: !(S.memory && S.memory.available === false) });
  const actsOf = (it, history) => rowActions(it, history, inv(), ctx());
  const matches = () => matchEntries(inv(), ctx());
  const granted = () => !!(S.setup && S.setup.consent && S.setup.consent.granted);
  // the memory history names an account by its id: the map says its name, as the rows do
  const hist = () => mergeHistory(S.adopt && S.adopt.history, S.mcp && S.mcp.history, ((S.memory && S.memory.history) || []).map((o) => (o && o.account ? { ...o, account: accountOf(inv(), { account: o.account }).label || o.account } : o)));
  const fk = (node, key) => { if (node) node.setAttribute("data-fk", key); return node; };
  const off = (b) => { if (b && S.busy) b.disabled = true; return b; };
  const good = (j) => (j && j.ok ? j : null);
  const send = (to, body) => postJson(to ? URL_ + "/" + to : URL_, body);
  const problem = (text, action) => { S.problems.push({ text, action: action || null }); };
  const fail = (res, doing) => problem(errorWords(res, doing));

  async function load(force) {
    if (S.loading || (S.loaded && !force)) return;
    S.loading = true;
    const [setup, adopt, mcp, memory, hubs] = await Promise.all([getJson(URL_), getJson(URL_ + "/adopt"), getJson(URL_ + "/mcp"), getJson(URL_ + "/memory"), getJson("/api/v2/claude-memory")]);
    S.setup = good(setup); S.adopt = good(adopt); S.mcp = good(mcp); S.memory = good(memory); S.hubs = hubs && hubs.ok && Array.isArray(hubs.hubs) ? hubs.hubs : [];
    S.loaded = true; S.loading = false; render();
  }
  // After a change: scan again (what the map shows is the scan's answer), then the three views with their histories.
  async function reload(scan) {
    if (scan && granted()) {
      const r = await send("", { op: "scan" });
      if (r && r.ok) S.setup = { ...(S.setup || {}), ok: true, consent: r.consent, scannedAt: r.scannedAt, inventory: r.inventory };
      else fail(r, "scan");
    } else S.setup = good(await getJson(URL_)) || S.setup;
    const [adopt, mcp, memory, hubs] = await Promise.all([getJson(URL_ + "/adopt"), getJson(URL_ + "/mcp"), getJson(URL_ + "/memory"), getJson("/api/v2/claude-memory")]);
    S.adopt = good(adopt) || S.adopt; S.mcp = good(mcp) || S.mcp; S.memory = good(memory) || S.memory; if (hubs && hubs.ok && Array.isArray(hubs.hubs)) S.hubs = hubs.hubs;
  }
  // One change at a time: the buttons are off while it runs, and its result is said in the status line.
  async function run(what, fn) {
    if (S.busy) return;
    S.busy = what; S.problems = []; S.note = null; render();
    try { await fn(); } catch { problem("Something went wrong on this page. Nothing more was changed."); }
    S.busy = ""; render();
  }
  const say = (text, undo) => { S.note = { text, undo: undo || null }; };

  // ---- the changes
  const scan = () => run("scan", async () => {
    if (!granted()) { const c = await send("", { op: "consent", granted: true }); if (!c || !c.ok) return fail(c, "turn scanning on"); S.setup = { ...(S.setup || {}), ok: true, consent: c.consent }; }
    await reload(true);
    if (inv() && !S.problems.length) say("Scan finished.");      // what was found is the summary line's to say, once
  });
  const stop = () => run("stop", async () => {
    const r = await send("", { op: "consent", granted: false });
    if (!r || !r.ok) return fail(r, "turn scanning off");
    S.picked = ""; await reload(false);
    say("Scanning is off. Nothing was undone: what you adopted stays adopted.");
  });
  // What one answer did: how many went through, the sentences of what did not, the change ids (for Undo), and what an MCP server still needs.
  function tally(to, r, name, from) {
    const t = { done: 0, waits: 0, lines: [], ops: [], needs: [], turnedOn: false };
    if (!r || !r.ok) { fail(r, to === "memory" ? "merge it" : "adopt it"); return t; }
    const rows = to === "memory" ? (Array.isArray(r.results) ? r.results : [r]) : Array.isArray(r.result) ? r.result : [{ outcome: r.outcome || "adopted" }];
    for (const x of rows) {
      if (to === "memory") {
        if (x.ok === false) { problem(errorWords(x, "merge it")); continue; }
        if (Array.isArray(x.blocked) && x.blocked.length) { problem((name || x.hub || "This folder") + " was not merged: it holds something that is not a note (" + x.blocked.slice(0, 3).map((b) => (typeof b === "string" ? b : (b && (b.file || b.name)) || "")).filter(Boolean).join(", ") + ")."); continue; }
        const n = (x.copied || 0) + (x.renamed || 0);
        t.done++; if (x.op) t.ops.push({ src: "memory", op: x.op });
        t.lines.push(n ? "Merged " + plural(n, "note") + (x.same ? ", " + x.same + " already there" : "") + (x.renamed ? ", " + x.renamed + " kept beside a differing one" : "") + "." : "Nothing to merge: every note is already there.");
        continue;
      }
      const o = x.outcome || "adopted";
      if (o === "skipped") { t.waits++; continue; }
      t.done++; t.lines.push(outcomeWords(o, name || x.name || String(x.item || "").replace(/^[a-z]+:/, ""), from || (x.account ? accountOf(inv(), { account: x.account }).label : "")));
    }
    for (const p of Array.isArray(r.problems) ? r.problems : []) problem(((p && (p.name || String(p.item || "").replace(/^[a-z]+:/, ""))) || name || "One item") + ": " + String((p && p.error) || "it could not be adopted").replace(/[.]$/, "") + ".");
    if (to !== "memory" && r.op) t.ops.push({ src: to, op: r.op });
    if (Array.isArray(r.needsEnv)) t.needs = r.needsEnv.filter((n) => typeof n === "string");
    t.turnedOn = !!r.turnedOn;
    return t;
  }
  const after = (t) => [t.needs.length ? "It needs " + listWords(t.needs) + ": add it under Credentials (load into the chat) or set it on this machine." : "", t.turnedOn ? ONLY_LABEL + " is now on." : ""].filter(Boolean);
  // Adopt (or merge) an item from the given sources. Several sources of the same thing go as one change with one Undo; "Keep both" sends them one by one,
  // so the second lands beside the first.
  const adoptSome = (it, list, { keepBoth = false, as = "" } = {}) => run("adopt:" + it.id, async () => {
    const name = rowText(it).title, to = list[0].to, lines = [], ops = [];
    const body = (a) => ({ ...a.entry, ...(to === "memory" && S.hub[it.id] != null ? { hub: S.hub[it.id] } : {}), ...(as ? { as } : {}) });
    const groups = list.length > 1 && !keepBoth ? [list] : list.map((a) => [a]);
    for (const g of groups) {
      let r = await send(to, g.length > 1 ? { op: "adopt-all", entries: g.map(body) } : { op: "adopt", ...body(g[0]) });
      if (to === "mcp" && r && !r.ok && r.code === "exists") {
        const other = r.as || it.name + "-" + g[0].account;
        if (keepBoth) r = await send(to, { op: "adopt", ...body(g[0]), as: other });
        else { problem("There is already a server named " + it.name + " with other settings.", { label: "Keep both", run: () => adoptSome(it, g, { as: other }) }); continue; }
      }
      const t = tally(to, r, name, g.length === 1 ? g[0].label : listWords(g.map((a) => a.label)));
      lines.push(...t.lines, ...after(t)); ops.push(...t.ops);
      if (t.waits) problem(name + " differs between the accounts, so it waits for you: adopt one copy, or keep both.");
    }
    await reload(true);
    if (lines.length) say(lines.join(" "), ops.length === 1 ? ops[0] : null);
  });
  async function adoptAll() {
    const m = matches();
    if (!m.total || S.busy) return;
    const yes = await confirmDialog({ title: "Adopt all that match", confirm: "Adopt " + m.total, text: [
      h("p", null, plural(m.total, "copy matches", "copies match") + ": no choice is needed for them."),
      h("ul", { class: "sm-clist" }, m.byKind.map((k) => h("li", null, h("b", null, String(k.n)), " " + (GROUP_WORDS[k.key] || [k.label, k.label])[k.n === 1 ? 0 : 1]))),
      m.mcp.length && S.mcp && S.mcp.only == null ? h("p", null, byxText("The first MCP server you adopt turns on " + ONLY_LABEL + ". You can turn it off again.")) : null,
      h("p", null, "Each original is backed up first. You can undo it.")].filter(Boolean) });
    if (!yes) return;
    run("adopt-all", async () => {
      let done = 0, waits = 0; const extra = [];
      for (const to of ["adopt", "mcp", "memory"]) {
        if (!m[to].length) continue;
        const t = tally(to, await send(to, { op: "adopt-all", entries: m[to] }), "", "");
        done += t.done; waits += t.waits; extra.push(...after(t));
      }
      await reload(true);
      say(["Adopted " + done + " of " + m.total + ".", waits ? plural(waits, "copy changed", "copies changed") + " since the scan and still " + (waits === 1 ? "waits" : "wait") + "." : "", done ? "Undo any of it under Recent changes." : "", ...extra].filter(Boolean).join(" "));
    });
  }
  const undo = (o) => run("undo:" + o.op, async () => {
    const r = await send(o.src, { op: "undo", id: o.op });
    if (!r || !r.ok) return fail(r, "undo that");
    const kept = keptOf(r);
    for (const k of kept.slice(0, 5)) problem(/\s/.test(k) ? k.replace(/[.]$/, "") + "." : k + " was kept: it was edited since, or it is the only copy left.");
    if (kept.length > 5) problem((kept.length - 5) + " more were kept.");
    await reload(true);
    say((kept.length ? "Undone, but not all of it: " + plural(kept.length, "thing was", "things were") + " kept." : "Undone.") + (r.note ? " " + r.note : "") + (r.turnedOff ? " " + ONLY_LABEL + " is back to not decided." : ""));
  });
  // Undo on a row takes back the whole change that names the item. When that change holds other items too, say so first.
  async function undoRow(o) {
    const n = new Set(o.items || []).size;
    if (n > 1) {
      if (S.busy) return;
      const yes = await confirmDialog({ title: "Undo the whole change?", confirm: "Undo all " + n, text: [h("p", null, "This item was adopted in one change with " + plural(n - 1, "other") + ". Undo takes all " + n + " back."), o.what ? h("p", null, byxText(o.what + (/[.]$/.test(o.what) ? "" : "."))) : null].filter(Boolean) });
      if (!yes) return;
    }
    undo(o);
  }
  const pick = (it, variant) => run("pick:" + it.id, async () => {
    const r = await send("adopt", { op: "pick", item: it.id, variant });
    if (!r || !r.ok) return fail(r, "switch the copy");
    for (const p of Array.isArray(r.problems) ? r.problems : []) problem(String((p && p.error) || p || "").replace(/[.]$/, "") + ".");
    delete S.variant[it.id]; await reload(true);
    say("Every account that adopted " + rowText(it).title + " now uses " + variant + ". The other copy stays in the store, unused.", r.op ? { src: "adopt", op: r.op } : null);
  });
  const useStore = (key) => run("store", async () => {
    const r = await send("adopt", { op: "use-store", key });
    if (!r || !r.ok) return fail(r, "use that folder");
    await reload(true); say("That folder is the store now. Nothing was moved.", r.op ? { src: "adopt", op: r.op } : null);
  });
  // The store is the app's own folder unless the person asks for a folder the accounts already share: asked from the small link under the summary, confirmed first.
  async function offerStore(from) {
    const offers = storeOffers(inv(), S.adopt);
    if (!offers.length || S.busy) return;
    const ask = async (o) => {
      const yes = await confirmDialog({ title: "Use this folder as the store?", confirm: "Use this folder", text: [
        h("p", null, listWords(o.names) + " already link to ", h("span", { class: "mono" }, o.dir), "."),
        h("p", null, byxText("Adopted items are then kept there, not in Byx's own folder. Nothing is moved. You can undo it."))] });
      if (yes) useStore(o.key);
    };
    if (offers.length === 1) return ask(offers[0]);
    menu(from, offers.map((o, i) => ({ label: o.dir, value: i, hint: listWords(o.names) })), (p) => ask(offers[p.value]));
  }
  const recover = () => run("recover", async () => {
    const r = await send("adopt", { op: "recover" });
    if (!r || !r.ok) return fail(r, "finish it");
    await reload(true); say("The interrupted change is finished.");
  });
  const setOnly = (on) => run("only", async () => {
    const r = await send("mcp", { op: "only", on });
    if (!r || !r.ok) fail(r, "change the setting");
    else say(on ? "On. Chats started here from now on get only these servers." : "Off. Chats get each account's own servers again.");
    await reload(false);
  });
  const approve = (row, on) => run("approve", async () => {
    const r = await send("mcp", { op: "approve", project: row.project, name: row.name, on, hash: row.hash });
    if (!r || !r.ok) { if (r && r.code === "stale") problem(row.name + " changed since this page was loaded. Look at it again, then switch it on."); else fail(r, "change that"); }
    else say(on ? row.name + " is used in chats started here, in " + row.project + "." : row.name + " is no longer used in chats started here.");
    await reload(false);
  });
  const edit = (it) => document.dispatchEvent(new CustomEvent("byx:lib-edit", { detail: { item: it.id } }));

  // ---- one row
  const chips = (it) => [
    ...rowAccounts(it, inv()).map((a) => acct(a.label, a.color || null)),
    ...rowProjects(it).map((p) => ptag(p, projColor(p))),
    ...rowTags(it, inv(), { mcpServers: S.mcp && S.mcp.servers }).map((t) => (t.pill ? pill(t.pill, t.text) : tag(t.text, { warn: !!t.warn }))),
  ];
  // Where a memory folder goes: the memory folder the alias table picked, any other one, or a new one named after it.
  function hubPicker(it, a) {
    const s = a.source || {}, slug = a.entry.slug, cur = S.hub[it.id] != null ? S.hub[it.id] : s.hub || slug;
    const options = [...S.hubs.filter((x) => x && x.id).map((x) => ({ value: x.id, label: x.title || x.id })), ...(S.hubs.some((x) => x && x.id === slug) ? [] : [{ value: slug, label: "A new memory folder" }])];
    if (options.length < 2) return null;
    return off(picker({ options, value: cur, label: "Merge into", cls: "sm-hub", onChange: (v) => { S.hub[it.id] = v; } }));
  }
  function actsEl(it, acts, big) {
    const size = big ? undefined : "sm", out = [], n = acts.adopt.length;
    if (it.kind === "memory" && n && !big) out.push(fk(hubPicker(it, acts.adopt[0]), "hub:" + it.id));
    if (n === 1 || (n > 1 && acts.together)) out.push(fk(off(button(acts.verb, { size, title: acts.verb + " it from " + listWords(acts.adopt.map((a) => a.label)), onClick: () => adoptSome(it, acts.adopt) })), "adopt:" + it.id));
    else if (n > 1) {
      const b = off(button([acts.verb, h("span", { class: "tag-v", "aria-hidden": "true" }, " \u25be")], { size }));
      b.setAttribute("aria-haspopup", "menu");
      b.addEventListener("click", () => menu(b, [...acts.adopt.map((a, i) => ({ label: acts.verb + " from " + a.label, value: i })), ...(acts.keepBoth ? [{ label: "Keep both", value: "both", hint: "side by side" }] : [{ label: acts.verb + " from all", value: "all" }])],
        (p) => (p.value === "both" ? adoptSome(it, acts.adopt, { keepBoth: true }) : p.value === "all" ? adoptSome(it, acts.adopt, { keepBoth: it.kind === "memory" }) : adoptSome(it, [acts.adopt[p.value]]))));
      out.push(fk(b, "adopt:" + it.id));
    }
    if (acts.undo) out.push(fk(off(button("Undo", { variant: "ghost", size, title: "Undo: " + acts.undo.what, onClick: () => undoRow(acts.undo) })), "undo:" + it.id));
    if (acts.edit) out.push(fk(button("Edit", { size, onClick: () => edit(it) }), "edit:" + it.id));
    return out.filter(Boolean).length ? h("div", { class: big ? "tk-dacts sm-dacts" : "sm-acts" }, out) : null;
  }
  function rowEl(it, history) {
    const t = rowText(it), on = S.picked === it.id;
    const name = fk(h("button", { type: "button", class: "sm-name", "aria-pressed": String(on), onClick: () => choose(it.id) }, t.title), "row:" + it.id);
    const row = item(name, t.sub ? h("span", { class: "sm-sub" + (t.mono ? " mono" : "") }, t.sub) : null, actsEl(it, actsOf(it, history), false));
    row.classList.add("sm-row"); if (on) row.classList.add("on");
    row.firstChild.append(h("div", { class: "sm-tags" }, chips(it)));
    row.addEventListener("click", (e) => { if (!(e.target && e.target.closest && e.target.closest("button, a"))) choose(it.id); });
    return row;
  }

  // ---- the picked item: where it was found, and what can be done per copy
  function choose(id) {
    S.picked = id;
    if (!wide() && !open) {
      const it = (inv() ? inv().items : []).find((x) => x.id === id);
      openBody = h("div", { class: "sm-sheetb" });
      const m = sheet({ title: it ? rowText(it).title : "", label: "Details", cls: "sm-sheet", body: openBody, onClose: () => { const was = open; open = null; openBody = null; if (was) { S.picked = ""; render(); } } });
      open = m;
    }
    render();
  }
  function sourceEl(it, s, acts) {
    const a = s.where === "account" || s.where === "plugin" ? accountOf(inv(), s) : null;
    const ids = Array.isArray(s.accounts) && s.accounts.length ? s.accounts.map((id) => accountOf(inv(), { account: id })) : a ? [a] : [];
    const head = ids.length ? ids.map((x) => acct(x.label, x.color || null)) : s.where === "project" ? [ptag(String(s.project || "project"), projColor(String(s.project || "")))] : [tag(s.where === "store" ? "The store" : it.kind === "memory" ? "The memory store" : it.kind === "folder" ? "Projects" : "The MCP file")];
    const pairs = [["State", stateWords(s, it.kind)], ["Size", sizeWords(s)], ["File", s.file ? h("span", { class: "mono" }, String(s.file)) : ""], ["Memory folder", it.kind === "memory" && s.slug ? h("span", { class: "mono" }, String(s.slug)) : ""],
      ["Kind", it.kind === "mcp" && s.transport ? (s.transport === "http" || s.transport === "sse" ? "Web address" : "Command") : ""], ["Starts with", it.kind === "mcp" && s.hint ? h("span", { class: "mono" }, String(s.hint)) : ""],
      ["Variables", it.kind === "mcp" && [...(s.env || []), ...(s.headers || [])].length ? h("span", { class: "mono" }, [...(s.env || []), ...(s.headers || [])].join(", ")) : ""],
      ["Secrets", it.kind === "mcp" && s.secrets ? plural(s.secrets, "value becomes", "values become") + " a named reference. The value is not copied." : ""],
      ["Why not", whyWords(s) || (it.kind === "memory" && s.adoptable && !ctx().memoryStore ? "There is no memory store yet. Create it on the Memory page first." : "")]].filter((p) => p[1]);
    const mine = acts.adopt.find((x) => x.source === s);
    return h("div", { class: "sm-src" }, h("div", { class: "sm-srch" }, head), kv(pairs),
      mine && acts.adopt.length > 1 ? h("div", { class: "sm-srca" }, off(button(acts.verb + " from " + mine.label, { size: "sm", onClick: () => adoptSome(it, [mine]) }))) : null);
  }
  function detailEls(it, inSheet) {
    const t = rowText(it), acts = actsOf(it, hist()), out = [];
    out.push(h("div", { class: "tk-dmeta" }, h("span", { class: "tk-spill" }, KIND_WORD[it.kind] || "Item")));
    if (!inSheet) out.push(h("h3", { class: "tk-dtitle" }, t.title));
    if (it.description) out.push(h("p", { class: "tk-dwhere sm-desc" }, String(it.description)));
    if (it.kind === "folder" && it.path) out.push(h("p", { class: "tk-dwhere mono" }, String(it.path)));
    out.push(h("div", { class: "sm-tags" }, chips(it)));
    const row = it.kind === "mcp" && S.mcp ? (S.mcp.servers || []).find((r) => r && r.name === it.name) : null;
    if (row) {
      const need = Array.isArray(row.needsEnv) ? row.needsEnv : [], miss = Array.isArray(row.missingEnv) ? row.missingEnv : [];
      if (need.length) out.push(h("h4", { class: "tk-dsec" }, "Variables it needs"), kv(need.map((n) => [h("span", { class: "mono" }, n), miss.includes(n) ? "Not set on this machine" : "Set"])));
      if (row.why) out.push(h("p", { class: "tk-hint" }, String(row.why).replace(/^./, (c) => c.toUpperCase()).replace(/[.]?$/, ".")));
    }
    if (it.kind === "memory" && acts.adopt.length) { const p = hubPicker(it, acts.adopt[0]); if (p) out.push(h("h4", { class: "tk-dsec" }, "Merge into"), p); }
    out.push(h("h4", { class: "tk-dsec" }, "Where it was found"), h("div", { class: "sm-srcs" }, (it.sources || []).map((s) => sourceEl(it, s, acts))));
    const stored = S.adopt && Array.isArray(S.adopt.items) ? S.adopt.items.find((x) => x && x.id === it.id) : null, copies = copyOptions(stored, inv());
    if (copies.options.length > 1) {
      const chosen = S.variant[it.id] || "", fresh = (v) => !!v && v !== copies.current;      // nothing to save while the choice is the copy already in use
      const save = off(button("Save", { onClick: () => { if (fresh(S.variant[it.id])) pick(it, S.variant[it.id]); } }));
      if (!fresh(chosen)) save.disabled = true;
      out.push(h("h4", { class: "tk-dsec" }, "Use this copy everywhere"), h("div", { class: "sm-pick" }, off(picker({ options: copies.options, value: chosen || copies.current, placeholder: "Choose a copy", label: "Use this copy everywhere", onChange: (v) => { S.variant[it.id] = v; save.disabled = !!S.busy || !fresh(v); } })), save),
        h("p", { class: "tk-hint" }, "Every account that adopted it then reads the copy you choose. " + (copies.options.length > 2 ? "The other copies stay" : "The other one stays") + " in the store."));
    }
    out.push(actsEl(it, acts, true));
    return h("div", { class: "tk-dbody sm-dbody" }, out);
  }
  function drawDetail() {
    const it = S.picked && inv() ? inv().items.find((x) => x.id === S.picked) : null;
    clear(detail);
    if (!it) {
      if (open) { const m = open; open = null; openBody = null; m.close(); }
      S.picked = "";
      put(detail, h("p", { class: "tk-pick" }, mapState({ loaded: S.loaded, setup: S.setup }) === "map" ? "Pick an item to see where it was found." : "Your setup shows here after a scan."));
      return;
    }
    if (open && openBody) { clear(openBody); put(openBody, detailEls(it, true)); put(detail, h("p", { class: "tk-pick" }, "Pick an item to see where it was found.")); }
    else put(detail, detailEls(it, false));
  }

  // ---- the page
  function status() {
    const out = [];
    if (S.note) out.push(h("div", { class: "lib-msg ok sm-msg", role: "status" }, h("span", null, byxText(S.note.text)), S.note.undo ? fk(off(h("button", { type: "button", class: "linkbtn sm-link", onClick: () => undo(S.note.undo) }, "Undo")), "note-undo") : null));
    S.problems.forEach((p, i) => out.push(lift(banner("need", "Not done", byxText(p.text), p.action ? [fk(off(button(p.action.label, { size: "sm", onClick: p.action.run })), "problem:" + i)] : null))));
    return out;
  }
  const lift = (b) => { b.classList.add("sm-banner"); return b; };
  function offers() {
    const out = [], rec = S.adopt && S.adopt.recovery;
    if (rec) out.push(lift(banner("need", "A change was interrupted", rec.what ? String(rec.what) : "Finish it before anything else is changed.", [fk(off(button("Finish it", { size: "sm", onClick: recover })), "recover")])));
    if (S.memory && S.memory.available === false && inv() && inv().items.some((x) => x.kind === "memory" && x.flags && x.flags.adoptable)) out.push(lift(banner("info", "There is no memory store yet.", "Create it on the Memory page, then merge these folders.", [h("a", { class: "btn sm", href: "#/memory" }, "Open Memory")])));
    if (S.mcp && S.mcp.stateLost) out.push(lift(banner("info", "The MCP setting started again.", "Its saved state could not be read. Set the switch below the way you want it.")));
    return out;
  }
  const stopLink = () => fk(off(h("button", { type: "button", class: "linkbtn sm-link sm-stop", title: "Takes back your yes to scanning. Nothing is undone.", onClick: stop }, "Turn off scanning")), "stop");
  // Under the summary, quiet: where adopted items are kept (the app's own folder unless the person chose otherwise), and the two small ways out.
  function storeLine() {
    const dir = (inv().store && inv().store.dir) || "", st = (S.adopt && S.adopt.store) || {};
    const where = byxText(st.chosen ? "Adopted items are kept in a folder you already share, " : st.fixedByEnv ? "Adopted items are kept in the folder BYX_SHARED names, " : "Adopted items are kept in Byx's own folder, ");
    const share = storeOffers(inv(), S.adopt).length ? fk(off(h("button", { type: "button", class: "linkbtn sm-link sm-share", "aria-haspopup": "dialog", onClick: (e) => offerStore(e.currentTarget) }, "Use a folder you already share instead")), "share") : null;
    return h("div", { class: "sm-store" }, dir ? h("p", { class: "sm-storeline" }, where, h("span", { class: "mono" }, dir), ".") : null, h("div", { class: "sm-links" }, share, stopLink()));
  }
  function onlyBlock() {
    const v = S.mcp; if (!v) return null;
    const sw = off(switchEl({ checked: v.only === true, label: ONLY_LABEL, onChange: (on) => setOnly(on) }));
    return h("div", { class: "sm-only" }, h("div", { class: "sm-only-t" }, h("b", null, onlyText()),
      h("span", { class: "tk-hint" }, byxText("Chats started in Byx get these servers and the project's approved ones. Chats started elsewhere are not changed. Running chats change at their next start."))), fk(sw, "only"));
  }
  function projectBlock() {
    const rows = S.mcp && Array.isArray(S.mcp.project) ? S.mcp.project : [];
    if (!rows.length) return null;
    return h("div", { class: "sm-proj" }, sec("In a project's .mcp.json"), card(rows.map((r) => {
      const sw = r.valid === false ? null : off(switchEl({ checked: !!r.approved && !r.changed, label: "Use " + r.name + " in chats started here", onChange: (on) => approve(r, on) }));
      const row = item(String(r.name), r.hint ? h("span", { class: "sm-sub mono" }, String(r.hint)) : null,
        h("div", { class: "sm-acts sm-acts--sw" }, sw ? [h("span", { class: "sm-swl" }, byxText("Use in Byx chats")), fk(sw, "approve:" + r.project + ":" + r.name)] : tag("Not a valid server", { warn: true })));
      row.classList.add("sm-row", "sm-row--plain");
      const miss = Array.isArray(r.missingEnv) ? r.missingEnv.filter((n) => typeof n === "string") : [];      // an allowed server with a variable that is not set is left out of a chat: the row says so
      row.firstChild.append(h("div", { class: "sm-tags" }, ptag(String(r.project), projColor(String(r.project))), r.changed ? tag("Changed since you allowed it", { warn: true }) : null,
        miss.length ? tag("Needs " + (miss.length > 2 ? miss.length + " variables" : miss.join(" and ")), { warn: true }) : null));
      return row;
    }), { list: true, cls: "sm-card" }));
  }
  const head = (key, label, n, shut) => fk(h("button", { type: "button", class: "tk-ghead lb-ghead sm-ghead", "aria-expanded": String(!shut), onClick: () => setFold(key, !shut) },
    h("span", { class: "tk-chev" + (shut ? "" : " open") }, icon("chevron", 14)), h("span", { class: "lb-gt" }, label), h("span", { class: "tk-gn" }, String(n))), "fold:" + key);
  function recent(history) {
    if (!history.length) return [];
    const key = "map:recent", shut = !!folds()[key];
    const WORD = { undone: "Undone", "rolled-back": "Not done", started: "Interrupted" };
    return [head(key, "Recent changes", history.length, shut), shut ? null : card(history.map((o) => {
      const row = item(byxText(o.what || "A change"), [agoWords(o.at, now()), o.why && (o.status !== "undone" || o.src === "memory") ? o.why.replace(/[.]?$/, ".") : ""].filter(Boolean).join(". ").replace(/[.][.]$/, "."),
        o.undoable ? h("div", { class: "sm-acts" }, fk(off(button("Undo", { variant: "ghost", size: "sm", onClick: () => undo(o) })), "hundo:" + o.key)) : WORD[o.status] ? tag(WORD[o.status]) : null);
      row.classList.add("sm-row", "sm-row--plain");
      return row;
    }), { list: true, cls: "sm-card" })];
  }
  function groups(history) {
    const all = groupsOf(inv(), S.q), out = [];
    if (!all.length) return [h("p", { class: "tk-pick" }, "Nothing matches " + S.q.trim() + ".")];
    for (const g of all) {
      const key = "map:" + g.key, shut = !!folds()[key] && !S.q.trim();
      out.push(head(key, g.label, g.n, shut));
      if (shut) continue;
      if (g.key === "mcp") out.push(onlyBlock());
      if (!g.items.length) out.push(h("p", { class: "lb-empty" }, g.none));
      else out.push(card(g.items.slice(0, MAX_ROWS).map((it) => rowEl(it, history)), { list: true, cls: "sm-card" }), g.items.length > MAX_ROWS ? h("p", { class: "lb-empty" }, (g.items.length - MAX_ROWS) + " more: search to find them.") : null);
      if (g.key === "mcp") out.push(projectBlock());
    }
    return out;
  }
  function render() {
    const active = typeof document !== "undefined" ? document.activeElement : null;
    const focusKey = active && active.getAttribute && (el.contains(active) || detail.contains(active)) ? active.getAttribute("data-fk") : null;
    const state = mapState({ loaded: S.loaded, setup: S.setup }), history = hist(), busy = S.busy;
    clear(el);
    if (state === "loading") put(el, h("p", { class: "tk-pick" }, "Loading\u2026"));
    else if (state === "failed") put(el, h("p", { class: "tk-pick" }, "The setup map did not load."), h("div", { class: "sm-center" }, button("Try again", { onClick: () => load(true) })));
    else if (state === "read-only") put(el, h("p", { class: "sm-sumline" }, S.setup.counts ? countsLine(S.setup.counts) : "Nothing has been scanned yet."), h("p", { class: "tk-hint" }, "This device can only read, so the map shows counts only."));
    else if (state === "ask" || state === "rescan") {
      const first = state === "ask";
      put(el, h("div", { class: "sm-ask" }, callout({ title: first ? "Scan my setup" : "Scan again to see the map", icon: "search",
        text: first ? consentText() : "A scan is kept only while the app runs, so the last one is gone. Nothing was changed.",
        action: fk(off(button(busy === "scan" ? "Scanning\u2026" : first ? "Scan my setup" : "Scan again", { variant: "primary", onClick: scan })), "scan") })),
        first ? null : h("div", { class: "sm-links" }, stopLink()),
        status(), S.mcp && S.mcp.only != null ? [head("map:mcp", "MCP servers", (S.mcp.servers || []).length, false), onlyBlock()] : null, recent(history));
    } else {
      const m = matches();
      put(el, h("div", { class: "sm-sum" }, h("p", { class: "sm-sumline" }, summaryLine(inv().counts, S.setup.scannedAt || inv().scannedAt, now())),
        h("div", { class: "sm-sumacts" }, fk(off(button(busy === "scan" ? "Scanning\u2026" : "Scan again", { icon: "refresh", onClick: scan })), "scan"),
          m.total ? fk(off(button("Adopt all that match (" + m.total + ")", { variant: "primary", onClick: adoptAll })), "all") : null)),
        storeLine(), status(), offers(), groups(history), recent(history));
    }
    // Crosstalk has its controls in Settings: a link only, with no request from here
    if (state !== "loading") el.append(h("p", { class: "ct-mapline" }, "Messages between your sessions: ", h("a", { class: "linkbtn", href: "#/settings/crosstalk" }, "Settings › Crosstalk")));
    drawDetail();
    onCount(inv() ? inv().items.length : null);
    if (focusKey) { const sel = '[data-fk="' + focusKey.replace(/["\\]/g, "") + '"]', to = el.querySelector(sel) || detail.querySelector(sel); if (to) to.focus(); }
  }
  render();
  return {
    el, detail,
    /** The Library shows the map: load it the first time, and filter it by the Library's search box. */
    show(q = "") { const want = String(q || ""); if (!S.loaded) load(false); if (want !== S.q) { S.q = want; render(); } },
    load, count: () => (inv() ? inv().items.length : null),
  };
}
