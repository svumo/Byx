// Linking Byx Desktop to a Server, the owner's polish round: the Server groups at the top of the Desktop's Chats, approving a link with a passkey as well as a
// code (stepup.js confirmPasskey, v2/security.js), the link request made obvious on the Web console (banner, Settings badge, a push), Approve always enabled
// (the code is checked on the server only), and the short Sync dialog with its details behind More. Neutral names only.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path");
const { EventEmitter } = require("events");
const { pathToFileURL } = require("url");
const dom = require("./helpers/mini-dom.js");
const gate = require("./helpers/private-gate.js");
const { createPasskeys } = require("../server/passkeys");
const { createStepUp } = require("../server/stepup");
const { createSecurity } = require("../v2/security");
const { createPush } = require("../v2/push");
const { SoftAuth } = require("./softauth");

const ROOT = path.join(__dirname, "..");
const lib = (f) => import(pathToFileURL(path.join(ROOT, "web", "src", f)).href);
const click = (n) => n.dispatchEvent(dom.makeEvent("click"));
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "linkp-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const CTX = { rpId: "box.example.ts.net", origins: ["https://box.example.ts.net:8443"] }, ORIGIN = CTX.origins[0], WHO = "me@example.com|box-a";

// ---- 2. a passkey approves a link: fresh, user-verified, bound to that one request
function keyRig(t, { ctx = CTX } = {}) {
  const dir = tmp(t); let clock = 1e12;
  const pk = createPasskeys({ file: path.join(dir, "pk.json"), now: () => clock });
  const step = createStepUp({ file: path.join(dir, "totp"), now: () => clock, passkeys: pk, identOf: () => ({ key: WHO, bind: WHO }), pkCtx: () => ctx });
  const a = new SoftAuth();
  const o = pk.registrationOptions(WHO, CTX); pk.register(WHO, a.create(o, ORIGIN), CTX); step.refresh();
  return { pk, step, a, req: { headers: {} }, adv: (ms) => { clock += ms; } };
}

test("stepup confirmPasskey: a user-verified assertion for this request approves once; another request's, a sign-in's, a replay or no user verification do not", (t) => {
  const r = keyRig(t);
  const o = r.step.confirmPasskeyOptions(r.req, "pair:req1"); assert.equal(o.ok, true); assert.equal(o.options.userVerification, "required");
  const resp = r.a.get(o.options, ORIGIN);
  assert.deepEqual(r.step.confirmPasskey(r.req, resp, "pair:req1"), { ok: true, name: "Passkey 1" });
  assert.equal(r.step.confirmPasskey(r.req, resp, "pair:req1").reason, "bad", "a challenge works once");
  const other = r.step.confirmPasskeyOptions(r.req, "pair:req2");
  assert.equal(r.step.confirmPasskey(r.req, r.a.get(other.options, ORIGIN), "pair:req1").reason, "bad", "made for another request: refused");
  const signIn = r.pk.authOptions(WHO, CTX);
  assert.equal(r.step.confirmPasskey(r.req, r.a.get(signIn, ORIGIN), "pair:req1").reason, "bad", "a sign-in challenge is not a confirmation");
  const noUv = new SoftAuth(); Object.assign(noUv, { credId: r.a.credId, pub: r.a.pub, priv: r.a.priv, count: r.a.count + 5, uv: false });
  assert.equal(r.step.confirmPasskey(r.req, noUv.get(r.step.confirmPasskeyOptions(r.req, "pair:req1").options, ORIGIN), "pair:req1").reason, "bad", "user verification is required");
  const late = r.step.confirmPasskeyOptions(r.req, "pair:req1"); r.adv(121000);
  assert.equal(r.step.confirmPasskey(r.req, r.a.get(late.options, ORIGIN), "pair:req1").reason, "bad", "a challenge runs out after two minutes");
});

