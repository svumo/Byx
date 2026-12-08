// Sync's Server-side store (sync-store.js, spec 8): the append rule (offsets, retries, gaps, overlaps, generations), crash repair, the secret re-check on arrival,
// tombstones and "Sync again", quotas (record, device, all devices, disk) with their audit events, pictures by SHA-256, deletes, and the console's list. No server here:
// test/sync-http.test.js runs the same through server.js, the gate and a paired device.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), os = require("os"), path = require("path");
const { createSyncStore, createAcceptSwitch, limitsFrom, DEFAULTS } = require("../server/sync-store");
const { sha256 } = require("../server/sync-redact");

const DEV = "devAAAAAAAA", DEV2 = "devBBBBBBBB", SID = "0b0e6c2a-1111-4222-8333-444455556666", SID2 = "0b0e6c2a-1111-4222-8333-444455556667";
const INFO = { name: "Laptop", os: "windows" };
const line = (i, extra = {}) => JSON.stringify({ type: "user", uuid: "u" + i, message: { content: "hello " + i }, ...extra });
const chunk = (gen, from, lines, to) => ({ gen, from, to: to === undefined ? from + lines.join("\n").length + 1 : to, sha256: sha256(lines.join("\n")), lines });
function rig(t, o = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-sync-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const events = [], logs = [];
  const mk = (more = {}) => createSyncStore({ dir: path.join(dir, "sync"), onEvent: (e) => events.push(e), log: (s) => logs.push(s), diskFree: () => null, ...o, ...more });
  return { dir: path.join(dir, "sync"), s: mk(), mk, events, logs, part: (d = DEV, cli = "claude", sid = SID, p = "main") => path.join(dir, "sync", d, cli + "-" + sid, p + ".jsonl") };
}

test("append: from 0, then from where it ended; a retry is a 200 duplicate that writes nothing; a gap and an overlap are 409 offset with the committed offset", (t) => {
  const { s, part, events } = rig(t);
  const a = chunk(0, 0, [line(1), line(2)]), b = chunk(0, a.to, [line(3)]);
  const r1 = s.append(DEV, "claude", SID, "main", a, INFO); assert.deepEqual(r1, { ok: true, committed: a.to, gen: 0 });
  assert.deepEqual(s.append(DEV, "claude", SID, "main", a, INFO), { ok: true, committed: a.to, gen: 0, duplicate: true }, "a retry of the same chunk");
  assert.equal(fs.readFileSync(part(), "utf8"), line(1) + "\n" + line(2) + "\n", "written once");
  const gap = s.append(DEV, "claude", SID, "main", chunk(0, a.to + 5, [line(9)]), INFO); assert.equal(gap.status, 409); assert.equal(gap.code, "offset"); assert.equal(gap.committed, a.to);
  const over = s.append(DEV, "claude", SID, "main", chunk(0, a.to - 3, [line(9)]), INFO); assert.equal(over.code, "offset"); assert.equal(over.committed, a.to);
  assert.equal(s.append(DEV, "claude", SID, "main", b, INFO).committed, b.to);
  assert.equal(fs.readFileSync(part(), "utf8"), [1, 2, 3].map((i) => line(i)).join("\n") + "\n");
  assert.deepEqual(s.state(DEV).records, [{ cli: "claude", sid: SID, metaRev: null, parts: [{ part: "main", gen: 0, committed: b.to }] }]);
  assert.deepEqual(events.map((e) => e.action), ["started"], "one event when the device starts Sync, never one per chunk");
  const first = s.append(DEV, "claude", SID2, "main", chunk(0, 10, [line(1)]), INFO); assert.equal(first.code, "offset"); assert.equal(first.committed, 0, "a part starts at 0");
  assert.ok(s.append(DEV, "claude", SID, "sub-agent_1", chunk(0, 0, [line(5)]), INFO).ok, "a subagent part");
});

test("append: a resent range that matches what is stored is a 200 duplicate, even when it spans several stored chunks", (t) => {
  const { s, part } = rig(t);
  const a = chunk(0, 0, [line(1), line(2)]), b = chunk(0, a.to, [line(3)]), c = chunk(0, b.to, [line(4), line(5)]);
  for (const x of [a, b, c]) assert.ok(s.append(DEV, "claude", SID, "main", x, INFO).ok);
  const before = fs.readFileSync(part(), "utf8");
  assert.deepEqual(s.append(DEV, "claude", SID, "main", chunk(0, a.to, [line(3), line(4), line(5)], c.to), INFO), { ok: true, committed: c.to, gen: 0, duplicate: true }, "b and c as one chunk");
  assert.deepEqual(s.append(DEV, "claude", SID, "main", chunk(0, 0, [line(1), line(2), line(3)], b.to), INFO), { ok: true, committed: c.to, gen: 0, duplicate: true }, "a and b, below committed");
  assert.equal(fs.readFileSync(part(), "utf8"), before, "nothing written");
});

