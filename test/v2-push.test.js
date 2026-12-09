// Web push: server side (v2/push.js with a fake sender), the per-login notify preferences, the HTTP routes through createV2, the service worker
// (web/public/sw.js run in a vm with a fake registration) and the page helper (web/src/lib/push.js with a fake browser). A real notification on a real
// device is NOT covered here.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), os = require("os"), path = require("path"), vm = require("vm");
const { EventEmitter } = require("events");
const { pathToFileURL } = require("url");
const P = require("../v2/push");
const S = require("../v2/settings");
const { createV2 } = require("../v2");

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), "push-")); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const b64 = (n) => Buffer.alloc(n, 7).toString("base64url");
const sub = (n = 1, host = "fcm.googleapis.com") => ({ endpoint: "https://" + host + "/fcm/send/abc" + n, keys: { p256dh: b64(65), auth: b64(16) } });
function rig(t, o = {}) {
  const dir = tmp(t), sent = [], prefs = { ...o.prefs };
  const sender = async (s, payload, opts) => { if (o.fail && o.fail(s)) throw Object.assign(new Error("gone"), { statusCode: o.fail(s) }); sent.push({ endpoint: s.endpoint, payload: JSON.parse(payload), opts }); };
  let clock = 1000;
  const push = P.createPush({ dataDir: dir, sender, getPrefs: (l) => prefs[l] || {}, now: () => clock, log: () => {} });
  return { dir, push, sent, prefs, tick: (ms) => { clock += ms; } };
}

test("VAPID keys: real P-256 format, generated once into the data folder and reused; the private half never leaves", (t) => {
  const r = rig(t), pub = r.push.publicKey(), raw = Buffer.from(pub, "base64url");
  assert.equal(raw.length, 65); assert.equal(raw[0], 4, "uncompressed point");
  const file = JSON.parse(fs.readFileSync(path.join(r.dir, "push-vapid.json"), "utf8")); assert.equal(Buffer.from(file.privateKey, "base64url").length, 32); assert.equal(file.publicKey, pub);
  assert.equal(P.createPush({ dataDir: r.dir, sender: async () => {} }).publicKey(), pub, "a second start reuses the pair");
  const wp = (() => { try { return require("web-push"); } catch { return null; } })();
  if (wp) assert.doesNotThrow(() => wp.setVapidDetails("mailto:x@example.com", file.publicKey, file.privateKey), "web-push accepts the generated pair");
  const a = P.generateKeys(), b = P.generateKeys(); assert.notEqual(a.publicKey, b.publicKey);
});

test("subscriptions: validated, only real push services, stored per login, one browser belongs to one person, capped, survive a restart", (t) => {
  const r = rig(t);
  for (const bad of [null, {}, { endpoint: "https://fcm.googleapis.com/x" }, { endpoint: "https://fcm.googleapis.com/x", keys: { p256dh: "!!", auth: "!!" } }]) assert.deepEqual(r.push.subscribe("me@x", bad), { ok: false, error: "bad subscription" });
  for (const host of ["192.168.0.10", "evil.example.com", "fcm.googleapis.com.evil.com", "localhost"]) assert.equal(r.push.subscribe("me@x", sub(1, host)).ok, false, host);
  assert.equal(r.push.subscribe("me@x", { ...sub(1), endpoint: "http://fcm.googleapis.com/x" }).ok, false, "https only");
  for (const host of ["fcm.googleapis.com", "updates.push.services.mozilla.com", "wns2-par02p.notify.windows.com", "web.push.apple.com"]) assert.equal(r.push.subscribe("me@x", sub(2, host)).ok, true, host);
  assert.equal(r.push.count("me@x"), 4); assert.deepEqual(r.push.subscribe("ME@x", sub(2)), { ok: true, subscribed: true }); assert.equal(r.push.count("me@x"), 4, "same endpoint, same login: replaced, not added");
  r.push.subscribe("you@x", sub(2)); assert.equal(r.push.count("you@x"), 1); assert.equal(r.push.count("me@x"), 3, "moved to the person using the browser now");
  for (let i = 10; i < 30; i++) r.push.subscribe("many@x", sub(i)); assert.equal(r.push.count("many@x"), 10);
  const again = P.createPush({ dataDir: r.dir, sender: async () => {} }); assert.equal(again.count("many@x"), 10); assert.equal(again.count("you@x"), 1);
  fs.writeFileSync(path.join(r.dir, "push-subs.json"), JSON.stringify({ "a@x": [{ endpoint: "http://x", keys: {} }, sub(5)] })); assert.equal(P.createPush({ dataDir: r.dir, sender: async () => {} }).count("a@x"), 1, "a hand-edited file cannot add a bad entry");
  assert.equal(r.push.unsubscribe("you@x", sub(2).endpoint).ok, true); assert.equal(r.push.count("you@x"), 0);
  // "Cut off access" forgets every device (threat model T14), and that is saved
  const before = ["me@x", "many@x", "you@x", "a@x"].reduce((n, l) => n + r.push.count(l), 0); assert.ok(before > 0);
  assert.equal(r.push.forgetAll(), before); assert.equal(r.push.count("me@x"), 0); assert.equal(r.push.count("many@x"), 0);
  assert.equal(P.createPush({ dataDir: r.dir, sender: async () => {} }).count("many@x"), 0, "still gone after a restart"); assert.equal(r.push.forgetAll(), 0);
});