test("stepup confirmPasskey: refusals share the code's lockout; no passkey or no https name says so", (t) => {
  const r = keyRig(t);
  for (let i = 0; i < 5; i++) assert.equal(r.step.confirmPasskey(r.req, { id: "x", response: { clientDataJSON: "e30", authenticatorData: "", signature: "" } }, "pair:q").reason, "bad");
  assert.equal(r.step.confirmPasskeyOptions(r.req, "pair:q").reason, "locked", "five refusals lock, as five wrong codes do");
  assert.ok(r.step.lockedFor(r.req) > 0);
  const noHttps = keyRig(t, { ctx: null });
  assert.equal(noHttps.step.confirmPasskeyOptions(noHttps.req, "pair:q").reason, "no_https");
  const dir = tmp(t), bare = createStepUp({ file: path.join(dir, "totp"), passkeys: createPasskeys({ file: path.join(dir, "pk.json") }), identOf: () => ({ key: WHO, bind: WHO }), pkCtx: () => CTX });
  assert.equal(bare.confirmPasskeyOptions({ headers: {} }, "pair:q").reason, "no_passkey");
  assert.equal(bare.confirmPasskey({ headers: {} }, {}, "pair:q").reason, "no_passkey");
});

// ---- the Security API: approve with a passkey, the link-requests list, the broadcast and the push
function secRig(t, { methods = { totp: false, passkey: true } } = {}) {
  const dir = tmp(t), seen = { purposes: [], bcast: [], push: [], approved: [] };
  const pending = [{ id: "req1", name: "Laptop", os: "windows", osName: "Windows", code: "4F7-K2Q", tailnetDevice: "box-b", createdAt: 1, expiresAt: Date.now() + 600000 }];
  const pairing = { isPending: (id) => pending.some((p) => p.id === id), pending: () => pending.slice(), list: () => [], max: 10, approve: (id) => { seen.approved.push(id); return { ok: true, device: { id: "d1" } }; }, deny: () => ({ ok: true }), revoke: () => ({ ok: true }) };
  const stepUp = { enabled: () => true, valid: () => true, methods: () => methods, confirm: () => ({ ok: false, reason: "no_totp" }),
    confirmPasskeyOptions: (req, purpose) => { seen.purposes.push(["options", purpose]); return { ok: true, options: { challenge: "c1", rpId: CTX.rpId, allowCredentials: [] } }; },
    confirmPasskey: (req, body, purpose) => { seen.purposes.push(["assert", purpose]); return body.id === "good" ? { ok: true, name: "Key" } : { ok: false, reason: "bad" }; } };
  const S = createSecurity({ dataDir: dir, stepUp, pairing, sendJson: (res, code, b) => { res.code = code; res.body = b; return res; }, needPost: (req, res) => { if (req.method !== "POST") { res.code = 405; return false; } return true; },
    readJson: (req) => new Promise((resolve) => { let b = ""; req.on("data", (d) => (b += d)); req.on("end", () => resolve(JSON.parse(b || "{}"))); }),
    loginOf: () => "me@example.com", bcast: (m) => seen.bcast.push(m), push: { notify: async (n) => { seen.push.push(n); return { sent: 1 }; } } });
  const call = (method, p, body) => new Promise((resolve) => { const req = new EventEmitter(); req.method = method; req.headers = { "x-byx": "1" }; req.destroy = () => {}; const res = { setHeader() {} }; Promise.resolve(S.handleApi(req, res, new URL(p, "http://x"))).then(() => resolve(res)); process.nextTick(() => { if (body !== undefined) req.emit("data", JSON.stringify(body)); req.emit("end"); }); });
  return { S, call, seen, pending };
}

test("approve with a passkey: options are minted for that request, the assertion approves it; a refused one is audited and nothing is paired", async (t) => {
  const r = secRig(t);
  const o = await r.call("POST", "/api/v2/security/devices/approve-options", { id: "req1" }); assert.equal(o.code, 200); assert.equal(o.body.challenge, "c1");
  assert.equal((await r.call("POST", "/api/v2/security/devices/approve-options", { id: "gone" })).code, 404, "a request that is not waiting gets no challenge");
  const bad = await r.call("POST", "/api/v2/security/devices/approve", { id: "req1", passkey: { id: "wrong", response: {} } });
  assert.equal(bad.code, 403); assert.equal(bad.body.code, "fresh_passkey_required"); assert.deepEqual(r.seen.approved, []);
  assert.ok(r.S.list().some((e) => e.what === "Pairing approval refused: passkey not accepted" && e.res === "blocked"));
  const ok = await r.call("POST", "/api/v2/security/devices/approve", { id: "req1", passkey: { id: "good", response: {} } });
  assert.equal(ok.code, 200); assert.deepEqual(r.seen.approved, ["req1"]);
  assert.deepEqual(r.seen.purposes, [["options", "pair:req1"], ["assert", "pair:req1"], ["assert", "pair:req1"]], "bound to that request");
  const noCode = await r.call("POST", "/api/v2/security/devices/approve", { id: "req1", code: "" });
  assert.equal(noCode.code, 403); assert.match(noCode.body.error, /or use a passkey/, "a passkey owner is told the passkey works too");
});