test("append: a resent range with other bytes is 409 offset with the committed offset, keeps the stored copy and is logged once", (t) => {
  const { s, logs, part } = rig(t);
  const a = chunk(0, 0, [line(1)]), b = chunk(0, a.to, [line(2)]); s.append(DEV, "claude", SID, "main", a, INFO); s.append(DEV, "claude", SID, "main", b, INFO);
  const changed = chunk(0, 0, [line(1, { extra: 1 })], a.to);
  const r = s.append(DEV, "claude", SID, "main", changed, INFO);
  assert.equal(r.status, 409); assert.equal(r.code, "offset"); assert.equal(r.committed, b.to); assert.equal(r.gen, 0);
  s.append(DEV, "claude", SID, "main", changed, INFO);
  assert.equal(logs.filter((l) => /does not match the stored one/.test(l)).length, 1, "logged once");
  assert.equal(s.append(DEV, "claude", SID, "main", chunk(0, 0, [line(1), line(2, { extra: 1 })], b.to), INFO).code, "offset", "the second stored chunk differs");
  assert.equal(s.append(DEV, "claude", SID, "main", chunk(0, 0, [line(1), line(2), line(9)], b.to), INFO).code, "offset", "more lines than the stored range holds");
  assert.equal(fs.readFileSync(part(), "utf8"), line(1) + "\n" + line(2) + "\n", "the stored copy is kept");});

test("append: a resent range that does not start on a stored chunk, or starts before the kept index, is 409 offset", (t) => {
  const { s } = rig(t);
  const a = chunk(0, 0, [line(1), line(2)]); s.append(DEV, "claude", SID, "main", a, INFO);
  const mid = s.append(DEV, "claude", SID, "main", chunk(0, 5, [line(2)], a.to), INFO); assert.equal(mid.code, "offset"); assert.equal(mid.committed, a.to);
  const inside = s.append(DEV, "claude", SID, "main", chunk(0, 0, [line(1)], 10), INFO); assert.equal(inside.code, "offset", "ends inside a stored chunk");
});

test("append: a cursor from before the chunk index still takes a retry of its last chunk as a duplicate", (t) => {
  const { s, part, mk } = rig(t);
  const a = chunk(0, 0, [line(1)]), b = chunk(0, a.to, [line(2), line(3)]); s.append(DEV, "claude", SID, "main", a, INFO); s.append(DEV, "claude", SID, "main", b, INFO);
  const cf = path.join(path.dirname(part()), "cursor.json"), c = JSON.parse(fs.readFileSync(cf, "utf8"));
  delete c.parts.main.chunks; c.parts.main.last = { from: b.from, to: b.to, sha256: b.sha256 }; fs.writeFileSync(cf, JSON.stringify(c));
  const s2 = mk();
  assert.equal(s2.append(DEV, "claude", SID, "main", b, INFO).duplicate, true);
  assert.equal(s2.append(DEV, "claude", SID, "main", chunk(0, b.from, [line(2), line(9)], b.to), INFO).code, "offset", "other bytes");
  assert.equal(s2.append(DEV, "claude", SID, "main", a, INFO).code, "offset", "older than what it remembers");
  assert.ok(s2.append(DEV, "claude", SID, "main", chunk(0, b.to, [line(4)]), INFO).ok, "and appends carry on, starting the index");
});

test("append: a partial overlap whose tail is only blank source lines writes nothing, so a full quota does not stop it", (t) => {
  const { s, part, mk } = rig(t);
  const a = chunk(0, 0, [line(1)]); s.append(DEV, "claude", SID, "main", a, INFO);
  const full = mk({ limits: { deviceBytes: fs.statSync(part()).size } });
  assert.equal(full.append(DEV, "claude", SID, "main", chunk(0, a.to, [line(2)]), INFO).code, "quota", "a real append is refused");
  assert.deepEqual(full.append(DEV, "claude", SID, "main", chunk(0, 0, [line(1)], a.to + 3), INFO), { ok: true, committed: a.to + 3, gen: 0 });
});

