// Starting a chat from the page: a new terminal (optionally in a fresh git worktree, with its first message and attachments), "Continue in Claude Code" on an
// earlier chat, "Continue here in a new chat" on a record a Byx Desktop synced (v2/synced.js), and "Carry on in a new chat" from a chat of this console. A create that fails part-way leaves nothing behind.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import ACC from "../../../server/accounts.js";
import paths from "../../../server/paths.js";
import A from "../../../v2/attachments.js";
import handoff from "../../../v2/earlier-handoff.js";
import OPS from "../../../v2/term-ops.js";

const { norm, isInside: inside } = paths;        // the one "is this path inside that folder" rule
const { earlierHandoffText, carryOnText, syncedHandoffText } = handoff;
export const HANDOFF_TURNS = 8, HANDOFF_READ = 120;                    // an earlier chat's hand-off carries its last 8 turns (read from its last 120 messages, tool steps included)
const slug = (s: unknown) => String(s || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 16);
type Any = any;      // the bridge's records (terminals, watchers, messages) are plain objects shared with JavaScript

// The one rule for where a terminal may be started from a client-supplied path: the home folder, or a path inside a project Byx itself lists. Never any other
// folder. Returns the folder to use, or null. (The new-chat screen, Continue in Claude Code and the host's POST /api/new all go through it.)
export function allowedFolder({ cwd, home = "", projScan = () => [] }: { cwd: unknown; home?: string; projScan?: () => { path: string; name?: string }[] }): string | null {
  if (typeof cwd !== "string" || !cwd.trim()) return null;
  if (home && norm(cwd) === norm(home)) return cwd;
  if (projScan().some((p) => inside(cwd, p.path))) return path.resolve(cwd);
  return null;
}

export interface CreateDeps {
  /** Called once for a chat that was started in a mode worth reading back (Auto): one footer read after its first ready (v2/term-restarts.js started). */
  afterStart?: (t: Any, w: Any, mode: string) => void;
  terms: Any; home: string; projScan: () => { path: string; name: string }[]; projectOf: (cwd: string) => string | null;
  attachments: Any; notes: Any; earlierHistory: Any; synced?: Any; log: (s: string) => void; now: () => number;
  bad: (msg: string, code?: string) => Error;
  git: (args: string[], cwd: string) => Promise<string>; wtRoot: string; dirExists: (p: string) => boolean;
  creatable: () => string[]; defaultAccount: () => string; accountRows: () => { name: string; loggedIn?: boolean }[];
  images: { checkedImages(images: unknown): Any[]; saveImages(id: string, images: unknown, already?: Any): string[]; withImages(files: string[], text: string): string; adoptImages(id: string, files: string[]): string[] };
  files: { resolve(chat: string, ids: unknown): string[]; adopt(tid: string, ids: unknown): string[]; withFiles(files: string[], body: string): string };
  serial: (id: string, fn: () => Promise<unknown>) => Promise<unknown>;
  watcherFor: (id: string) => Any; update: (w: Any) => void; need: (id: unknown, o?: { running?: boolean }) => { t: Any; w: Any };
  snapshotOf: (w: Any, limit: number) => { items: Any[] };
}

