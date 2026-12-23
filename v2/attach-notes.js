"use strict";
// Attachments for a running chat. A new chat's ticks go in front of its first message; after that, every change reaches the conversation as a
// "[Byx note]" exactly once, the way an earlier chat gets it:
//   - with the person's next message (forSend puts the note in front: one paste, the right order), or
//   - when the turn is over (the Stop hook made the terminal idle): deliver() submits it by itself.
// What the chat knows is the `told` baseline (v2/term-attach.js); what is owed is the difference between it and what is on now.
// The baseline moves the moment a note is taken, so nothing is delivered twice, and moves back if the paste fails, so nothing is lost.
// Split out of v2/terminal-bridge.js: the bridge keeps the per-terminal paste queue and says (blocked) when a terminal is busy; this owns the rest.
//
//   const notes = createAttachNotes({ terms, attachments, told, bcast, log, now, projectOf, hasConversation, blocked, typingQuietMs, noteDelayMs });
//   notes.isChat(t) / chatTerms() / chats() / projectFor(t)      which terminals are chats and what project each belongs to
//   notes.attachmentsChanged(before, after) -> how many chats now owe a note
//   notes.pendingNotes()                                         the notes still waiting, for the page's chips (v2_sync)
//   notes.owes(id) / forget(ids) / seed()                        the set of terminals that may be owed a note
//   notes.deliver(t, status, { send, onSent })                   settled delivery (see below)
//   notes.forSend(t, text, body) -> { full, noted, sent(), failed() }   a message typed by the person: what goes in front of it
//   notes.forNewChat(t, { project, text, files }) -> { pre, failed() }   the first message of a new chat
//   notes.hold(id, ms) / handedOff(from, to)                     keep notes out for a while / carry the ticks of an old terminal over to its hand-off terminal
//   notes.credentialsChanged() -> how many chats now owe a note    an entry of Library > Credentials was edited (its ticks did not change, its reference did)
// Credentials (credentials.js): credentialNote(names) is the short note for the credentials that apply (names, references, the read command, the rule; never a value).
// It goes after the preamble of a first message, and after a change note whenever what it says changed; the record keeps a short hash of the last one told (cv).
const crypto = require("crypto");
const A = require("./attachments");

const NOTE_RETRY_MS = 5000, MAX_NOTE_FAILS = 3, COMMAND_HOLD_MS = 60000, QUIET_MS = 90000;
const sameKeys = (a, b) => a.length === b.length && a.every((k, i) => k === b[i]);