test("link requests: GET lists them without codes; a request is broadcast and pushed, an answer is broadcast only", async (t) => {
  const r = secRig(t);
  const g = await r.call("GET", "/api/v2/security/link-requests"); assert.equal(g.code, 200);
  assert.deepEqual(Object.keys(g.body.pending[0]).sort(), ["expiresAt", "id", "name", "os", "osName"], "no code: the banner never needs it");
  r.S.observeEvent({ type: "device", action: "requested", name: "Laptop", os: "windows", who: "me via box-b", res: "info" });
  await new Promise((res) => setImmediate(res));
  assert.equal(r.seen.bcast.length, 1); assert.equal(r.seen.bcast[0].type, "v2_link_requests"); assert.equal(r.seen.bcast[0].pending[0].name, "Laptop");
  assert.equal(r.seen.push.length, 1); const n = r.seen.push[0];
  assert.equal(n.kind, "link"); assert.match(n.body, /Laptop \(Windows\)/); assert.equal(n.url, "/#/settings/security");
  r.pending.length = 0;
  r.S.observeEvent({ type: "device", action: "approved", name: "Laptop", os: "windows", who: "me", res: "ok" });
  await new Promise((res) => setImmediate(res));
  assert.equal(r.seen.bcast.length, 2); assert.deepEqual(r.seen.bcast[1].pending, [], "approved: the banner goes"); assert.equal(r.seen.push.length, 1, "no push for an answer");
  for (const action of ["denied", "expired"]) r.S.observeEvent({ type: "device", action, name: "Laptop", who: "me" });
  assert.equal(r.seen.bcast.length, 4);
});

test("push: a link request goes out under the needs-you choice", async (t) => {
  const sent = [], dir = tmp(t);
  const p = createPush({ dataDir: dir, local: true, sender: async (_s, payload) => { sent.push(JSON.parse(payload)); } });
  assert.equal((await p.notify({ kind: "link", title: "A desktop app wants to link", body: "Laptop (Windows)", url: "/#/settings/security" })).sent, 1);
  assert.equal(sent[0].url, "/#/settings/security");
  const off = createPush({ dataDir: dir, local: true, getPrefs: () => ({ needsYou: false }), sender: async (_s, payload) => { sent.push(payload); } });
  assert.equal((await off.notify({ kind: "link", title: "x", tag: "other" })).skipped, "turned off");
});

// ---- 3. the console: the banner, the Settings badge
test("linkRequests: live ones only, the banner and badge words, the expiry timer, the approval page", async () => {
  const L = await lib("lib/linkRequests.js"), now = 1000;
  const list = [{ id: "a", name: "Laptop", os: "windows", expiresAt: 5000 }, { id: "b", name: "Old", os: "linux", expiresAt: 900 }, null, { id: "", expiresAt: 9e9 }];
  assert.deepEqual(L.liveRequests(list, now), [{ id: "a", name: "Laptop", os: "windows", expiresAt: 5000 }]);
  assert.equal(L.nextExpiry(list, now), 4000); assert.equal(L.nextExpiry([], now), 0);
  assert.equal(L.bannerText(L.liveRequests(list, now)), "A Byx Desktop wants to link: Laptop (Windows)");
  assert.equal(L.bannerText([{ name: "a", os: "macos" }, { name: "b", os: "linux" }]), "2 Byx Desktops want to link");
  assert.equal(L.bannerText([]), ""); assert.equal(L.badgeLabel(1), "1 link request waiting in Settings"); assert.equal(L.badgeLabel(0), "");
  assert.equal(L.onApprovalPage({ dest: "settings", sub: "security" }), true); assert.equal(L.onApprovalPage({ dest: "settings", sub: "general" }), false);
});