test("notify: payload shape, per-kind preferences (finish is off by default), the same tag only once a minute, nothing sent to nobody", async (t) => {
  const r = rig(t, { prefs: { "a@x": { needsYou: true, failed: true, review: true, anyFinish: false }, "b@x": { needsYou: false, failed: true, review: true, anyFinish: true } } });
  r.push.subscribe("a@x", sub(1)); r.push.subscribe("b@x", sub(2));
  assert.deepEqual(await r.push.notify({ kind: "needs_you", title: "probe (spare)", body: "Needs your approval", tag: "t1:needs:1" }), { sent: 1, failed: 0 });
  assert.equal(r.sent[0].endpoint, sub(1).endpoint, "b turned needs-you off");
  assert.deepEqual(r.sent[0].payload, { title: "probe (spare)", body: "Needs your approval", url: "/v2/#/tasks/needs-you", tag: "t1:needs:1", kind: "needs_you" }); assert.deepEqual(r.sent[0].opts, { TTL: 3600, urgency: "high" });
  assert.equal((await r.push.notify({ kind: "needs_you", title: "x", tag: "t1:needs:1" })).skipped, "duplicate"); r.tick(59000); assert.equal((await r.push.notify({ kind: "needs_you", title: "x", tag: "t1:needs:1" })).skipped, "duplicate");
  r.tick(2000); assert.equal((await r.push.notify({ kind: "needs_you", title: "x", tag: "t1:needs:1" })).sent, 1, "after a minute it may go again");
  r.sent.length = 0; assert.equal((await r.push.notify({ kind: "failed", title: "f", body: "Hit its usage limit", tag: "f1" })).sent, 2);
  r.sent.length = 0; await r.push.notify({ kind: "finished", title: "d", tag: "d1" }); assert.deepEqual(r.sent.map((s) => s.endpoint), [sub(2).endpoint], "only b wants every finish");
  await r.push.notify({ kind: "review", title: "Review ready", body: "A task is waiting", tag: "rv", url: "/v2/#/tasks/review" }); assert.equal(r.sent.at(-1).payload.url, "/v2/#/tasks/review");
  assert.equal((await r.push.notify({ kind: "nonsense", title: "x" })).skipped, "bad notification"); assert.equal((await r.push.notify({ kind: "failed" })).skipped, "bad notification");
  const lone = rig(t); assert.equal((await lone.push.notify({ kind: "failed", title: "x", tag: "q" })).skipped, "nobody subscribed");
});

test("a push service that answers 404 or 410 loses its subscription; other errors keep it", async (t) => {
  const r = rig(t, { fail: (s) => (s.endpoint.endsWith("abc1") ? 410 : s.endpoint.endsWith("abc2") ? 404 : s.endpoint.endsWith("abc3") ? 500 : 0) });
  for (const n of [1, 2, 3, 4]) r.push.subscribe("a@x", sub(n));
  assert.deepEqual(await r.push.notify({ kind: "failed", title: "x", tag: "g" }), { sent: 1, failed: 3 }); assert.equal(r.push.count("a@x"), 2);
  assert.equal(P.createPush({ dataDir: r.dir, sender: async () => {} }).count("a@x"), 2, "the removal is saved");
});