export function createCreate(d: CreateDeps) {
  const { terms, home, projScan, projectOf, attachments, notes, earlierHistory, synced, log, now, bad, git, wtRoot, dirExists, images, serial, files: attached } = d;
  function cwdFor(m: Any): string {
    if (m.project != null && m.project !== "") { if (m.project === "~") return home; const p = projScan().find((x) => x.name === m.project); if (!p) throw bad("unknown project"); return p.path; }
    if (typeof m.cwd === "string" && m.cwd) {                         // never an arbitrary path: the home folder or inside a project Byx itself lists
      const ok = allowedFolder({ cwd: m.cwd, home, projScan });
      if (!ok) throw bad("that folder is not a registered project");
      return ok;
    }
    throw bad("a project or folder is required");
  }
  async function makeWorktree(cwd: string, spec: Any) {
    let top: string; try { top = (await git(["rev-parse", "--show-toplevel"], cwd)).trim(); } catch { throw bad("that folder is not a git repository", "not_git"); }
    const want = spec && typeof spec === "object" ? spec.name : "", base = slug(want) || crypto.randomBytes(3).toString("hex");
    let short = base, n = 1; while (fs.existsSync(path.join(wtRoot, short))) short = base + "-" + ++n;
    const dest = path.join(wtRoot, short);
    try { fs.mkdirSync(wtRoot, { recursive: true }); await git(["worktree", "add", "-b", "byx/" + short, dest], top); } catch (e) { throw bad("could not make the worktree: " + String((e && ((e as Any).stderr || (e as Error).message)) || e).trim().slice(0, 200), "failed"); }
    const rel = path.relative(top, cwd); return { cwd: rel && !rel.startsWith("..") ? path.join(dest, rel) : dest, branch: "byx/" + short, dir: dest, top };
  }
  // A create that fails part-way leaves nothing behind: the image files, the terminal (removed, not just killed), its attachment ticks and the worktree with its branch.
  async function undoCreate({ t, wt, files }: { t: Any; wt: Any; files: string[] }) {
    for (const f of files || []) { try { fs.unlinkSync(f); } catch { /* already gone */ } }
    if (t) { try { if (typeof terms.remove === "function") terms.remove(t.id); else terms.kill(t.id); } catch (e) { log("terminal bridge: could not remove " + t.id + ": " + (e as Error).message); } if (attachments) { try { attachments.replaceScope("chat:" + t.id, []); } catch { /* nothing to undo */ } } }
    if (wt) { try { await git(["worktree", "remove", "--force", wt.dir], wt.top); } catch (e) { log("terminal bridge: could not remove the worktree " + wt.dir + ": " + String((e && ((e as Any).stderr || (e as Error).message)) || e).trim().slice(0, 150)); } try { await git(["branch", "-D", wt.branch], wt.top); } catch { /* the branch may not exist */ } }
  }
  // Settings > Accounts > Sign in (signIn: true): a terminal that runs the account's CLI's own sign-in command in that account's folder (terminals: source "login"), in the
  // home folder, with no first message. The person finishes the sign-in in its Terminal tab; Settings then reads which login the folder holds (v2/account-store.js).
  // (An ended sign-in chat is started again by Resume, src/terminals/index.ts resume: the page's "Sign in again" on it asks for that.)
  // An account whose last sign-in chat has ended gets its sign-in run again in that chat, so pressing Sign in more than once leaves one sign-in chat, not a pile of them.
  function opSignIn(m: Any) {
    const account = m.account ? String(m.account) : d.defaultAccount() || ""; if (!account || !d.creatable().includes(account)) throw bad("unknown account", "unknown_account");
    if (ACC.kindOf(account) === "api") throw bad("a provider added in Settings has no sign-in of its own: its key is its login", "bad_request");
    // One sign-in at a time per account: a second press (another tab, a reply that got lost) opens the one that is still running.
    const mine = (typeof terms.list === "function" ? (terms.list() as Any[]) : []).filter((x) => x && x.source === "login" && x.account === account);
    const open = mine.find((x) => x.live);
    if (open) { const w = d.watcherFor(open.id); d.update(w); return { type: "v2_term_created", terminal: JSON.parse(w.last), worktree: null }; }
    const at = (x: Any) => Number(x.lastActiveAt || x.createdAt || 0);
    const ended = typeof terms.resume === "function" ? mine.reduce((best: Any, x: Any) => (!best || at(x) >= at(best) ? x : best), null) : null;
    let t: Any;
    try { t = ended ? terms.resume(ended.id, { signIn: true }) : terms.create({ cwd: home, name: String(m.name || "Sign in: " + ACC.label(account)).slice(0, 60), account, permissionMode: "default", login: true }); }
    catch (e) { throw bad(String((e && (e as Error).message) || e).slice(0, 300), e && (e as Any).noRetry ? "bad_request" : "failed"); }
    log("terminal bridge: sign-in terminal " + t.id + " for the account " + account + (ended ? " (its earlier one, run again)" : ""));
    const w = d.watcherFor(t.id); d.update(w);
    return { type: "v2_term_created", terminal: JSON.parse(w.last), worktree: null };
  }
  // The permission mode a new chat starts in: the one asked for, unless it is a real mode this account cannot have (Auto on a Copilot, Codex, provider or routed account, Edits allowed on
  // Copilot or Codex): then "default", the mode the CLI really starts in, so the chip never says one thing and the terminal does another. A mode that is not a mode at all, and Bypass
  // that the host has not switched on, are still refused by the terminal itself (terminals create).
  function modeFor(asked: unknown, account: string): unknown {
    const mode = asked || "default";
    return typeof mode === "string" && (OPS.MODES as string[]).includes(mode) && !OPS.checkMode(mode, true, account).ok ? "default" : mode;
  }
  async function opCreate(m: Any) {
    if (m.signIn === true) return opSignIn(m);
    const account = m.account ? String(m.account) : d.defaultAccount() || ""; if (account && !d.creatable().includes(account)) throw bad("unknown account", "unknown_account");
    const text = typeof m.text === "string" ? m.text.slice(0, 100000) : "";
    const checked = images.checkedImages(m.images);                         // refused before anything (a worktree, a terminal) exists
    attached.resolve("new", m.files);                                       // New chat's uploads (bridge/files.ts): all there, or nothing is made
    const attach = Array.isArray(m.attach) ? m.attach.filter(A.validItem).slice(0, 200).map((i: Any) => ({ type: i.type, id: i.id, mode: i.mode })) : [];
    const mode = modeFor(m.permissionMode, account);
    let cwd = cwdFor(m), wt: Any = null, t: Any = null, files: string[] = [], fpaths: string[] = []; const project = projectOf(cwd);
    // The images go to disk first (named "new-..." as the terminal has no id yet): a disk failure then costs nothing but the files.
    files = images.saveImages("new", null, checked);
    try {
      if (m.worktree) { wt = await makeWorktree(cwd, m.worktree); cwd = wt.cwd; }
      // credHint: the project and this chat's own ticks, which are saved only once it has an id, so Library > Credentials can load what applies at its very first start
      try { t = terms.create({ cwd, name: m.name ? String(m.name).slice(0, 60) : m.project && m.project !== "~" ? String(m.project) : undefined, model: m.model, permissionMode: mode, account, source: "ui", credHint: { project, attach } }); }
      catch (e) { throw bad(String((e && (e as Error).message) || e).slice(0, 300), e && (e as Any).noRetry ? "bad_request" : "failed"); }
      log("terminal bridge: new " + t.id + " " + cwd + (wt ? " (worktree " + wt.branch + ")" : ""));
      // This chat's own ticks, always written (an empty list too): a terminal id that is reused after a removal must not inherit the old chat's ticks.
      if (attachments) { try { attachments.replaceScope("chat:" + t.id, attach); } catch (e) { throw bad("could not save the attachments: " + String((e && (e as Error).message) || e).slice(0, 200), "failed"); } }
      fpaths = attached.adopt(t.id, m.files);                               // last: the uploads move into the chat's own folder (all or nothing; a failure leaves them in New chat's)
      files = images.adoptImages(t.id, files);                              // and the "new-..." images take the chat's id (removed with the chat, src/terminals/imagesDir.ts)
    } catch (e) { await undoCreate({ t, wt, files }); throw e; }
    // The first message: what is attached in front, then the image paths, then the text (v2/attach-notes.js decides what goes in front and what the chat is recorded as told).
    const nc = notes.forNewChat(t, { project, text, files: [...files, ...fpaths] }), pre = nc.pre;
    const body = images.withImages(files, attached.withFiles(fpaths, text)), first = body && pre ? pre + "\n\n" + body : body;
    const say = (firstNote: Any) => { if (JSON.stringify(t.firstNote || null) !== JSON.stringify(firstNote)) { t.firstNote = firstNote; const w = d.watcherFor(t.id); if (w) d.update(w); } }, why = (e: Any) => String((e && e.message) || e).slice(0, 300);
    let held = false;      // once it was held back, a turn the person runs meanwhile does not use up the time a start gets
    const type = (): Promise<unknown> => terms.waitReady(t, held ? { timeoutMs: 24 * 3600e3 } : {}).then(() => terms.submit(t.id, first, { mid: "first" })).catch((e: Any) => { if (!e || (e.code !== "busy" && e.code !== "unseen")) throw e; held = true; say({ note: "Your first message waits. " + (e.code === "unseen" ? "Byx cannot find the input box in the Terminal tab. The message is sent by itself once the box is there again." : why(e)), text }); return new Promise((r) => setTimeout(r, 500)).then(type); });      // busy: a question opened first; it waits for the answer
    if (first.trim()) serial(t.id, type).then(() => say(null)).catch((e) => { nc.failed(); say({ note: "Your first message was not sent. " + why(e), text }); log("terminal bridge: " + t.id + ": first message not sent: " + String((e && e.message) || e).slice(0, 200)); });
    const w = d.watcherFor(t.id); d.update(w);
    if (d.afterStart) { try { d.afterStart(t, w, String(mode)); } catch (e) { log("terminal bridge: " + t.id + ": mode read after start: " + String((e && (e as Error).message) || e).slice(0, 120)); } }
    return { type: "v2_term_created", terminal: JSON.parse(w.last), worktree: wt ? { branch: wt.branch, dir: wt.dir } : null };
  }
  // "Continue in Claude Code" on an earlier chat (earlier-history.js): a NEW terminal that starts with a hand-off note built from the last turns of the old chat.
  // The folder is the chat's own only when cwdFor accepts it (home, or inside a project Byx lists, and it still exists); otherwise the home folder, and the note says so.
  // The account is the one asked for, else the chat's last account when it is creatable and signed in, else the usual default. Answers like a create (v2_term_created).
  async function opContinue(m: Any) {
    if (!earlierHistory) throw bad("earlier chats are not available on this server");
    const r = await earlierHistory.read(String(m.earlierId == null ? "" : m.earlierId), { messages: HANDOFF_READ });
    if (!r.ok) throw bad(r.error || "no such earlier chat", r.code === "bad_id" ? "bad_request" : "failed");
    const chat = r.chat;
    let cwd = "", fellBack = false;
    try { cwd = cwdFor({ cwd: chat.cwd }); if (!dirExists(cwd)) throw new Error("gone"); } catch { cwd = home; fellBack = true; }
    if (!cwd) throw bad("there is no folder to start the terminal in", "failed");
    let account = m.account ? String(m.account) : "";
    if (!account && chat.account && d.creatable().includes(chat.account)) { const rows = await d.accountRows(); const row = rows.find((x) => x && x.name === chat.account); if (!row || row.loggedIn !== false) account = chat.account; }
    const text = earlierHandoffText(chat, { n: HANDOFF_TURNS, fellBack });
    const out = await opCreate({ cwd, account, name: String(chat.name || "Earlier chat").slice(0, 60), text, permissionMode: "default" });
    return { ...out, handoff: { from: chat.id, turns: HANDOFF_TURNS, folderFellBack: fellBack, cwd: chat.cwd || "" } };
  }
  // "Continue here in a new chat" on a synced record (v2/synced.js readChat): a NEW chat on this Server that starts with a note of the record's last turns. The record ran on
  // another device, and its folder is whatever that device wrote: never used here (a device must not pick where a Server terminal starts). Always the home folder; the note
  // names the device's folder as text only. Pressed by the person, never by itself.
  async function opContinueSynced(m: Any) {
    if (!synced) throw bad("synced records are not available on this server");
    const r = synced.read(String(m.deviceId || ""), String(m.cli || ""), String(m.sid || ""), { messages: HANDOFF_READ });
    if (!r.ok) throw bad(r.error || "no such synced record", r.code === "bad_request" ? "bad_request" : "failed");
    const chat = r.chat;
    // the record's folder when this Server has it and the folder rule lets it in (home, or inside a project Byx lists); else the home folder, and the note says so
    let cwd = "", fellBack = false;
    try { if (!chat.cwd) throw new Error("none"); cwd = cwdFor({ cwd: chat.cwd }); if (!dirExists(cwd)) throw new Error("gone"); } catch { cwd = home; fellBack = true; }
    if (!cwd) throw bad("there is no folder to start the terminal in", "failed");
    const account = m.account ? String(m.account) : d.defaultAccount() || "";
    const text = syncedHandoffText(chat, { n: HANDOFF_TURNS, fellBack });
    const out = await opCreate({ cwd, account, name: String(chat.name || chat.title || "Synced chat").slice(0, 60), text, permissionMode: "default" });
    return { ...out, handoff: { from: chat.deviceId + "/" + chat.cli + "/" + chat.sid, turns: HANDOFF_TURNS, folderFellBack: fellBack, cwd: chat.cwd || "" } };
  }
  // "Carry on in a new chat" from a chat of this console (any tool): a NEW terminal, on the account asked for (default: the same one), that starts with a note made from the
  // old chat's last turns and its newest compaction summary. Only when a person presses it; nothing watches a limit or moves work by itself. The old chat is not touched.
  const toolOf = (account: string) => (ACC.isCodex(account) ? "OpenAI Codex" : ACC.isCopilot(account) ? "GitHub Copilot" : "Claude");
  async function opCarryOn(m: Any) {
    const { t, w } = d.need(m.id), info = terms.info(t);
    let cwd = "", fellBack = false;
    try { cwd = cwdFor({ cwd: info.cwd }); if (!dirExists(cwd)) throw new Error("gone"); } catch { cwd = home; fellBack = true; }
    if (!cwd) throw bad("there is no folder to start the terminal in", "failed");
    const account = m.account ? String(m.account) : info.account || d.defaultAccount() || "";
    const items = d.snapshotOf(w, 300).items;
    const text = carryOnText({ name: info.name, cwd: info.cwd, fellBack, from: { tool: toolOf(info.account), account: info.account || "" }, to: { tool: toolOf(account), account }, items: items as never[] }, { n: HANDOFF_TURNS });
    const out = await opCreate({ cwd, account, name: String((info.name || "Chat") + " (carried on)").slice(0, 60), text, permissionMode: "default" });
    return { ...out, handoff: { from: t.id, turns: HANDOFF_TURNS, folderFellBack: fellBack, cwd: info.cwd || "", compacted: items.some((i) => i && i.type === "compact") } };
  }
  // The same request id for the same earlier chat (or the same chat carried on) starts ONE terminal: a retry (a lost answer, a second click, a reconnect) gets the first answer back.
  // A request that failed is forgotten at once, so trying again works. Entries live five minutes.
  const continuing = new Map<string, { at: number; p: Promise<unknown> }>();      // "<earlier chat id>|<request id>" (or "chat:<id>|<request id>") -> { at, p }
  function once(k: string, run: () => Promise<unknown>) {
    const t = now();
    for (const [kk, v] of continuing) if (t - v.at > 300000) continuing.delete(kk);
    const hit = continuing.get(k); if (hit) return hit.p;
    const p = run(); continuing.set(k, { at: t, p }); p.catch(() => continuing.delete(k));
    return p;
  }
  function carryOnce(m: Any) { if (m.rid == null || m.rid === "") return opCarryOn(m); return once("chat:" + String(m.id) + "|" + String(m.rid).slice(0, 80), () => opCarryOn(m)); }
  function continueOnce(m: Any) { if (m.rid == null || m.rid === "") return opContinue(m); return once(String(m.earlierId) + "|" + String(m.rid).slice(0, 80), () => opContinue(m)); }
  function syncedOnce(m: Any) { const k = "synced:" + String(m.deviceId) + "/" + String(m.cli) + "/" + String(m.sid); if (m.rid == null || m.rid === "") return opContinueSynced(m); return once(k + "|" + String(m.rid).slice(0, 80), () => opContinueSynced(m)); }
  return { cwdFor, opCreate, opContinue, opCarryOn, carryOnce, continueOnce, opContinueSynced, syncedOnce };
}
