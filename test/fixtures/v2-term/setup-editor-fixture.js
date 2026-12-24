"use strict";
// BYX_FAKE_SETUP_EDITOR=1: a small store for looking at the Library's editor (web/src/ui/libraryEditor.js) and for its test (test/v2-library-editor-web.test.js).
// It answers what v2/setup-adopt.js answers for the editor, from memory: GET /api/v2/setup/adopt (items and history), GET /api/v2/setup/item, and POST
// /api/v2/setup/adopt with op save or undo. A save with base "STALE" is refused with 409 and current "NEW", as the memory fixture does: the agent "reviewer.md"
// opens with that base, so its first save shows the stale banner, and the next read is the newer version. Names are made up. Off by default.
const crypto = require("crypto");
const sha = (t) => crypto.createHash("sha256").update(t, "utf8").digest("hex").toUpperCase();

const SKILL = "---\nname: release-notes\ndescription: Writes the release notes from the merged PRs.\n---\n\n# Release notes\n\n1. List the pull requests merged since the last tag.\n2. Group them: Added, Changed, Fixed.\n3. One plain line each, the newest first. No names, no ticket numbers.\n\nA tag like <b>this</b> or <script>alert(1)</script> is text here, never markup.\n";
const FILES = {
  "skill:release-notes": { "SKILL.md": SKILL, "refs/style.md": "# Style\n\nShort lines. Say what changed for the person, not how.\n", "refs/example.md": "## 1.4.0\n\nAdded\n- Search in the Library.\n", "logo.png": null },
  "skill:grilling": { "SKILL.md": "---\nname: grilling\ndescription: Interviews you about a plan, one round at a time.\n---\n\nAsk one question at a time. Give your own answer next to it.\n" },
  "agent:reviewer.md": { "reviewer.md": "---\nname: reviewer\ndescription: Reads a diff and lists what could break.\n---\n\nRead the whole diff first. List what could break, the worst first.\n" },
  "agent:big.bin.md": { "big.bin.md": null },
  "command:git/review.md": { "review.md": "---\ndescription: Review the current diff.\n---\n\nReview the staged changes. Say what you would not merge, and why.\n" },
  "instructions:instructions": { "instructions.md": "# How to work here\n\n- Short answers.\n- Run the tests before you say done.\n" },
};
const NEWER = "---\nname: reviewer\ndescription: Reads a diff and lists what could break.\n---\n\nRead the whole diff first. List what could break, the worst first.\nA chat added this line while you were typing.\n";
const KIND = (id) => id.slice(0, id.indexOf(":")), NAME = (id) => id.slice(id.indexOf(":") + 1);
const first = (id) => (KIND(id) === "skill" ? "SKILL.md" : Object.keys(FILES[id])[0]);

function create(now = () => Date.now()) {
  const text = JSON.parse(JSON.stringify(FILES)), ops = [];
  let seq = 0, refused = false;      // refused: the reviewer's stale save was answered, so the newer version is what a read gives now
  const hashOf = (id, file) => (id === "agent:reviewer.md" && !ops.some((o) => o.item === id && o.status === "done") ? (refused ? "NEW" : "STALE") : sha(text[id][file]));
  const history = () => [...ops].reverse().map((o) => ({ op: o.op, type: "save", at: o.at, who: "you", what: o.what, items: [o.item], status: o.status, undoable: o.status === "done" && ops.filter((x) => x.item === o.item && x.status === "done").pop() === o, why: "" }));
  const view = () => ({ ok: true, store: { dir: "/home/you/.byx/shared", exists: true, git: true, head: "a1b2c3d", fixedByEnv: false },
    items: Object.keys(text).map((id) => ({ id, kind: KIND(id), name: NAME(id), files: Object.keys(text[id]).length, hash: sha(JSON.stringify(text[id])), variants: [], links: ["you", "work"], using: ["you", "work"].map((account) => ({ account, variant: NAME(id), folder: false })) })),
    history: history(), candidates: [], recovery: null });
  const bad = (status, error, code, extra) => ({ status, body: { ok: false, error, code, ...(extra || {}) } });
  function read(id, file) {
    if (!text[id]) return bad(404, "The store has no such item.", "missing");
    const f = file || first(id);
    if (!(f in text[id])) return bad(404, "The item has no such file.", "missing");
    const files = Object.keys(text[id]).sort().map((n) => ({ file: n, bytes: text[id][n] == null ? 48211 : Buffer.byteLength(text[id][n]), text: text[id][n] != null }));
    if (text[id][f] == null) return { status: 200, body: { ok: true, item: id, file: f, text: "", hash: "B1", files, editable: false } };
    return { status: 200, body: { ok: true, item: id, file: f, text: text[id][f], hash: hashOf(id, f), files, editable: true } };
  }
  function post(m) {
    if (m.op === "save") {
      const id = String(m.item || ""), f = String(m.file || "") || (text[id] ? first(id) : "");
      if (!text[id] || text[id][f] == null) return bad(404, "The store has no such item.", "missing");
      if (typeof m.text !== "string" || m.text.includes("\u0000")) return bad(400, "bad text", "bad");
      const current = hashOf(id, f);
      if (m.base === "STALE" && id === "agent:reviewer.md") { refused = true; text[id][f] = NEWER; return bad(409, "This changed since you opened it.", "stale", { current: "NEW" }); }
      if (String(m.base || "") !== current) return bad(409, "This changed since you opened it.", "stale", { current });
      let next = m.text.replace(/\r\n/g, "\n"); if (!next.endsWith("\n")) next += "\n";
      if (next === text[id][f] && current !== "NEW") return { status: 200, body: { ok: true, op: "", hash: current } };
      const op = { op: "op" + ++seq, at: now(), item: id, file: f, before: text[id][f], status: "done", what: "Edit " + KIND(id) + " " + NAME(id) + (KIND(id) === "skill" ? " (" + f + ")" : "") };
      text[id][f] = next; ops.push(op);
      return { status: 200, body: { ok: true, op: op.op, hash: sha(next) } };
    }
    if (m.op === "undo") {
      const o = ops.find((x) => x.op === m.id);
      if (!o) return bad(404, "No such change.", "missing");
      if (o.status !== "done") return bad(400, "That change cannot be undone.", "bad");
      text[o.item][o.file] = o.before; o.status = "undone";
      return { status: 200, body: { ok: true, undone: o.op, problems: [], store: view().store, history: history() } };
    }
    return bad(400, "bad op: must be adopt, adopt-all, pick, save, undo, use-store or recover", "bad");
  }
  return { view, read, post };
}

let one = null;
/** Answer the editor's routes; false when the request is not one of them (the fake server then answers as it always did). */
async function handle(req, res, u, json) {
  const p = u.pathname;
  if (p === "/fake/setup-editor/reset") { one = null; json(res, 200, { ok: true }); return true; }      // a driver starts each screen from the same store
  if (p !== "/api/v2/setup/adopt" && p !== "/api/v2/setup/item") return false;
  one = one || create(() => Number(process.env.BYX_FAKE_NOW) || Date.now());
  if (p === "/api/v2/setup/item") { const r = one.read(u.searchParams.get("item") || "", u.searchParams.get("file") || ""); json(res, r.status, r.body); return true; }
  if (req.method !== "POST") { json(res, 200, one.view()); return true; }
  let b = ""; for await (const ch of req) b += ch;
  let m = {}; try { m = JSON.parse(b || "{}") || {}; } catch { m = {}; }
  const r = one.post(m); json(res, r.status, r.body); return true;
}
module.exports = { handle, create };