// ---- HTTP through createV2, and the notify preference
function http(t, extra = {}) {
  const dir = tmp(t), sent = [];
  const v2 = createV2({ dataDir: path.join(dir, "data"), home: dir, projScan: () => [], sessions: new Map(), bcast: () => {}, write: () => {}, sendJson: (res, code, o) => { res.code = code; res.body = o; return res; },
    writeAllowed: (req) => req.headers["x-byx"] === "1", log: () => {}, pushSender: async (s, p) => { sent.push(JSON.parse(p)); }, ...extra });
  const call = (method, url, body, headers = { "x-byx": "1", "tailscale-user-login": "Me@example.com" }) => new Promise((resolve) => {
    const req = new EventEmitter(); req.method = method; req.headers = headers; req.destroy = () => {}; const res = {};
    Promise.resolve(v2.handleApi(req, res, new URL(url, "http://x"))).then(() => resolve(res));
    process.nextTick(() => { if (body !== undefined) req.emit("data", JSON.stringify(body)); req.emit("end"); });
  });
  return { dir, v2, call, sent };
}
test("HTTP: key, status, subscribe, test, unsubscribe; POSTs need the write guard; the private key is never in a reply", async (t) => {
  const h = http(t);
  let r = await h.call("GET", "/api/v2/push/key"); assert.equal(r.code, 200); assert.equal(Buffer.from(r.body.publicKey, "base64url").length, 65);
  const priv = JSON.parse(fs.readFileSync(path.join(h.dir, "data", "push-vapid.json"), "utf8")).privateKey; assert.ok(!JSON.stringify(r.body).includes(priv));
  r = await h.call("GET", "/api/v2/push/status"); assert.deepEqual([r.code, r.body.subscriptions, r.body.prefs], [200, 0, { needsYou: true, failed: true, review: true, anyFinish: false }]);
  assert.equal((await h.call("POST", "/api/v2/push/subscribe", { subscription: sub(1) }, { "tailscale-user-login": "me@example.com" })).code, 403, "no x-byx header");
  assert.equal((await h.call("POST", "/api/v2/push/subscribe", { subscription: { endpoint: "https://10.0.0.1/x", keys: sub().keys } })).code, 400);
  r = await h.call("POST", "/api/v2/push/subscribe", { subscription: sub(1) }); assert.deepEqual([r.code, r.body], [200, { ok: true, subscribed: true }]);
  assert.equal((await h.call("GET", "/api/v2/push/status")).body.subscriptions, 1);
  r = await h.call("POST", "/api/v2/push/test"); assert.deepEqual([r.code, r.body], [200, { ok: true, sent: 1, failed: 0 }]); assert.equal(h.sent[0].kind, "test");
  assert.equal((await h.call("POST", "/api/v2/push/subscribe", { subscription: sub(2) }, { "x-byx": "1", "tailscale-user-login": "other@example.com" })).code, 200);
  assert.equal((await h.call("GET", "/api/v2/push/status")).body.subscriptions, 1, "subscriptions are per login");
  r = await h.call("POST", "/api/v2/push/unsubscribe", { endpoint: sub(1).endpoint }); assert.equal(r.body.ok, true); assert.equal((await h.call("GET", "/api/v2/push/status")).body.subscriptions, 0);
  assert.equal((await h.call("POST", "/api/v2/push/key")).code, 405); assert.equal((await h.call("GET", "/api/v2/push/nope")).code, 404);
});
test("notify preferences: a subset is merged, bad values are refused, GET only shows them once set, and they steer what gets sent", async (t) => {
  const h = http(t);
  assert.equal("notify" in (await h.call("GET", "/api/v2/settings")).body.settings, false);
  let r = await h.call("POST", "/api/v2/settings", { notify: { anyFinish: true } }); assert.equal(r.code, 200); assert.deepEqual(r.body.settings.notify, { anyFinish: true });
  r = await h.call("POST", "/api/v2/settings", { notify: { failed: false } }); assert.deepEqual(r.body.settings.notify, { anyFinish: true, failed: false }, "merged");
  for (const bad of [{ notify: { nope: true } }, { notify: { failed: "yes" } }, { notify: [] }, { notify: {} }, { notify: "all" }]) assert.equal((await h.call("POST", "/api/v2/settings", bad)).code, 400, JSON.stringify(bad));
  assert.deepEqual((await h.call("GET", "/api/v2/push/status")).body.prefs, { needsYou: true, failed: false, review: true, anyFinish: true });
  await h.call("POST", "/api/v2/push/subscribe", { subscription: sub(1) });
  assert.equal((await h.v2.push.notify({ kind: "failed", title: "x", tag: "1" })).skipped, "nobody subscribed", "failed is switched off for the only subscriber");
  assert.equal((await h.v2.push.notify({ kind: "finished", title: "x", tag: "2" })).sent, 1); assert.equal((await h.v2.push.notify({ kind: "review", title: "r", tag: "3" })).sent, 1);
  const file = JSON.parse(fs.readFileSync(path.join(h.dir, "data", "settings.json"), "utf8")); assert.deepEqual(file["me@example.com"].notify, { anyFinish: true, failed: false });
  const s2 = S.createSettings({ file: path.join(h.dir, "data", "settings.json") }); assert.deepEqual(s2.notifyPrefs("me@example.com"), { needsYou: true, failed: false, review: true, anyFinish: true }); assert.deepEqual(s2.notifyPrefs("nobody"), S.NOTIFY_DEFAULTS);
});
test("the real web-push library builds a VAPID-signed, encrypted request from our key pair and options (offline: nothing is sent)", (t) => {
  let wp; try { wp = require("web-push"); } catch { return t.skip("web-push is not installed"); }
  const crypto = require("crypto"), k = P.generateKeys(), ecdh = crypto.createECDH("prime256v1"); ecdh.generateKeys();
  const s = { endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: crypto.randomBytes(16).toString("base64url") } };
  const d = wp.generateRequestDetails(s, JSON.stringify({ title: "x" }), { TTL: 3600, urgency: "high", vapidDetails: { subject: "mailto:byx@localhost.invalid", publicKey: k.publicKey, privateKey: k.privateKey } });
  assert.equal(d.method, "POST"); assert.equal(d.endpoint, s.endpoint); assert.match(d.headers.Authorization, /^vapid t=/); assert.equal(d.headers.TTL, 3600); assert.equal(d.headers.Urgency, "high"); assert.ok(Buffer.isBuffer(d.body));
});
test("without the web-push package the server still works and reports push as unavailable", async (t) => {
  const dir = tmp(t), push = P.createPush({ dataDir: dir, log: () => {} });
  let hasLib = true; try { require.resolve("web-push"); } catch { hasLib = false; }
  assert.equal(push.available(), hasLib);   // true after npm ci; false (not a crash) on a host that has not installed it yet
});