test("append: a partial overlap appends only the lines past committed; the size limit counts only those", (t) => {
  const { s, part, mk } = rig(t);
  const a = chunk(0, 0, [line(1), line(2)]), b = chunk(0, a.to, [line(3)]);
  s.append(DEV, "claude", SID, "main", a, INFO); s.append(DEV, "claude", SID, "main", b, INFO);
  const over = chunk(0, a.to, [line(3), line(4), line(5)], b.to + 40);
  assert.deepEqual(s.append(DEV, "claude", SID, "main", over, INFO), { ok: true, committed: b.to + 40, gen: 0 });
  assert.equal(fs.readFileSync(part(), "utf8"), [1, 2, 3, 4, 5].map((i) => line(i)).join("\n") + "\n", "line 3 once");
  assert.equal(s.quota(DEV).used, fs.statSync(part()).size);
  assert.deepEqual(s.append(DEV, "claude", SID, "main", over, INFO).duplicate, true, "the same chunk again is now a duplicate");
  assert.deepEqual(s.append(DEV, "claude", SID, "main", chunk(0, b.to, [line(4), line(5)], b.to + 40), INFO).duplicate, true, "the stored tail is a chunk of its own");
  // only blank source lines past committed: committed moves, nothing is written
  const len = fs.statSync(part()).size;
  assert.equal(s.append(DEV, "claude", SID, "main", chunk(0, b.to, [line(4), line(5)], b.to + 43), INFO).committed, b.to + 43);
  assert.equal(fs.statSync(part()).size, len);
  assert.ok(s.append(DEV, "claude", SID, "main", chunk(0, b.to + 43, [line(6)]), INFO).ok, "and carries on from there");
  // the record limit: a tail that does not fit is refused even though the whole chunk is mostly a duplicate
  const tight = mk({ limits: { recordBytes: fs.statSync(part()).size + 10 } });
  const c = JSON.parse(fs.readFileSync(path.join(path.dirname(part()), "cursor.json"), "utf8")).parts.main;
  const full = tight.append(DEV, "claude", SID, "main", chunk(0, b.to + 43, [line(6), line(7)], c.committed + 50), INFO);
  assert.equal(full.code, "record_full"); assert.equal(full.committed, c.committed);
});

test("append: only the newest INDEX_CHUNKS chunks are kept for the check; a resend from before them is 409 offset", (t) => {
  const { s, part } = rig(t);
  const { INDEX_CHUNKS } = require("../server/sync-store");
  let at = 0; const starts = [];
  for (let i = 0; i < INDEX_CHUNKS + 2; i++) { const x = chunk(0, at, [line(i)]); starts.push(at); assert.ok(s.append(DEV, "claude", SID, "main", x, INFO).ok); at = x.to; }
  const c = JSON.parse(fs.readFileSync(path.join(path.dirname(part()), "cursor.json"), "utf8")).parts.main;
  assert.equal(c.chunks.length, INDEX_CHUNKS);
  assert.equal(s.append(DEV, "claude", SID, "main", chunk(0, 0, [line(0)], starts[1]), INFO).code, "offset", "too old to check");
  assert.equal(s.append(DEV, "claude", SID, "main", chunk(0, starts[INDEX_CHUNKS + 1], [line(INDEX_CHUNKS + 1)], at), INFO).duplicate, true, "the newest still checks");
});

test("generations: an older gen is 409 stale_gen; a new gen starts from 0 only, the old text stays until the new one has caught up, then goes", (t) => {
  const { s, part } = rig(t);
  const a = chunk(1, 0, [line(1), line(2), line(3)]); s.append(DEV, "claude", SID, "main", a, INFO);
  const old = s.append(DEV, "claude", SID, "main", chunk(0, 0, [line(1)]), INFO); assert.equal(old.status, 409); assert.equal(old.code, "stale_gen"); assert.equal(old.gen, 1); assert.equal(old.committed, a.to);
  assert.equal(s.append(DEV, "claude", SID, "main", chunk(2, 5, [line(1)]), INFO).code, "offset", "a new generation starts from 0");
  const n1 = chunk(2, 0, [line(7)]); assert.equal(s.append(DEV, "claude", SID, "main", n1, INFO).gen, 2);
  const oldFile = part().replace(/main\.jsonl$/, "main.old.jsonl");
  assert.ok(fs.existsSync(oldFile), "the old generation is kept while the new one is shorter");
  assert.match(s.record(DEV, "claude", SID).text, /hello 3/, "and the reader shows it meanwhile");
  s.append(DEV, "claude", SID, "main", chunk(2, n1.to, [line(8), line(9)], a.to + 1), INFO);
  assert.ok(!fs.existsSync(oldFile), "dropped once the new one passed it"); assert.match(s.record(DEV, "claude", SID).text, /hello 9/);
  assert.equal(s.quota(DEV).used, fs.statSync(part()).size, "the space used follows");
});

test("crash repair at a new generation: a crash after the files moved keeps the old generation's text (the cursor was saved first)", (t) => {
  const { s, part, mk } = rig(t);
  const oldFile = part().replace(/main\.jsonl$/, "main.old.jsonl");
  s.append(DEV, "claude", SID, "main", chunk(1, 0, [line(1), line(2), line(3)]), INFO);
  s.append(DEV, "claude", SID, "main", chunk(2, 0, [line(4), line(6)]), INFO);            // gen 1 kept beside the new gen 2
  // a gen-3 chunk whose write died right after the files moved: gen 2 is now main.old.jsonl and the cursor says the part has not started
  fs.unlinkSync(oldFile); fs.renameSync(part(), oldFile);
  const cdir = path.dirname(part()), cf = path.join(cdir, "cursor.json"), c = JSON.parse(fs.readFileSync(cf, "utf8"));
  c.old.main = { gen: 2, committed: c.parts.main.committed, storedBytes: c.parts.main.storedBytes }; delete c.parts.main; fs.writeFileSync(cf, JSON.stringify(c));
  const s2 = mk();
  assert.equal(s2.append(DEV, "claude", SID, "main", chunk(2, 0, [line(4)]), INFO).code, "stale_gen", "the kept generation still counts as the newest");
  assert.ok(s2.append(DEV, "claude", SID, "main", chunk(3, 0, [line(5)]), INFO).ok, "the retry");
  assert.ok(fs.existsSync(oldFile)); assert.match(fs.readFileSync(oldFile, "utf8"), /hello 4/, "gen 2's text is still there");
  assert.equal(s2.quota(DEV).used, fs.statSync(part()).size + fs.statSync(oldFile).size);
});

