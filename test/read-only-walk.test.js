"use strict";
// Every GET a Read only paired device can ask for: the /api/v2/ table and server.js's own, on a server with a word planted in every place such a device must not see (helpers/read-only-walk.js).
// A route that sends one of them fails here without being named. A new RegExp route needs an example in EXAMPLES. The Files tab and the sockets: read-only-walk-files and -sockets.test.js.
const test = require("node:test"), assert = require("node:assert/strict");
const fs = require("fs"), path = require("path");
const { rig } = require("./helpers/v2-table");
const { walkRig, WORDS, HUB, NOTE, J, ROOT, sid } = require("./helpers/read-only-walk");

// a RegExp route -> paths of it (the Files tab: read-only-walk-files.test.js)
const EXAMPLES = [[/\\\/agents\$/, (ids) => ids.map((id) => "/api/v2/term/" + id + "/agents")], [/transcript/, (ids) => ids.map((id) => "/api/v2/term/" + id + "/transcript")], [/\\\/call\$/, (ids) => ids.map((id) => "/api/v2/term/" + id + "/call?call=none")], [/term-images/, () => ["/api/v2/term-images/t1-1700000000000-0a1b2c.png"]], [/earlier-chats/, () => ["/api/v2/earlier-chats/" + sid(1)]], [/files\|file\|changes\|diff/, () => []]];
const RUNS = ["r-aaaaaaaa", "r-bbbbbbbb", "r-cccccccc", "r-dddddddd", "r-eeeeeeee"];      // runs of a workflow (helpers/read-only-walk.js)
// an exact path is asked as it is and with each of these: every parameter a GET reads, with a value that finds something. A route takes what it knows and leaves the rest.
const queriesOf = (first) => { const all = "hub=" + HUB + "&file=" + NOTE + "&chat=t1&project=proj&item=zqserver&alias=x"; return ["", "project=proj", ...RUNS.map((id) => "id=" + id), all + "&q=zqsecond&type=skill&id=kept", all + "&q=zqhub&commit=" + first + "&type=agent&id=helper.md", all + "&type=command&id=go.md", all + "&type=mcp&id=group%3A%3Azqtool"]; };
// the words only the Files tab comes across
const FILES_ONLY = ["zqgone", "zqloginfile", "zqchromename", "zqchromefolder"], NOBODY = ["zqloadedvalue", "chromeProfile", "chromeAsk", "stoppedAt"];      // NOBODY: Full control does not get them from a Server either

test("every GET keeps to the short view for a Read only device; Full control gets the whole", { timeout: 170000 }, async (t) => {
  const { P, chats, as, auth, get, note, each, check } = await walkRig(t, { live: true });
  // ---- every GET: the table of v2/index.js, and server.js's own (its paths are literals in the source)
  const src = fs.readFileSync(path.join(ROOT, "server", "server.js"), "utf8").replace(/\/\/[^\n]*/g, ""), own = /const ROUTES = createRouter\(\[([\s\S]*?)\n\], \{/.exec(src)[1];
  const top = [...own.matchAll(/\{ (?:path|prefix|match): (?:"([^"]*)"|\/)/g)].map((m) => m[1]).filter((p) => p && p !== "/" && p !== "/api/v2/" && p !== "/api/local/running"); assert.ok(top.length > 8);
  const exact = [], other = [];
  for (const r of rig(t).v2.routes()) {
    if (r.method !== "GET") continue;
    if (typeof r.pattern === "string") { exact.push(r.pattern); continue; }
    const ex = EXAMPLES.find(([re]) => re.test(String(r.pattern))); assert.ok(ex, "add an example of " + r.pattern + " to EXAMPLES"); other.push(...ex[1](chats));
  }
  const asked = [...[...new Set([...top, ...exact])].flatMap((p) => queriesOf(P.first).map((q) => p + (q ? "?" + q : ""))), ...other];
  for (const k of ["read", "full"]) await each(asked, async (p) => { const r = await get(k, p); note(k, p.split("?")[0], r.body); assert.ok(r.status < 500, p + " " + r.status); });

  const logins = (await get("read", "/api/v2/logins")).json.accounts, of = (id) => logins.find((a) => a.id === id);
  assert.deepEqual([of("plain").sameAs, of("twin").sameAs, of("default").sameAs], [[{ id: "", label: "another account here" }], [{ id: "", label: "another account here" }], []], "that a login is held twice is said, not by whom");
  assert.deepEqual([of("routed").route.provider, (await get("read", "/api/v2/accounts")).json.accounts.find((a) => a.id === "routed").route.provider], ["Custom endpoint", "Custom endpoint"]);
  assert.deepEqual((await get("read", "/api/v2/shared")).json.mcp, { file: "", servers: [] }, "an older page prints the file");
  assert.equal((await as("read")("POST", "/api/v2/logins/chrome-browsers", { ...auth.read, ...J }, "{}")).status, 403, "starting the search for Chrome browsers is a change");
  for (const op of ["list", "save", "forget", "open"]) { const r = await as("read")("POST", "/api/v2/logins/chrome-profile", { ...auth.read, ...J }, JSON.stringify({ op, id: "plain" })); assert.deepEqual([r.status, r.json.code], [403, "read_only"], op); }
  for (const k of ["read", "full"]) assert.equal((await as(k)("POST", "/api/browser-agent/open_my_chrome", { ...auth[k], ...J, "x-byx-terminal": chats.at(-1) }, "{}")).status, 403, "a chat's own door, on this machine only");
  assert.equal((await get("read", "/api/v2/custom-providers")).json.providers[0].models.sonnet, "big-model");
  for (const p of ["/api/projects", "/api/projects/folders"]) { const [mine, whole] = [(await get("read", p)).json, (await get("full", p)).json]; assert.deepEqual([mine.projects.map((x) => x.name), whole.projects.map((x) => x.name).sort()], [["proj"], ["proj", "zqunder"]], p); assert.deepEqual(mine.projects[0], whole.projects.find((x) => x.name === "proj")); assert.deepEqual({ ...mine, projects: 0 }, { ...whole, projects: 0 }, p); }
  const [fewer, every] = [(await get("read", "/api/v2/flows")).json, (await get("full", "/api/v2/flows")).json], fine = (l) => l.filter((x) => x.name !== "zqflow"); assert.equal(every.runs.length, RUNS.length);
  assert.deepEqual([fewer.defs, fewer.runs], [fine(every.defs), fine(every.runs)], "workflows and runs elsewhere stay as they are"); assert.ok(fewer.runs.length === 1 && fewer.defs.some((d) => d.name === "fine"));
  for (const id of RUNS) { const r = await get("read", "/api/v2/flows/run?id=" + id); if (id === RUNS[0]) assert.deepEqual(r.json, (await get("full", "/api/v2/flows/run?id=" + id)).json); else assert.deepEqual([r.status, r.json.error], [404, "no such run"], id); }
  const [some, all] = [(await get("read", "/api/v2/settings")).json.settings, (await get("full", "/api/v2/settings")).json.settings], slash = P.proj.replace(/\\/g, "/");
  assert.deepEqual(some, { ...all, sidebar: { ...all.sidebar, order: [slash.toLowerCase()], collapsed: [slash.toLowerCase(), "project:elsewhere"], projectColors: [slash + "=#46d6c8"], archivedSkills: ["own"] } }); assert.equal(all.sidebar.order.length, 4);
  check("over HTTP", Object.keys(WORDS).filter((w) => !FILES_ONLY.includes(w) && !NOBODY.includes(w)));
});