// ---- service worker
function loadSw() {
  const handlers = {}, shown = [], opened = [], self = { addEventListener: (n, f) => { handlers[n] = f; }, skipWaiting: () => {}, clients: { claim: () => Promise.resolve(), matchAll: async () => self.windows, openWindow: async (u) => { opened.push(u); } }, windows: [],
    registration: { showNotification: (title, o) => { shown.push({ title, ...o }); return Promise.resolve(); } } };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "..", "web", "public", "sw.js"), "utf8"), { self, URL, console });
  const run = async (name, ev) => { let p; ev.waitUntil = (x) => { p = x; }; handlers[name](ev); await p; };
  return { self, handlers, shown, opened, run };
}
test("service worker: shows the pushed text, only /v2/ links, no payload at all is survivable; a click focuses the open console or opens it", async () => {
  const sw = loadSw(); assert.deepEqual(Object.keys(sw.handlers).sort(), ["activate", "install", "notificationclick", "push"]);
  await sw.run("push", { data: { json: () => ({ title: "probe (spare)", body: "Needs your approval", url: "/v2/#/tasks/needs-you", tag: "t1:needs:1", kind: "needs_you" }) } });
  assert.deepEqual([sw.shown[0].title, sw.shown[0].body, sw.shown[0].tag, sw.shown[0].data.url], ["probe (spare)", "Needs your approval", "t1:needs:1", "/v2/#/tasks/needs-you"]);
  await sw.run("push", { data: { json: () => ({ title: "x", url: "https://evil.example/phish" }) } }); assert.equal(sw.shown[1].data.url, "/v2/", "a link outside /v2/ is dropped");
  await sw.run("push", { data: null }); assert.equal(sw.shown[2].title, "Byx");
  await sw.run("push", { data: { json: () => { throw new Error("not json"); }, text: () => "plain words" } }); assert.equal(sw.shown[3].body, "plain words");
  const closed = []; const click = (url) => ({ notification: { close: () => closed.push(1), data: { url } } });
  await sw.run("notificationclick", click("/v2/#/tasks/needs-you")); assert.deepEqual(sw.opened, ["/v2/#/tasks/needs-you"], "no console open: a new window");
  const navs = [], win = { url: "https://h.example.ts.net/v2/", navigate: async (u) => { navs.push(u); }, focus: async () => "focused" }; sw.self.windows = [{ url: "https://h.example.ts.net/other", focus: async () => "wrong" }, win];
  await sw.run("notificationclick", click("/v2/#/tasks/review")); assert.deepEqual(navs, ["/v2/#/tasks/review"]); assert.equal(sw.opened.length, 1, "reused the open console"); assert.equal(closed.length, 2);
  navs.length = 0; sw.self.windows = [{ url: "https://h.example.ts.net/other", focus: async () => "wrong" }, { url: "https://h.example.ts.net/#/sessions", navigate: async (u) => { navs.push(u); }, focus: async () => "focused" }];
  await sw.run("notificationclick", click("/v2/#/tasks/review")); assert.deepEqual(navs, ["/v2/#/tasks/review"], "the console now lives at /, so a window there is reused too"); assert.equal(sw.opened.length, 1);
});