test("crash repair: bytes past what cursor.json recorded (a write that died before its cursor) are cut off before the next append", (t) => {
  const { s, part, mk } = rig(t);
  const a = chunk(0, 0, [line(1)]); s.append(DEV, "claude", SID, "main", a, INFO);
  fs.appendFileSync(part(), "{\"type\":\"user\",\"half");      // the torn tail
  const s2 = mk();                                              // a restart
  assert.ok(s2.append(DEV, "claude", SID, "main", chunk(0, a.to, [line(2)]), INFO).ok);
  assert.equal(fs.readFileSync(part(), "utf8"), line(1) + "\n" + line(2) + "\n");
});

test("crash repair: a part file shorter than its cursor (lost bytes) cuts the cursor and its index back to the whole chunks still there; the next append is 409 offset there, logged once", (t) => {
  const { s, part, mk, logs } = rig(t);
  const a = chunk(0, 0, [line(1), line(2)]), b = chunk(0, a.to, [line(3)]), c = chunk(0, b.to, [line(4), line(5)]);
  for (const x of [a, b, c]) assert.ok(s.append(DEV, "claude", SID, "main", x, INFO).ok);
  const used = s.quota(DEV).used;
  const full = fs.readFileSync(part(), "utf8"), keep = [1, 2, 3, 4].map((i) => line(i)).join("\n") + "\n" + line(5).slice(0, 7);      // chunk c is half there
  fs.writeFileSync(part(), keep);
  const s2 = mk();
  const r = s2.append(DEV, "claude", SID, "main", chunk(0, c.to, [line(6)]), INFO);      // the Desktop carries on from where it was
  assert.equal(r.status, 409); assert.equal(r.code, "offset"); assert.equal(r.committed, b.to, "back to the end of the last whole stored chunk");
  assert.equal(fs.readFileSync(part(), "utf8"), [1, 2, 3].map((i) => line(i)).join("\n") + "\n", "only whole chunks are kept");
  assert.deepEqual(s2.state(DEV).records[0].parts, [{ part: "main", gen: 0, committed: b.to }]);
  assert.equal(s2.quota(DEV).used, Buffer.byteLength(fs.readFileSync(part(), "utf8")));
  assert.ok(used > s2.quota(DEV).used);
  assert.equal(logs.filter((l) => /shorter than its cursor/.test(l)).length, 1, "logged once");
  // the Desktop sends again from there: a resend of the kept range is still a duplicate, the rest goes in once
  assert.equal(s2.append(DEV, "claude", SID, "main", b, INFO).duplicate, true, "the index still holds the kept chunks");
  assert.ok(s2.append(DEV, "claude", SID, "main", c, INFO).ok);
  assert.equal(fs.readFileSync(part(), "utf8"), full);
  assert.equal(logs.filter((l) => /shorter than its cursor/.test(l)).length, 1);
});

test("crash repair: found on a read too (state, the console's record); lines from before the index, or a lost file, start the part again from 0", (t) => {
  const { s, part, mk, logs } = rig(t);
  const a = chunk(0, 0, [line(1)]), b = chunk(0, a.to, [line(2)]);
  for (const x of [a, b]) assert.ok(s.append(DEV, "claude", SID, "main", x, INFO).ok);
  fs.writeFileSync(part(), line(1) + "\n" + line(2).slice(0, 4));
  assert.deepEqual(mk().state(DEV).records[0].parts, [{ part: "main", gen: 0, committed: a.to }], "the Desktop's state call sees the corrected offset");
  // a cursor from before the index (no chunks kept) cannot place its lines: from 0
  const cf = path.join(path.dirname(part()), "cursor.json"), cur = JSON.parse(fs.readFileSync(cf, "utf8"));
  delete cur.parts.main.chunks; fs.writeFileSync(cf, JSON.stringify(cur)); fs.writeFileSync(part(), "");
  const s3 = mk(), rec = s3.record(DEV, "claude", SID);
  assert.ok(rec.ok); assert.equal(rec.text, "");
  assert.deepEqual(s3.state(DEV).records[0].parts, [{ part: "main", gen: 0, committed: 0 }]);
  const again = s3.append(DEV, "claude", SID, "main", b, INFO); assert.equal(again.code, "offset"); assert.equal(again.committed, 0);
  assert.ok(s3.append(DEV, "claude", SID, "main", a, INFO).ok); assert.ok(s3.append(DEV, "claude", SID, "main", b, INFO).ok);
  assert.equal(fs.readFileSync(part(), "utf8"), line(1) + "\n" + line(2) + "\n");
  // a damaged chunk index places nothing (and throws nothing): from 0
  const c2 = JSON.parse(fs.readFileSync(cf, "utf8")); c2.parts.main.chunks = [null, ...c2.parts.main.chunks]; fs.writeFileSync(cf, JSON.stringify(c2)); fs.writeFileSync(part(), line(1) + "\n");
  assert.deepEqual(mk().state(DEV).records[0].parts, [{ part: "main", gen: 0, committed: 0 }]);
  assert.equal(fs.readFileSync(part(), "utf8"), "");
  assert.ok(s3.append(DEV, "claude", SID, "main", a, INFO).ok); assert.ok(s3.append(DEV, "claude", SID, "main", b, INFO).ok);
  // the file gone altogether: the same, from 0
  fs.rmSync(part());
  const s4 = mk(); assert.equal(s4.append(DEV, "claude", SID, "main", chunk(0, b.to, [line(3)]), INFO).committed, 0);
  assert.equal(s4.quota(DEV).used, 0);
  assert.ok(logs.filter((l) => /shorter than its cursor/.test(l)).length >= 1);
});