function createAttachNotes({ terms, attachments = null, told, bcast = () => {}, log = () => {}, now = Date.now, projectOf = () => null, hasConversation = () => false, blocked = () => false, typingQuietMs = 8000, noteDelayMs = 1500, credentialNote = null }) {
  const needTurn = new Set();           // hand-off terminals: no settled note until their first turn has finished
  const NS = new Map();                 // terminal id -> { at: the chip's key (one per batch of changes), fails, retryAt, holdUntil }
  const owed = new Set();               // terminals that may be owed a note (a change was made, or the server just started); checked on every update
  const nstate = (id) => { let s = NS.get(id); if (!s) { s = { at: 0, fails: 0, retryAt: 0, holdUntil: 0 }; NS.set(id, s); } return s; };
  const isChat = (t) => !!t && t.source !== "login" && t.source !== "workflow";    // a sign-in terminal and a terminal a program runs a step in are not chats
  const chatTerms = () => terms.list().filter(isChat).map((i) => terms.get(i.id)).filter(Boolean);
  const noteMessage = A.noteMessage;                                 // one wording for earlier chats and terminals (v2/attachments.js)
  // A chat's project is fixed when it is made (a worktree's folder is not inside the project) and kept in its record, even before it has been told anything.
  const projectFor = (t) => { const r = told.get(t.id); return r ? r.project : projectOf(t.cwd); };
  const toldRec = (id) => { const r = told.get(id); return r && !r.fresh ? r : null; };          // a "fresh" record only remembers the project: nothing has been said to the chat yet
  const viewOfTerm = (t, rec) => ({ project: rec ? rec.project : projectOf(t.cwd), chats: [t.id] });
  const effectiveKeys = (t, rec) => [...A.effectiveSet(attachments.get(), viewOfTerm(t, rec))];
  // ---- credentials: the note for the credential keys in a set, and a short hash of it ("" when none apply)
  const credText = (keys) => { if (typeof credentialNote !== "function") return ""; try { return String(credentialNote(keys.filter((k) => k.startsWith("credential\0")).map((k) => k.slice(11))) || ""); } catch (e) { log("terminal bridge: credential note: " + String((e && e.message) || e).slice(0, 160)); return ""; } };
  const fp = (text) => (text ? crypto.createHash("sha256").update(text).digest("hex").slice(0, 16) : "");
  const withCv = (rec, keys) => { const cv = fp(credText(keys)); return cv ? { ...rec, cv } : rec; };
  const chip = (t, extra, at) => { const s = nstate(t.id); if (at) s.at = at; else if (!s.at) s.at = now(); bcast({ type: "attach_note", chat: t.id, file: null, at: s.at, ...extra }); };
  const dropChip = (t, at) => bcast({ type: "attach_note", chat: t.id, file: null, at, text: "", changes: [], pending: false, cancelled: true });
  function pendingOf(t) {                                            // { d, rec, keys, cred } when the chat is owed a note (cred: the credential note, when what it says changed)
    if (!attachments || !isChat(t)) return null;
    const rec = toldRec(t.id); if (!rec) return null;
    const keys = effectiveKeys(t, rec), ct = credText(keys), credChanged = fp(ct) !== (rec.cv || "");
    let d = A.diffNotes(new Set(rec.keys), new Set(keys));
    if (!d.text && credChanged) d = { changes: [{ op: "update", type: "credential", id: "list" }], text: "Updated the credentials this chat may use" };
    return d.text ? { d, rec, keys, cred: credChanged ? ct : "" } : null;
  }
  const msgOf = (tk) => noteMessage(tk.d) + (tk.cred ? "\n" + tk.cred : "");
  // The note is on its way: the baseline moves now, so a second caller finds nothing owed. The page is told "Claude told" only once the paste went through (delivered()).
  function takeNote(t) {
    const p = pendingOf(t); if (!p) return null;
    const keys = p.keys, s = nstate(t.id), at = s.at || now();
    told.set(t.id, withCv({ project: p.rec.project, keys }, keys));
    s.at = 0;                                                        // a tick made while this paste is in flight starts a new chip
    return { d: p.d, prev: p.rec, keys, at, cred: p.cred };
  }
  function delivered(t, tk) { bcast({ type: "attach_note", chat: t.id, file: null, at: tk.at, text: tk.d.text, changes: tk.d.changes, pending: false, delivered: true }); }
  function giveBack(t, tk) {                                         // it was not sent: owe it again (unless something else has already moved the baseline), and make the page say so
    const cur = told.get(t.id);
    if (cur && sameKeys(cur.keys, tk.keys)) told.set(t.id, tk.prev);
    const s = nstate(t.id), p = pendingOf(t);
    if (s.at && s.at !== tk.at) dropChip(t, tk.at);                  // a newer chip already carries everything that is owed
    if (p) { chip(t, { text: p.d.text, changes: p.d.changes, pending: true }, s.at || tk.at); owed.add(t.id); }
    else if (s.at) { dropChip(t, s.at); s.at = 0; } else dropChip(t, tk.at);
  }
  // A change was made in the Library or the picker (before/after = the whole attach data). -> how many chats now owe a note.
  function attachmentsChanged(before, after) {
    if (!attachments) return 0;
    let queued = 0;
    for (const t of chatTerms()) {
      let rec = toldRec(t.id);
      if (!rec) {
        if (!hasConversation(t)) continue;                           // nothing has been said yet: the first message carries everything that applies
        const project = projectFor(t);                               // a chat from before this feature: what was on before this change is what it is taken to know
        rec = { project, keys: [...A.effectiveSet(before, { project, chats: [t.id] })] }; told.set(t.id, rec);
      }
      const d = A.diffNotes(new Set(rec.keys), A.effectiveSet(after, viewOfTerm(t, rec))), s = nstate(t.id);
      if (!d.text) { if (s.at) { chip(t, { text: "", changes: [], pending: false, cancelled: true }); s.at = 0; } continue; }
      queued++; s.fails = 0; s.retryAt = 0; chip(t, { text: d.text, changes: d.changes, pending: true }); owed.add(t.id);
    }
    return queued;
  }
  // v2_sync: the notes still waiting, for the page's chips (the same `at` as the chip that is already there, so a later "told" replaces it)
  const pendingNotes = () => { const out = []; for (const t of chatTerms()) { const p = pendingOf(t); if (p) { const s = nstate(t.id); if (!s.at) s.at = now(); out.push({ chat: t.id, file: null, at: s.at, text: p.d.text, changes: p.d.changes, pending: true }); } } return out; };
  // The chats the attach model knows about besides the earlier ones (v2/index.js lists them next to the earlier sessions).
  const chats = () => chatTerms().map((t) => ({ id: t.id, file: null, cwd: t.cwd, project: projectFor(t), alive: true, tchat: true }));

  // Settled delivery: the terminal is idle (the turn is over), and nothing else is typing into it. Never into one that is working, waiting for an answer,
  // changing model or mode, or that the server is otherwise busy with; it waits and tries again on the next update.
  //   send(text) -> Promise   pastes the note (the bridge queues it behind anything else going into that terminal)
  //   onSent()                the note went in: the bridge starts the quiet period for that turn and looks at the terminal again
  function deliver(t, status, { send, onSent }) {
    const p = pendingOf(t); if (!p) { owed.delete(t.id); return; }
    const s = nstate(t.id);
    if (status !== "idle" || !t.p || !hasConversation(t)) return;       // the same test as "the chat has said something": a chat with a transcript but no counted turn (resumed, imported) gets its notes too
    if (needTurn.has(t.id)) { if ((t.turns || 0) < 1) return; needTurn.delete(t.id); }       // a hand-off terminal: its first message is still going in
    if (s.fails >= MAX_NOTE_FAILS || now() < s.retryAt || now() < s.holdUntil || now() - (t.idleSince || 0) < noteDelayMs) return;
    if (t.lastInputAt && now() - t.lastInputAt < typingQuietMs) return;        // the person is typing in the Terminal tab: never paste over a half-typed draft
    if (t.needsInput || t.changing || t.interruptedAt || blocked(t)) return;
    const tk = takeNote(t); if (!tk) return;
    send(msgOf(tk)).then(() => { s.fails = 0; delivered(t, tk); onSent(); },
      (e) => { s.retryAt = now() + NOTE_RETRY_MS; if (e && e.code === "busy") return giveBack(t, tk);      // a question or unsent text is in the way: it waits, that is no failure
        s.fails++; log("terminal bridge: " + t.id + ": attachment note not sent: " + String((e && e.message) || e).slice(0, 160)); giveBack(t, tk); });
  }

  // A message the person typed. What the chat is owed goes in front of it (one paste, so the order is right): a change since it was last told as a note, or,
  // for a chat created without a first message, everything attached as the preamble. A slash command is typed as it is and carries nothing.
  function forSend(t, text, body) {
    let full = body, tk = null, firstRec = false; const prevRec = told.get(t.id);
    if (attachments && isChat(t) && text.startsWith("/")) nstate(t.id).holdUntil = now() + COMMAND_HOLD_MS;     // a command (/compact ...) may keep the terminal busy without a turn: no note is typed in behind it
    if (attachments && isChat(t) && !text.startsWith("/")) {
      if (toldRec(t.id)) { tk = takeNote(t); if (tk) full = msgOf(tk) + "\n\n" + body; }
      else {
        const project = projectFor(t), view = { project, chats: [t.id] };
        let pre = ""; const fresh = !hasConversation(t);
        const keys = [...A.effectiveSet(attachments.get(), view)];
        if (fresh) { try { pre = [A.preamble(A.resolve(attachments.get(), view)), credText(keys)].filter(Boolean).join("\n"); } catch (e) { log("terminal bridge: attachments for " + t.id + ": " + e.message); } }
        told.set(t.id, fresh ? withCv({ project, keys }, keys) : { project, keys }); firstRec = fresh;
        if (pre) full = pre + "\n\n" + body;
      }
    }
    return {
      full, noted: !!tk,
      sent() { if (tk) delivered(t, tk); },                                                              // the paste went through
      failed() { if (tk) giveBack(t, tk); else if (firstRec) told.set(t.id, prevRec || null); },         // it did not: owe the note again / forget the record that was just made
    };
  }

  // The first message of a new chat: what is attached (this chat's own ticks, its project's, everywhere's) in front, then the image paths, then the text. With ticks but no
  // message the ticks stay saved and nothing is sent. What the chat is told is recorded, so a tick made later is delivered as a note. A chat with no first message has told nothing
  // yet: its record only keeps the project it was made in (a worktree's folder is not inside the project), and a terminal id that is reused starts clean.
  function forNewChat(t, { project, text, files }) {
    let pre = "", recorded = false;
    if (attachments) {
      const view = { project, chats: [t.id] };
      if (text.trim() || files.length) { try { pre = [A.preamble(A.resolve(attachments.get(), view)), credText([...A.effectiveSet(attachments.get(), view)])].filter(Boolean).join("\n"); } catch (e) { log("terminal bridge: attachments for " + t.id + ": " + e.message); } }
      try { if (text.trim() || files.length) { const keys = [...A.effectiveSet(attachments.get(), view)]; told.set(t.id, withCv({ project, keys }, keys)); recorded = true; } else told.set(t.id, { project, keys: [], fresh: true }); } catch (e) { log("terminal bridge: attachments for " + t.id + ": " + e.message); }
    }
    return { pre, failed() { if (recorded) told.set(t.id, { project, keys: [], fresh: true }); } };
  }

  // The hand-off made a NEW terminal id: its chat keeps the ticks of the old one, and is told what is attached after its first turn.
  function handedOff(from, to) {
    if (!attachments) return;
    try {
      const items = attachments.get()["chat:" + from];
      attachments.replaceScope("chat:" + to, items ? items.map((i) => ({ type: i.type, id: i.id, mode: i.mode })) : []);
      const rec = told.get(from), ot = terms.get(from);
      told.reset(to, rec ? rec.project : ot ? projectOf(ot.cwd) : null);
      owed.add(to); needTurn.add(to);
      // The page must learn the new chat has ticks (its panel would say "None attached" otherwise): the pending chip does that (the page re-reads the attach data on every note)
      const nt = terms.get(to), p = nt && pendingOf(nt); if (p) chip(nt, { text: p.d.text, changes: p.d.changes, pending: true });
    } catch (e) { log("terminal bridge: could not carry the attachments of " + from + " over to " + to + ": " + String((e && e.message) || e).slice(0, 160)); }
  }

  // An entry of Library > Credentials was edited or removed: every chat it applies to (and that has been told) owes the new note. -> how many
  function credentialsChanged() {
    let n = 0;
    for (const t of chatTerms()) { const p = pendingOf(t); if (!p) continue; const s = nstate(t.id); n++; s.fails = 0; s.retryAt = 0; chip(t, { text: p.d.text, changes: p.d.changes, pending: true }); owed.add(t.id); }
    return n;
  }
  const owes = (id) => owed.has(id);
  const hold = (id, ms) => { nstate(id).holdUntil = now() + ms; };                     // no note is typed in for a while (the carry-on prompt goes in right after a move)
  function forget(ids) { told.prune(ids); for (const id of [...owed]) if (!ids.has(id)) owed.delete(id); for (const id of [...NS.keys()]) if (!ids.has(id)) NS.delete(id); }     // a removed terminal takes its record with it
  function seed() { try { for (const t of chatTerms()) if (pendingOf(t)) owed.add(t.id); } catch (e) { log("terminal bridge: attachment notes: " + e.message); } }     // at start: a change made while the server was down

  return { isChat, chatTerms, chats, projectFor, attachmentsChanged, credentialsChanged, pendingNotes, owes, forget, seed, deliver, forSend, forNewChat, hold, handedOff, QUIET_MS };
}

module.exports = { createAttachNotes };