// ---- page helper
const lib = (f) => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", f)).href);
function fakeBrowser(o = {}) {
  const state = { subscribed: o.existing || null, registered: [], posts: [], unsubscribed: 0 };
  const pm = { getSubscription: async () => state.subscribed, subscribe: async (opts) => { state.opts = opts; return (state.subscribed = { endpoint: "https://fcm.googleapis.com/fcm/send/zzz", toJSON() { return { endpoint: this.endpoint, keys: { p256dh: "a", auth: "b" } }; }, unsubscribe: async () => { state.unsubscribed++; state.subscribed = null; } }); } };
  const reg = { pushManager: pm };
  const env = { nav: { serviceWorker: { register: async (u, op) => { state.registered.push([u, op]); return reg; }, ready: Promise.resolve(reg), getRegistration: async () => reg } },
    win: { PushManager: function () {}, Notification: { permission: o.permission || "default", requestPermission: async () => o.ask || "granted" }, isSecureContext: o.secure !== false },
    get: async () => (o.key === undefined ? { ok: true, publicKey: Buffer.alloc(65, 4).toString("base64url") } : o.key), post: async (p, b) => { state.posts.push([p, b]); return o.postReply || { ok: true }; } };
  return { env, state };
}
test("page helper: supported check, subscribe flow (permission, key, /v2/sw.js, server), refusals, and unsubscribe", async () => {
  const { pushSupported, enablePush, disablePush, keyBytes } = await lib("push.js");
  const ok = fakeBrowser(); assert.equal(pushSupported(ok.env), true); assert.equal(pushSupported({ nav: {}, win: {} }), false); assert.equal(pushSupported({ nav: null, win: null }), false); assert.equal(pushSupported(fakeBrowser({ secure: false }).env), false);
  assert.deepEqual([...keyBytes(Buffer.from([251, 255, 0, 62]).toString("base64url"))], [251, 255, 0, 62]);
  assert.deepEqual(await enablePush(ok.env), { ok: true }); assert.deepEqual(ok.state.registered, [["/v2/sw.js", { scope: "/" }]], "the console is served at /, so the worker is registered with scope /");
  assert.equal(ok.state.opts.userVisibleOnly, true); assert.equal(ok.state.opts.applicationServerKey.length, 65); assert.equal(ok.state.posts[0][0], "/api/v2/push/subscribe"); assert.equal(ok.state.posts[0][1].subscription.endpoint, "https://fcm.googleapis.com/fcm/send/zzz");
  const denied = await enablePush(fakeBrowser({ ask: "denied" }).env); assert.deepEqual([denied.ok, denied.code], [false, "denied"]);
  const nokey = await enablePush(fakeBrowser({ key: { ok: false } }).env); assert.deepEqual([nokey.ok, nokey.code], [false, "server"]);
  const refused = await enablePush(fakeBrowser({ postReply: { ok: false, error: "that push service is not accepted" } }).env); assert.deepEqual([refused.ok, refused.code, refused.error], [false, "server", "that push service is not accepted"]);
  assert.equal((await enablePush(fakeBrowser({ secure: false }).env)).code, "unsupported");
  const again = fakeBrowser({ permission: "granted", existing: { endpoint: "https://fcm.googleapis.com/x", toJSON() { return { endpoint: this.endpoint, keys: { p256dh: "a", auth: "b" } }; } } }); await enablePush(again.env); assert.equal(again.state.opts, undefined, "an existing subscription is reused, not recreated");
  const off = await disablePush(ok.env); assert.equal(off.ok, true); assert.equal(ok.state.unsubscribed, 1); assert.deepEqual(ok.state.posts.at(-1), ["/api/v2/push/unsubscribe", { endpoint: "https://fcm.googleapis.com/fcm/send/zzz" }]);
  assert.deepEqual(await disablePush({ nav: null, win: null }), { ok: true });
});