test("refused before anything is written: bad ids (no paths, one spelling), a bad hash, lines that are not one JSON object, an oversize line; never a path from the client", (t) => {
  const { s, dir } = rig(t);
  const ok = chunk(0, 0, [line(1)]);
  for (const [d, cli, sid, p] of [[DEV, "bash", SID, "main"], [DEV, "claude", SID.toUpperCase(), "main"], [DEV, "claude", "../../etc", "main"], [DEV, "claude", SID, "../x"], [DEV, "claude", SID, "sub-"], ["../x", "claude", SID, "main"], ["short", "claude", SID, "main"], [DEV, "claude", SID, "Main"]]) {
    const r = s.append(d, cli, sid, p, ok, INFO); assert.equal(r.status, 400, [d, cli, sid, p].join(" ")); assert.equal(r.code, "bad_request");
  }
  assert.equal(s.append(DEV, "claude", SID, "main", { ...ok, sha256: "0".repeat(64) }, INFO).code, "bad_hash");
  for (const bad of [{ ...ok, gen: -1 }, { ...ok, to: 0 }, { ...ok, from: 1.5 }, { ...ok, lines: [] }, { ...ok, lines: [1] }, null]) assert.equal(s.append(DEV, "claude", SID, "main", bad, INFO).code, "bad_request", JSON.stringify(bad));
  assert.equal(s.append(DEV, "claude", SID, "main", chunk(0, 0, ["not json"]), INFO).code, "bad_line");
  assert.equal(s.append(DEV, "claude", SID, "main", chunk(0, 0, ["{\"a\":1}\n{\"b\":2}"]), INFO).code, "bad_line", "one line is one line");
  const huge = s.append(DEV, "claude", SID, "main", chunk(0, 0, [JSON.stringify({ t: "x".repeat(600 * 1024) })]), INFO); assert.equal(huge.status, 413); assert.equal(huge.code, "line_too_large");
  assert.ok(!fs.existsSync(dir) || !fs.readdirSync(dir).length, "nothing was made for any of them");
});

test("the secret rules again on arrival: a line an older Desktop did not clean is stored redacted, and the catch is an audit event (no secret in it)", (t) => {
  const { s, part, events } = rig(t);
  const secret = "ghp_" + "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7aB3dE6gH9";
  const r = s.append(DEV, "claude", SID, "main", chunk(0, 0, [line(1, { out: "token " + secret })]), INFO);
  assert.equal(r.ok, true); assert.equal(r.redacted, 1);
  const stored = fs.readFileSync(part(), "utf8"); assert.ok(!stored.includes(secret)); assert.match(stored, /\[redacted: github\]/);
  const ev = events.find((e) => e.action === "redacted"); assert.ok(ev); assert.equal(ev.count, 1); assert.ok(!JSON.stringify(events).includes(secret));
});