test("the link banner: on every page of the Web console, Review opens the approval card; not on that page, not on Byx Desktop, gone when answered or run out", async () => {
  const restore = dom.install();
  try {
    let t = 1000; const went = [];
    const { createLinkBar } = await lib("ui/linkBar.js");
    const bar = createLinkBar({ nav: (h) => went.push(h), now: () => t });
    const req = [{ id: "a", name: "Laptop", os: "windows", expiresAt: 600000 }];
    bar.update({ mode: "server", route: { dest: "fleet" }, linkRequests: req });
    assert.equal(bar.el.hidden, false);
    assert.equal(bar.el.textContent.replace(/\s+/g, " ").trim(), "A Byx Desktop wants to link: Laptop (Windows)Review");
    assert.ok(bar.el.querySelector(".byx"), "the name goes through byxText");
    const review = bar.el.querySelector(".link-review"); click(review); assert.deepEqual(went, ["#/settings/security"]);
    const first = bar.el.firstChild; bar.update({ mode: "server", route: { dest: "library" }, linkRequests: req });
    assert.ok(bar.el.firstChild === first, "unchanged: not drawn again (a screen reader hears it once)");
    bar.update({ mode: "server", route: { dest: "settings", sub: "security" }, linkRequests: req }); assert.equal(bar.el.hidden, true, "the approval page has the card");
    bar.update({ mode: "desktop", route: { dest: "fleet" }, linkRequests: req }); assert.equal(bar.el.hidden, true, "never on Byx Desktop");
    bar.update({ mode: "server", route: { dest: "fleet" }, linkRequests: [] }); assert.equal(bar.el.hidden, true, "answered: gone");
    t = 700000; bar.update({ mode: "server", route: { dest: "fleet" }, linkRequests: req }); assert.equal(bar.el.hidden, true, "run out: gone");
    for (const r of await gate.matrix(() => { const x = createLinkBar({ now: () => 1000 }); x.update({ mode: "server", route: { dest: "fleet" }, linkRequests: req }); return x.el; })) await gate.assertNoTrace(r, "link banner (" + r.name + ")", r.ctx);
  } finally { restore(); }
});

test("the Settings badge in the sidebar footer: the count, its label, and it opens the approval card", async () => {
  const restore = dom.install();
  try {
    const { drawFoot } = await lib("ui/sidebarFoot.js");
    const foot = document.createElement("div");
    drawFoot(foot, { account: "me", mode: "server", linkRequests: [{ id: "a", name: "Laptop", os: "windows", expiresAt: Date.now() + 60000 }] });
    const set = foot.querySelector(".sb-set");
    assert.equal(set.querySelector(".sb-set-n").textContent, "1"); assert.equal(set.getAttribute("href"), "#/settings/security");
    assert.equal(set.getAttribute("aria-label"), "Settings: 1 link request waiting in Settings");
    drawFoot(foot, { account: "me", mode: "server", linkRequests: [] });
    assert.equal(foot.querySelector(".sb-set-n"), null); assert.equal(foot.querySelector(".sb-set").getAttribute("href"), "#/settings");
    drawFoot(foot, { account: "me", mode: "desktop", linkRequests: [{ id: "a", expiresAt: Date.now() + 60000 }] });
    assert.equal(foot.querySelector(".sb-set-n"), null, "Byx Desktop has no link requests of its own");
  } finally { restore(); }
});

test("the console asks for the list at the start and takes the pushed one (app.js)", () => {
  const app = fs.readFileSync(path.join(ROOT, "web", "src", "app.js"), "utf8");
  assert.ok(app.includes('getJson("/api/v2/security/link-requests")'));
  assert.ok(app.includes('if (m.type === "v2_link_requests") { if (Array.isArray(m.pending)) store.set({ linkRequests: m.pending }); return; }'));
  assert.ok(app.includes("main.replaceChildren(connBar.el, linkBar.el, phoneTabs.el, views[key].el)"), "over every screen");
});