test("service worker: when the open window cannot be navigated, it is told to move itself and still focused; a window that cannot be focused falls through to a new one", async () => {
  const sw = loadSw(), closed = []; const click = (url) => ({ notification: { close: () => closed.push(1), data: { url } } });
  const msgs = [], focused = [];
  sw.self.windows = [{ url: "https://h.example.ts.net/", navigate: async () => { throw new Error("not controlled"); }, postMessage: (m) => msgs.push(m), focus: async () => { focused.push(1); } }];
  await sw.run("notificationclick", click("/v2/#/tasks/review"));
  assert.deepEqual(JSON.parse(JSON.stringify(msgs)), [{ type: "byx:navigate", url: "/v2/#/tasks/review" }], "the page is asked to go there");   // JSON round trip: the message was made inside the vm context assert.equal(focused.length, 1); assert.equal(sw.opened.length, 0);
  sw.self.windows = [{ url: "https://h.example.ts.net/", navigate: async () => { throw new Error("x"); }, postMessage: () => {}, focus: async () => { throw new Error("window closed"); } }];
  await sw.run("notificationclick", click("/v2/#/tasks/review")); assert.deepEqual(sw.opened, ["/v2/#/tasks/review"], "focus refused: open a new window instead of dropping the click");
});

test("page helper: the worker is found at scope /, a message from the worker is followed only for same-origin #/ routes, and a device on the old /v2/ scope is moved over", async () => {
  const { currentRegistration, navTarget, migrateOldPush, SW_URL, SW_SCOPE } = await lib("push.js");
  assert.deepEqual([SW_URL, SW_SCOPE], ["/v2/sw.js", "/"]);
  const asked = []; const reg = { scope: "https://h.example.ts.net/" };
  assert.equal(await currentRegistration({ nav: { serviceWorker: { getRegistration: async (s) => { asked.push(s); return reg; } } } }), reg); assert.deepEqual(asked, ["/"], "not /v2/");
  assert.equal(await currentRegistration({ nav: { serviceWorker: { getRegistration: async () => undefined } } }), null);
  const O = "https://h.example.ts.net";
  assert.equal(navTarget({ type: "byx:navigate", url: "/v2/#/tasks/review" }, O), "#/tasks/review");
  for (const bad of [null, {}, { type: "other", url: "/#/x" }, { type: "byx:navigate", url: 5 }, { type: "byx:navigate", url: "https://evil.example/#/x" }, { type: "byx:navigate", url: "//evil.example/#/x" }, { type: "byx:navigate", url: "/v2/" }, { type: "byx:navigate", url: "javascript:alert(1)" }]) assert.equal(navTarget(bad, O), "", JSON.stringify(bad));
  // A device with notifications on at the old scope: re-subscribe at "/", tell the server to forget the old endpoint, unregister the old worker.
  const calls = [], oldSub = { endpoint: "https://fcm.googleapis.com/fcm/send/old", unsubscribe: async () => calls.push("unsub") };
  const oldReg = { scope: "https://h.example.ts.net/v2/", pushManager: { getSubscription: async () => oldSub }, unregister: async () => { calls.push("unreg"); } };
  const b = fakeBrowser({ permission: "granted" }); b.env.nav.serviceWorker.getRegistrations = async () => [oldReg, { scope: "https://h.example.ts.net/", pushManager: {}, unregister: async () => { calls.push("WRONG"); } }];
  assert.deepEqual(await migrateOldPush(b.env), { migrated: true });
  assert.deepEqual(b.state.registered, [["/v2/sw.js", { scope: "/" }]]); assert.deepEqual(b.state.posts.map((p) => p[0]), ["/api/v2/push/subscribe", "/api/v2/push/unsubscribe"]);
  assert.deepEqual(b.state.posts[1][1], { endpoint: oldSub.endpoint }); assert.deepEqual(calls, ["unsub", "unreg"], "only the old registration is retired");
  const none = fakeBrowser({ permission: "granted" }); none.env.nav.serviceWorker.getRegistrations = async () => []; assert.deepEqual(await migrateOldPush(none.env), { migrated: false }); assert.equal(none.state.registered.length, 0, "nothing to migrate: no prompt, no register");
});