test("meta.json: a higher metaRev wins, an equal one changes nothing, a lower one is 409 stale_meta; only known fields, clipped and redacted", (t) => {
  const { s, dir, events } = rig(t);
  assert.equal(s.putMeta(DEV, "claude", SID, { name: "x" }, INFO).code, "bad_request", "metaRev is needed");
  assert.equal(s.putMeta(DEV, "claude", SID, { metaRev: 1, recordSchema: 2 }, INFO).code, "bad_request");
  assert.deepEqual(s.putMeta(DEV, "claude", SID, { metaRev: 2, name: "Fix it", cwd: "C:\\src\\app", turns: 3, ended: false, pid: 99, env: { A: 1 }, title: "x".repeat(500), model: "export API_KEY=" + "aB3dE6gH9jK2" }, INFO), { ok: true, metaRev: 2 });
  assert.equal(events.filter((e) => e.action === "redacted").pop().count, 1);
  const key = "sk-ant-" + "api03-" + "aB3dE6gH9jK2mN5pQ8sT1vW4yZ7aB3dE6gH9jK2";
  s.putMeta(DEV, "claude", SID2, { metaRev: 1, name: "a " + key, title: "b " + key }, INFO); assert.equal(events.filter((e) => e.action === "redacted").pop().count, 2, "a rule that hits in two fields counts twice");
  const m = JSON.parse(fs.readFileSync(path.join(dir, DEV, "claude-" + SID, "meta.json"), "utf8"));
  assert.equal(m.name, "Fix it"); assert.equal(m.turns, 3); assert.equal(m.pid, undefined); assert.equal(m.env, undefined); assert.equal(m.title.length, 200); assert.equal(m.model, "export API_KEY=[redacted: env-line]");
  assert.deepEqual(s.putMeta(DEV, "claude", SID, { metaRev: 2, name: "other" }, INFO), { ok: true, metaRev: 2, unchanged: true });
  const low = s.putMeta(DEV, "claude", SID, { metaRev: 1 }, INFO); assert.equal(low.status, 409); assert.equal(low.code, "stale_meta"); assert.equal(low.metaRev, 2);
  assert.equal(s.putMeta(DEV, "claude", SID, { metaRev: 3, name: "Renamed" }, INFO).metaRev, 3);
  assert.equal(s.state(DEV).records[0].metaRev, 3);
});

test("tombstones: a delete removes the files and refuses the record with 410 from then on; Sync again lifts it at the next generation; a CLI cleanup sends nothing", (t) => {
  const { s, dir, events } = rig(t);
  s.putMeta(DEV, "claude", SID, { metaRev: 1, name: "a" }, INFO); s.append(DEV, "claude", SID, "main", chunk(3, 0, [line(1)]), INFO);
  assert.ok(s.quota(DEV).used > 0);
  assert.deepEqual(s.remove(DEV, "claude", SID, { by: "me@example.com", device: "Laptop" }), { ok: true, deleted: true });
  assert.ok(!fs.existsSync(path.join(dir, DEV, "claude-" + SID))); assert.equal(s.quota(DEV).used, 0);
  const gone = s.append(DEV, "claude", SID, "main", chunk(3, 0, [line(1)]), INFO); assert.equal(gone.status, 410); assert.equal(gone.code, "tombstoned");
  assert.equal(s.putMeta(DEV, "claude", SID, { metaRev: 9 }, INFO).code, "tombstoned");
  assert.deepEqual(s.state(DEV).tombstoned, [{ cli: "claude", sid: SID, gen: 3 }]); assert.deepEqual(s.state(DEV).records, []);
  assert.ok(events.some((e) => e.action === "deleted" && e.by === "me@example.com"));
  // Sync again (the Desktop's DELETE ?tombstone=clear): the record may come back, from 0, at a generation above the deleted one
  assert.deepEqual(s.remove(DEV, "claude", SID, { clear: true }), { ok: true, cleared: true, gen: 4 });
  assert.equal(s.append(DEV, "claude", SID, "main", chunk(3, 0, [line(1)]), INFO).code, "stale_gen", "an old chunk still in flight cannot bring the deleted text back");
  assert.ok(s.append(DEV, "claude", SID, "main", chunk(4, 0, [line(1)]), INFO).ok);
  assert.deepEqual(s.remove(DEV, "claude", SID2, { clear: true }), { ok: true, cleared: false }, "nothing to lift");
});

test("quotas: a record over its limit is 413 record_full; a device over its space, all devices over theirs, or a low disk is 507 with the reason; each is audited; 80 % warns", (t) => {
  const small = rig(t, { limits: { recordBytes: 300, deviceBytes: 850, totalBytes: 1100 } });
  const s = small.s, lots = (n, i0 = 0) => Array.from({ length: n }, (_, i) => line(i0 + i));
  const a = chunk(0, 0, lots(4)); assert.ok(s.append(DEV, "claude", SID, "main", a, INFO).ok);
  const full = s.append(DEV, "claude", SID, "main", chunk(0, a.to, lots(4, 10)), INFO); assert.equal(full.status, 413); assert.equal(full.code, "record_full"); assert.equal(full.committed, a.to, "what is there is kept");
  const ids = ["0b0e6c2a-1111-4222-8333-44445555aaa1", "0b0e6c2a-1111-4222-8333-44445555aaa2", "0b0e6c2a-1111-4222-8333-44445555aaa3"];
  for (const id of ids.slice(0, 2)) assert.ok(s.append(DEV, "claude", id, "main", chunk(0, 0, lots(4)), INFO).ok);
  assert.equal(s.quota(DEV).warn, true, "past 80 % of the device's space");
  const q = s.append(DEV, "claude", ids[2], "main", chunk(0, 0, lots(4)), INFO); assert.equal(q.status, 507); assert.equal(q.code, "quota"); assert.match(q.error, /paused/);
  assert.ok(s.append(DEV2, "codex", SID, "main", chunk(0, 0, lots(4)), INFO).ok);
  const tot = s.append(DEV2, "codex", SID2, "main", chunk(0, 0, lots(4)), INFO); assert.equal(tot.code, "quota_total");
  assert.deepEqual(small.events.filter((e) => e.action === "stopped").map((e) => e.why), ["record_full", "quota", "quota_total"]);
  const disk = rig(t, { diskFree: () => ({ free: 100 * 1024 * 1024, total: 1000 * 1024 * 1024 * 1024 }) }).s;
  const low = disk.append(DEV, "claude", SID, "main", chunk(0, 0, [line(1)]), INFO); assert.equal(low.status, 507); assert.equal(low.code, "disk_low");
  assert.deepEqual(limitsFrom({ BYX_SYNC_RECORD_MB: "1", BYX_SYNC_DEVICE_MB: "2.5", BYX_SYNC_TOTAL_MB: "x", BYX_SYNC_DISK_FLOOR_MB: "0" }), { recordBytes: 1048576, deviceBytes: 2621440, totalBytes: DEFAULTS.totalBytes, diskFloorBytes: 0, diskFloorPct: DEFAULTS.diskFloorPct });
  assert.equal(limitsFrom({ BYX_SYNC_DISK_FLOOR_PCT: "0" }).diskFloorPct, 0);
  assert.equal(DEFAULTS.recordBytes, 50 * 1048576); assert.equal(DEFAULTS.deviceBytes, 2048 * 1048576, "the spec's defaults: 50 MB a record, 2 GB a device");
});