// ---- 1. the Desktop sidebar: a group per Linked Server at the top of Chats
function browserBits() {
  const store = {}, prev = { localStorage: globalThis.localStorage, addEventListener: globalThis.addEventListener, getComputedStyle: globalThis.getComputedStyle, requestAnimationFrame: globalThis.requestAnimationFrame };
  globalThis.localStorage = { getItem: (k) => (k in store ? store[k] : null), setItem: (k, v) => { store[k] = String(v); }, removeItem: (k) => { delete store[k]; } };
  globalThis.addEventListener = () => {}; globalThis.getComputedStyle = () => ({ paddingTop: "0" }); globalThis.requestAnimationFrame = () => 0;
  const doc = globalThis.document, ce = doc.createElement.bind(doc);
  doc.createElement = (t) => { const e = ce(t); if (!e.style.setProperty) e.style.setProperty = (k, v) => { e.style[k] = v; }; if (!e.select) e.select = () => {}; if (!e.blur) e.blur = () => {}; return e; };
  return { store, restore() { for (const [k, v] of Object.entries(prev)) { if (v === undefined) delete globalThis[k]; else globalThis[k] = v; } } };
}
const NOW = Date.now(), MIN = 60000;
const local = (i) => ({ id: "t" + i, name: "Here " + i, cwd: "/w/demo-app", alive: true, cstatus: "idle", lastAt: NOW - i * MIN, started: NOW - i * MIN });
const remote = (m, i, o = {}) => ({ id: "r:" + m + ":" + i, name: m + " chat " + i, cwd: "~remote/w", alive: true, cstatus: "idle", lastAt: NOW - i * MIN, started: NOW - i * MIN, loc: { id: m, name: m === "s1" ? "Studio" : "Build box", status: "connected", reach: true }, ...o });
const deskState = (sessions) => ({ route: { dest: "sessions", id: "" }, sessions, projects: [{ name: "demo-app", path: "/w/demo-app" }], servers: [], earlierChats: [], sidebar: { collapsed: [], order: [] }, account: "me",
  mode: "desktop", linked: true, switching: true, machines: [{ id: "s1", name: "Studio", status: "connected", chats: [], sshHosts: [], sync: { on: false, images: true } }, { id: "s2", name: "Build box", status: "connected", chats: [], sshHosts: [], sync: { on: false, images: true } }],
  gate: { features: [], mode: "desktop" }, mux: null, termMax: 0, conn: "open" });

test("Desktop sidebar: each Linked Server is a group at the top of Chats (server icon, name, Server tag), its chats by recent with Show N more; This computer's group first", async () => {
  const G = await lib("lib/group.js");
  const gs = G.serverChatGroups([local(1), remote("s1", 2), remote("s1", 1), remote("s2", 3)], [{ id: "s1", name: "Studio" }, { id: "s2", name: "Build box" }, { id: "s3", name: "Empty" }], 8);
  assert.deepEqual(gs.map((g) => [g.id, g.all.map((s) => s.id)]), [["s1", ["r:s1:1", "r:s1:2"]], ["s2", ["r:s2:3"]], ["s3", []]], "one per Server, in the Servers' order, by recent");
  const restore = dom.install(), bits = browserBits();
  try {
    const { createSidebar, SERVER_CHATS_CLOSED_KEY } = await lib("ui/sidebar.js");
    const many = Array.from({ length: 10 }, (_, i) => remote("s1", i + 1));
    let cur = deskState([local(1), local(2), ...many, remote("s2", 1)]);
    const sb = createSidebar({ store: { get: () => cur }, nav() {}, newChat() {}, refreshLists() {}, setLayout() {}, createProject() {} });
    sb.draw(cur);
    const rec = sb.el.querySelector(".sb-block--recent");
    const kids = rec.querySelector(".sb-body").childNodes.map((n) => (n.getAttribute && n.getAttribute("class")) || "");
    const heads = rec.querySelectorAll(".sb-mgroup--server");
    assert.equal(heads.length, 2, "one group per Linked Server");
    assert.ok(kids.indexOf("sb-mgroup sb-mgroup--local sb-mgroup--chats") === 0 && kids.indexOf("sb-mgroup sb-mgroup--server sb-mgroup--chats") > 0, "This computer's group first, the Server groups under it (build choice)");
    const h1 = heads[0].querySelector("button");
    assert.equal(h1.getAttribute("aria-expanded"), "true");
    assert.match(h1.textContent, /Studio/); assert.ok(h1.querySelector(".tag").textContent === "Server", "the Server tag"); assert.ok(h1.querySelector("svg"), "icons");
    assert.equal(h1.querySelector(".sb-mgroup-n").textContent, "10");
    const rowsOf = () => sb.el.querySelector(".sb-block--recent").querySelectorAll(".srow");      // each draw builds the block anew
    const studioRows = () => rowsOf().filter((r) => /s1/.test(r.getAttribute("href")));
    assert.equal(studioRows().length, 8, "the first 8, like Chats");
    assert.ok(studioRows().every((r) => !r.querySelector(".loc")), "no location tag inside its own group");
    const more = heads[0].parentNode.querySelectorAll(".sb-mgroup-more").find((b) => /Studio/.test(b.getAttribute("aria-label"))); assert.equal(more.textContent, "Show 2 more"); click(more);
    assert.equal(studioRows().length, 10);
    assert.equal(rowsOf().filter((r) => /t[12]$/.test(r.getAttribute("href"))).length, 2, "this computer's chats stay in the list below");
    click(sb.el.querySelector(".sb-mgroup--server button"));
    assert.equal(studioRows().length, 0, "folded");
    assert.deepEqual(JSON.parse(bits.store[SERVER_CHATS_CLOSED_KEY]), ["s1"], "the fold is kept");
    const again = createSidebar({ store: { get: () => cur }, nav() {}, newChat() {}, refreshLists() {}, setLayout() {}, createProject() {} }); again.draw(cur);
    assert.equal(again.el.querySelector(".sb-mgroup--server button").getAttribute("aria-expanded"), "false", "remembered across a reload");
    cur = { ...cur, switching: false, machines: [] }; sb.draw(cur);
    assert.equal(sb.el.querySelectorAll(".sb-mgroup").length, 0, "no Server linked (or switching off): no groups");
  } finally { bits.restore(); restore(); }
});

