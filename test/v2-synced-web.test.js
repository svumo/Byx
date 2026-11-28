// The pure side of "Synced from devices" (web/src/lib/syncedChats.js, parseRoute): the server's list cleaned, the route id of a record, the words Fleet uses.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");

const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
const SID = "0b0e6c2a-1111-4222-8333-444455556666";

test("cleanSynced keeps well-formed devices and records (newest first, each named by its device); a missing answer is empty", async () => {
  const { cleanSynced } = await lib("syncedChats.js");
  const j = { ok: true, devices: [{ id: "devAAAAAAAA", name: "Laptop", paired: true, used: 10, limit: 100, records: 2 }, { id: "devBBBBBBBB", name: "", paired: false }, null, { name: "no id" }],
    records: [{ deviceId: "devAAAAAAAA", cli: "claude", sid: SID, name: "old", lastActiveAt: 5 }, { deviceId: "devAAAAAAAA", cli: "codex", sid: SID, title: "new", lastActiveAt: 9 }, { deviceId: "devZZZZZZZZ", cli: "claude", sid: SID }, { deviceId: "devAAAAAAAA", cli: "bash", sid: SID }] };
  const c = cleanSynced(j);
  assert.deepEqual(c.devices.map((d) => [d.id, d.name, d.paired]), [["devAAAAAAAA", "Laptop", true], ["devBBBBBBBB", "Unknown device", false]]);
  assert.deepEqual(c.records.map((r) => [r.cli, r.deviceName, r.title || r.name]), [["codex", "Laptop", "new"], ["claude", "Laptop", "old"]], "unknown devices and CLIs are dropped");
  assert.deepEqual(cleanSynced(null), { devices: [], records: [] }); assert.deepEqual(cleanSynced({ ok: false }), { devices: [], records: [] });
  assert.equal(c.accept, undefined, "no switch in the answer (a desktop profile): none shown");
  assert.deepEqual(cleanSynced({ ok: true, accept: { on: false, env: true } }).accept, { on: false, env: true });
  assert.deepEqual(cleanSynced({ ok: true, accept: {} }).accept, { on: true, env: false }, "on unless the Server says off");
});

test("a record's route: #/synced/<device>~<cli>~<sid>, parsed back by parseRoute and parseSyncedId; anything else is not a record", async () => {
  const { syncedHash, syncedId, parseSyncedId, SYNCED_ROUTE } = await lib("syncedChats.js");
  const { parseRoute } = await lib("group.js");
  const r = { deviceId: "devAAAAAAAA", cli: "claude", sid: SID };
  assert.equal(SYNCED_ROUTE, "synced"); assert.equal(syncedHash(r), "#/synced/" + encodeURIComponent("devAAAAAAAA~claude~" + SID));
  const route = parseRoute(syncedHash(r)); assert.equal(route.dest, "synced"); assert.equal(route.id, syncedId(r));
  assert.deepEqual(parseSyncedId(route.id), r);
  for (const bad of ["", "x", "devAAAAAAAA~bash~" + SID, "dev~claude~" + SID, "devAAAAAAAA~claude~../../x", "a~b~c~d"]) assert.equal(parseSyncedId(bad), null, bad);
  assert.equal(parseRoute("#/synced/%E0%A4%A").id, null, "a bad escape: no record");
});

test("the words: titles, sizes, the CLI and a device's health", async () => {
  const { syncedTitle, sizeText, cliName, deviceHealth, recordsOf } = await lib("syncedChats.js");
  assert.equal(syncedTitle({ title: "T", name: "N" }), "T"); assert.equal(syncedTitle({ name: "", cwd: "C:\\src\\parser" }), "parser"); assert.equal(syncedTitle(null), "Synced chat");
  assert.equal(sizeText(0), "0 B"); assert.equal(sizeText(999), "999 B"); assert.equal(sizeText(1500), "1.5 kB"); assert.equal(sizeText(52428800), "52 MB"); assert.equal(sizeText(2147483648), "2.1 GB");
  assert.equal(cliName("copilot"), "GitHub Copilot"); assert.equal(cliName("x"), "Chat");
  assert.match(deviceHealth({ paired: false }), /removed/); assert.match(deviceHealth({ paired: true, used: 10, limit: 10 }), /Paused/); assert.match(deviceHealth({ paired: true, warn: true, used: 9, limit: 10 }), /80%/); assert.equal(deviceHealth({ paired: true, used: 1, limit: 10 }), "Syncing");
  assert.deepEqual(recordsOf([{ deviceId: "a" }, { deviceId: "b" }, { deviceId: "a", x: 1 }], "a"), [{ deviceId: "a" }, { deviceId: "a", x: 1 }]);
});

test("a synced picture's URL: only well-formed ids make one", async () => {
  const { syncedImageSrc } = await lib("syncedChats.js");
  const sha = "a".repeat(64);
  assert.equal(syncedImageSrc("devAAAAAAAA", sha), "/api/v2/synced/image?device=devAAAAAAAA&sha=" + sha);
  for (const [d, s] of [["devAAAAAAAA", "../x"], ["devAAAAAAAA", "A".repeat(64)], ["dev", sha], ["dev/../AAAAAA", sha], ["", ""]]) assert.equal(syncedImageSrc(d, s), "", d + " " + s);
});