test("pictures: content-addressed per device (one copy however many records name it), counted in the quota once, checked: hash, type, magic bytes, size", (t) => {
  const { s, dir } = rig(t, { limits: { deviceBytes: 400 } });
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(200, 1)]), h = sha256(png);
  assert.deepEqual(s.hasImage(DEV, h), { ok: true, have: false });
  assert.deepEqual(s.putImage(DEV, h, "image/png", png, INFO), { ok: true, stored: true });
  assert.deepEqual(s.putImage(DEV, h, "image/png", png, INFO), { ok: true, duplicate: true }, "the second record that names it costs nothing");
  assert.deepEqual(s.hasImage(DEV, h), { ok: true, have: true }); assert.equal(s.quota(DEV).used, png.length);
  assert.deepEqual(fs.readdirSync(path.join(dir, DEV, "images")), [h + ".png"]);
  assert.equal(s.putImage(DEV, "0".repeat(64), "image/png", png, INFO).code, "bad_hash");
  assert.equal(s.putImage(DEV, h, "image/svg+xml", png, INFO).code, "bad_image", "no svg (it can carry script)");
  const fakeJpg = Buffer.from("not a jpeg at all"); assert.equal(s.putImage(DEV, sha256(fakeJpg), "image/jpeg", fakeJpg, INFO).code, "bad_image");
  assert.equal(s.putImage(DEV, "../../x", "image/png", png, INFO).code, "bad_request");
  const png2 = Buffer.concat([png, Buffer.alloc(300, 2)]); assert.equal(s.putImage(DEV, sha256(png2), "image/png", png2, INFO).code, "quota", "pictures count in the device quota");
  assert.equal(s.image(DEV, h).type, "image/png");
});

test("delete a device's records: tombstoned while it is still paired, the whole folder when it was revoked; the space is given back; the list follows", (t) => {
  const { s, dir, events } = rig(t);
  for (const id of [SID, SID2]) { s.putMeta(DEV, "claude", id, { metaRev: 1, name: "r " + id.slice(-1), lastActiveAt: 5 }, INFO); s.append(DEV, "claude", id, "main", chunk(0, 0, [line(1)]), INFO); }
  s.append(DEV2, "copilot", SID, "main", chunk(0, 0, [line(1)]), { name: "Desk", os: "linux" });
  const l = s.list();
  assert.deepEqual(l.devices.map((d) => [d.id, d.name, d.records]).sort(), [[DEV, "Laptop", 2], [DEV2, "Desk", 1]]);
  assert.equal(l.records.length, 3); assert.ok(l.records.every((r) => r.bytes > 0 && r.syncedAt > 0));
  assert.deepEqual(s.removeDevice(DEV, { by: "you", keepTombstones: true }), { ok: true, records: 2 });
  assert.equal(s.append(DEV, "claude", SID, "main", chunk(0, 0, [line(1)]), INFO).code, "tombstoned", "a paired device's deleted records do not come back by themselves");
  assert.equal(s.quota(DEV).used, 0);
  assert.deepEqual(s.removeDevice(DEV2, { by: "you" }), { ok: true, records: 1 }); assert.ok(!fs.existsSync(path.join(dir, DEV2)), "a revoked device's folder goes whole");
  assert.deepEqual(s.list().devices.map((d) => [d.id, d.records]), [[DEV, 0]]);
  assert.deepEqual(events.filter((e) => e.action === "device_deleted").map((e) => e.records), [2, 1]);
});