// ---- 4 and 2 (UI): the approval card
function stubPasskeyBrowser() {
  const had = { window: Object.getOwnPropertyDescriptor(globalThis, "window"), navigator: Object.getOwnPropertyDescriptor(globalThis, "navigator") };
  const asked = [];
  const buf = (s) => new TextEncoder().encode(s).buffer;
  Object.defineProperty(globalThis, "window", { value: { isSecureContext: true, PublicKeyCredential: function () {} }, configurable: true, writable: true });
  Object.defineProperty(globalThis, "navigator", { value: { credentials: { get: async (o) => { asked.push(o); return { id: "cred1", response: { clientDataJSON: buf("{}"), authenticatorData: buf("ad"), signature: buf("sig") } }; } } }, configurable: true, writable: true });
  return { asked, restore() { for (const [k, d] of Object.entries(had)) { if (d) Object.defineProperty(globalThis, k, d); else delete globalThis[k]; } } };
}
async function securityCard(methods) {
  const posts = [];
  const SECURITY = { ok: true, unlock: { enabled: true, unlocked: true, until: NOW + 3600e3, methods }, audit: [], checklist: [], panicReady: true, about: {},
    devices: { max: 10, list: [], pending: [{ id: "p1", name: "Laptop", os: "windows", code: "4F7-K2Q", tailnetDevice: "box-b" }] } };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.fetch = async (url, init = {}) => {
    const p = String(url).replace(/^https?:\/\/[^/]+/, "").split("?")[0];
    if (init.method === "POST") { posts.push([p, init.body ? JSON.parse(init.body) : null]); return { ok: true, status: 200, json: async () => (p.endsWith("approve-options") ? { ok: true, challenge: "Y2hhbA", rpId: CTX.rpId, allowCredentials: [{ type: "public-key", id: "Y3JlZA" }] } : { ok: true, csrf: "c" }) }; }
    return p === "/api/v2/security" ? { ok: true, status: 200, json: async () => SECURITY } : { ok: false, status: 404, json: async () => ({}) };
  };
  const { createSecurity: ui } = await lib("ui/security.js");
  const s = ui({ mode: "server" });
  s.signIn.update({ v2terms: [] });
  await new Promise((r) => setTimeout(r, 30));
  return { el: s.signIn.el, posts, hide: () => s.signIn.hide() };
}

