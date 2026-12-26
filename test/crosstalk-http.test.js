// GET and POST /api/v2/crosstalk (v2/crosstalk.js) over a stand-in engine: refused fields, the Read only view, audit lines, and nothing started by a GET.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { Readable } = require("node:stream");
const { createRoutes } = require("../server/http-kit");
const { crosstalkRoutes } = require("../v2/crosstalk");

function rig() {
  const asked = [], audit = [];
  const view = () => ({ accounts: [{ id: "work", label: "work", state: "installed", version: "1.10.0", guard: { state: "off" } }], checkedAt: 5, folder: "/secret/folder" });
  const crosstalk = { view, check: async () => { asked.push("check"); return view(); }, start: (op, id) => {
      if (op === "update") throw Object.assign(new Error("Another Crosstalk change is still running."), { code: "busy" });
      asked.push(op + " " + id);
      return { seq: 7, done: Promise.resolve({ id, ok: false, error: "/secret/path went wrong" }) };
    }, guard: (id, on) => { asked.push("guard " + on); return { id, ok: true }; } };
  const table = createRoutes({ writeAllowed: () => true, deviceScope: (req) => req.headers["x-device"] || "" });
  crosstalkRoutes({ crosstalk, record: (e) => audit.push(e) })(table);
  const call = async (method, body, headers = {}) => {
    const res = { statusCode: 200, setHeader() {}, end(b) { this.body = JSON.parse(b); } };
    await table.handle(Object.assign(Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []), { method, headers }), res, new URL("/api/v2/crosstalk", "http://x"));
    return res;
  };
  return { asked, audit, call };
}

test("GET starts nothing, and a Read only device gets account names and states only", async () => {
  const r = rig();
  assert.equal((await r.call("GET")).body.folder, "/secret/folder");
  const ro = (await r.call("GET", null, { "x-device": "read" })).body;
  assert.deepEqual(ro, { ok: true, device: true, access: "read", accounts: [{ id: "work", label: "work", state: "installed" }] });
  assert.deepEqual(r.asked, []);
});

test("extra fields, unknown ops and unknown accounts are refused; a change leaves one audit line without paths or CLI text", async () => {
  const r = rig();
  for (const body of [{ op: "nope" }, { op: "check", id: "work" }, { op: "install", id: "other" }, { op: "install", id: "work", args: "-y" }, { op: "guard", id: "work", on: "yes" }]) assert.equal((await r.call("POST", body)).statusCode, 400, JSON.stringify(body));
  assert.deepEqual(r.asked, []);
  const started = await r.call("POST", { op: "install", id: "work" });
  assert.deepEqual([started.statusCode, started.body.started], [202, 7]);      // answered before the change ends
  const busy = await r.call("POST", { op: "update", id: "work" });
  assert.deepEqual([busy.statusCode, busy.body.code], [409, "busy"]);
  await r.call("POST", { op: "guard", id: "work", on: false });
  assert.deepEqual(r.audit.map((a) => a.res), ["fail", "ok"]);
  assert.ok(!JSON.stringify(r.audit).includes("secret"));
});