test("the space used is counted again from the disk after a restart; the folder is owner-only", (t) => {
  const { s, mk, dir } = rig(t);
  s.append(DEV, "claude", SID, "main", chunk(0, 0, [line(1), line(2)]), INFO);
  const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(50, 1)]); s.putImage(DEV, sha256(png), "image/png", png, INFO);
  const used = s.quota(DEV).used; assert.ok(used > png.length);
  assert.equal(mk().quota(DEV).used, used);
  if (process.platform !== "win32") assert.equal(fs.statSync(dir).mode & 0o077, 0, "<data>/sync is owner-only");
});

test("delete a paired device's records after a crash mid-rotation: the tombstone takes the kept generation in old too, so an old chunk cannot bring the text back", (t) => {
  const { s, part, mk } = rig(t);
  s.append(DEV, "claude", SID, "main", chunk(1, 0, [line(1)]), INFO);
  s.append(DEV, "claude", SID, "main", chunk(4, 0, [line(2), line(3)]), INFO);
  // the files moved for a gen-5 chunk that never finished: gen 4 sits in old, the part has not started
  const oldFile = part().replace(/main\.jsonl$/, "main.old.jsonl"); try { fs.unlinkSync(oldFile); } catch {} fs.renameSync(part(), oldFile);
  const cf = path.join(path.dirname(part()), "cursor.json"), c = JSON.parse(fs.readFileSync(cf, "utf8"));
  c.old.main = { gen: 4, committed: c.parts.main.committed, storedBytes: c.parts.main.storedBytes }; delete c.parts.main; fs.writeFileSync(cf, JSON.stringify(c));
  const s2 = mk(); assert.equal(s2.removeDevice(DEV, { by: "you", keepTombstones: true }).ok, true);
  assert.equal(s2.state(DEV).tombstoned.find((x) => x.sid === SID).gen, 4, "the gen kept in old counts");
  assert.equal(s2.remove(DEV, "claude", SID, { clear: true }).gen, 5, "Sync again starts above it");
});

test("the Accept synced records switch: on by default, saved, audited when it changes; BYX_SYNC decides when set and the switch then refuses", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "byx-accept-")); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "sync", "accept.json"), events = [];
  const a = createAcceptSwitch({ file, onEvent: (e) => events.push(e) });
  assert.deepEqual(a.view(), { on: true, env: false });
  assert.deepEqual(a.set(false, "me@example.com"), { ok: true, on: false }); assert.equal(a.on(), false);
  assert.equal(createAcceptSwitch({ file }).on(), false, "kept across a restart");
  a.set(false); assert.equal(events.length, 1, "no line when nothing changed");
  assert.deepEqual(events[0], { type: "sync", action: "accept_off", by: "me@example.com", res: "ok" });
  a.set(true); assert.equal(createAcceptSwitch({ file }).on(), true); assert.equal(events[1].action, "accept_on");
  for (const [env, on] of [["0", false], ["off", false], ["1", true], ["on", true]]) {
    const e = createAcceptSwitch({ file, env }); assert.deepEqual(e.view(), { on, env: true }, env);
    const r = e.set(!on); assert.equal(r.ok, false); assert.equal(r.code, "env"); assert.equal(e.on(), on);
  }
  assert.equal(createAcceptSwitch({ file, env: "  " }).view().env, false, "an empty BYX_SYNC leaves it to the switch");
});

test("a damaged chunk index on a part that is not short: a resent range is 409 offset (never a TypeError), and the next append keeps only the good entries", (t) => {
  const { s, part, mk } = rig(t);
  const a = chunk(0, 0, [line(1)]), b = chunk(0, a.to, [line(2)]), c = chunk(0, b.to, [line(3)]);
  assert.ok(s.append(DEV, "claude", SID, "main", a, INFO).ok); assert.ok(s.append(DEV, "claude", SID, "main", b, INFO).ok);
  const cf = path.join(path.dirname(part()), "cursor.json"), cur = JSON.parse(fs.readFileSync(cf, "utf8"));
  cur.parts.main.chunks = [cur.parts.main.chunks[0], null, "x", { from: 1 }, cur.parts.main.chunks[1]]; fs.writeFileSync(cf, JSON.stringify(cur));
  const s2 = mk();
  const again = s2.append(DEV, "claude", SID, "main", b, INFO); assert.equal(again.status, 409); assert.equal(again.code, "offset"); assert.equal(again.committed, b.to);
  assert.ok(s2.append(DEV, "claude", SID, "main", c, INFO).ok, "an append from the committed offset still works");
  const kept = JSON.parse(fs.readFileSync(cf, "utf8")).parts.main.chunks;
  assert.ok(kept.every((e) => e && typeof e === "object" && Number.isSafeInteger(e.n)), JSON.stringify(kept));
  assert.equal(s2.append(DEV, "claude", SID, "main", c, INFO).duplicate, true, "a retry of the newest chunk matches again");
  assert.equal(fs.readFileSync(part(), "utf8"), [1, 2, 3].map((i) => line(i)).join("\n") + "\n");
});