test("the approval card: Approve is always enabled and sends what was typed (the server checks it); a passkey owner gets Use a passkey", async () => {
  const restore = dom.install(), pk = stubPasskeyBrowser();
  try {
    const c = await securityCard({ totp: true, passkey: true });
    const btn = (t) => c.el.querySelectorAll("button").find((b) => b.textContent === t);
    const approve = btn("Approve");
    assert.equal(approve.disabled, false, "enabled before anything is typed: nothing is checked in the page");
    const code = c.el.querySelector("input[name=approve-code]");
    code.value = "12"; code.dispatchEvent(dom.makeEvent("input"));
    assert.equal(approve.disabled, false, "typing never changes it");
    click(approve); await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(c.posts.find((p) => p[0] === "/api/v2/security/devices/approve")[1], { id: "p1", code: "12", scope: "full" });      // the approval card's scope: Full control unless Read only was picked
    assert.ok(!fs.readFileSync(path.join(ROOT, "web", "src", "ui", "security.js"), "utf8").includes("codeOk("), "no client-side code check left");
    c.posts.length = 0;
    click(btn("Use a passkey")); await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual(c.posts.map((p) => p[0]), ["/api/v2/security/devices/approve-options", "/api/v2/security/devices/approve"]);
    assert.deepEqual(c.posts[0][1], { id: "p1" });
    assert.equal(pk.asked[0].publicKey.userVerification, "required");
    const sent = c.posts[1][1]; assert.equal(sent.id, "p1"); assert.equal(sent.passkey.id, "cred1"); assert.equal(typeof sent.passkey.response.signature, "string"); assert.equal(sent.code, undefined);
    c.hide();
  } finally { pk.restore(); restore(); }
});

test("the approval card for a passkey-only owner: no code box, Approve with a passkey", async () => {
  const restore = dom.install(), pk = stubPasskeyBrowser();
  try {
    const c = await securityCard({ totp: false, passkey: true });
    assert.equal(c.el.querySelector("input[name=approve-code]"), null);
    const b = c.el.querySelectorAll("button").find((x) => x.textContent === "Approve with a passkey");
    assert.ok(b && b.className.includes("btn--primary"));
    assert.match(c.el.textContent, /approve with your passkey/);
    c.hide();
  } finally { pk.restore(); restore(); }
});

// ---- 5. the short Sync dialog
test("the Sync dialog: three short lines, the details behind More, Also send the last 30 days and Include images", async () => {
  const M = await lib("lib/machines.js");
  const [m] = M.normalizeMachines([{ id: "a", name: "Studio", status: "connected", sync: { on: false } }]);
  const c = M.syncConfirm(m);
  assert.equal(c.lines.length, 3);
  assert.match(c.lines[0], /copied to Studio, so you can read them there/); assert.match(c.lines[1], /One way and read-only/); assert.match(c.lines[2], /Keys, tokens and passwords are scrubbed/);
  assert.ok(c.lines.every((l) => l.length <= 90), "short lines");
  assert.match(c.more.join(" "), /can slip through/); assert.match(c.more.join(" "), /can't be checked for secrets/); assert.match(c.more.join(" "), /last 30 days/);
  const restore = dom.install();
  try {
    const { confirmSync } = await lib("ui/sidebarMachines.js");
    let got = null; const dlg = confirmSync(m, (o) => { got = o; });
    const box = document.body.querySelector(".srvd");
    assert.equal(box.childNodes.filter((n) => n.getAttribute && n.getAttribute("class") === "srvd-p").length, 3, "three lines, the rest folded");
    const more = box.querySelector("details"); assert.equal(more.querySelector("summary").textContent, "More"); assert.equal(more.hasAttribute("open"), false, "folded");
    const sw = box.querySelectorAll(".switch").map((s) => s.getAttribute("aria-label"));
    assert.deepEqual(sw, ["Also send the last 30 days", "Include images"]);
    click(box.querySelectorAll(".switch")[1]);
    click(document.body.querySelectorAll("button").find((b) => b.textContent === "Start syncing"));
    assert.deepEqual(got, { backfill: false, images: false });
    if (dlg && dlg.close) dlg.close();
  } finally { restore(); }
});
