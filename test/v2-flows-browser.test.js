// Workflows through the real pages in a REAL headless Chrome or Edge, with real mouse and typing, a real Byx server and the stand-in claude
// (test/fixtures/flow-agent.js). Skipped when no Chrome or Edge is installed, or the console is not built, so the Windows, Mac and Linux lanes each run it.
"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs"), path = require("path"), os = require("os"), cp = require("child_process"), http = require("http"), net = require("net");
require("./helpers/chrome-dir");      // any Chrome the server starts uses the tests' folder, never the person's
const { flowServer, KEY } = require("./helpers/flows");
const { ID } = require("./helpers/server");
const { removeProfile } = require("./helpers/remove-profile");
const { findBrowser } = require("../v2/livebrowser");
const { connect } = require("../v2/cdp");

const SKIP = !findBrowser() ? "no Chrome or Edge here" : !fs.existsSync(path.join(__dirname, "..", "public", "v2", "index.html")) ? "the console is not built (npm run web:build)" : false;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const cleanups = [], t = { after: (f) => cleanups.push(f) };
const failed = []; let consoleErrors = [];
// how long each part of the journey took, printed when it fails or runs out of time, so that the slow part is named
const parts = []; let partName = "start", partAt = Date.now();
const part = (name) => { parts.push(partName + " " + ((Date.now() - partAt) / 1000).toFixed(1) + " s"); partName = name; partAt = Date.now(); };
const partTimes = () => "time per part: " + [...parts, partName + " " + ((Date.now() - partAt) / 1000).toFixed(1) + " s (not finished)"].join(", ");
const ok = (name, cond, extra = "") => { if (!cond) failed.push(name + " <- " + String(extra).slice(0, 600)); };

let down = false; const live = new Set();
const cut = (on) => { down = on; if (on) for (const sock of live) sock.destroy(); };
function proxy(s) {      // stands where Tailscale serve stands: adds the login's headers and the unlocked cookie
  const head = (h) => { const o = { ...h, ...ID, "x-forwarded-proto": "https", host: "127.0.0.1:" + s.port, cookie: s.cookie }; if (o.origin) o.origin = "http://127.0.0.1:" + s.port; delete o.referer; return o; };
  const srv = http.createServer((q, r) => { const u = http.request({ port: s.port, host: "127.0.0.1", method: q.method, path: q.url, headers: head(q.headers) }, (a) => { const h = { ...a.headers }; delete h["strict-transport-security"]; r.writeHead(a.statusCode, h); a.pipe(r); }); u.on("error", () => r.destroy()); q.pipe(u); });
  srv.on("upgrade", (q, sock, first) => { if (down) return sock.destroy(); live.add(sock); sock.on("close", () => live.delete(sock)); const up = net.connect(s.port, "127.0.0.1", () => { up.write(q.method + " " + q.url + " HTTP/1.1\r\n" + Object.entries(head(q.headers)).map(([k, v]) => k + ": " + v).join("\r\n") + "\r\n\r\n"); if (first.length) up.write(first); sock.pipe(up); up.pipe(sock); }); up.on("error", () => sock.destroy()); sock.on("error", () => up.destroy()); });
  // cut(true): the live connection drops and cannot come back (a phone that sleeps), while plain requests still answer; cut(false) lets it come back
  return new Promise((r) => srv.listen(0, "127.0.0.1", () => { cleanups.push(() => srv.close()); r("http://127.0.0.1:" + srv.address().port); }));
}
async function chrome() {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), "byx-flows-ui-"));
  const b = cp.spawn(findBrowser(), ["--headless=new", "--remote-debugging-port=0", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-gpu", "--hide-scrollbars", "--force-device-scale-factor=1", "about:blank"], { stdio: "ignore" });
  let ws = null; for (let i = 0; i < 400 && !ws; i++) { await sleep(100); try { const l = fs.readFileSync(path.join(profile, "DevToolsActivePort"), "utf8").split("\n"); if (l[1]) ws = "ws://127.0.0.1:" + l[0].trim() + l[1].trim(); } catch { /* not yet */ } }
  if (!ws) throw new Error("Chrome did not start");
  const cdp = await connect(ws, { timeoutMs: 60000 });
  cleanups.push(async () => { try { cdp.close(); } catch {} b.kill(); await removeProfile(profile, b); });
  return cdp;
}
async function page(cdp, origin, w = 1280, h = 1000) {
  const { targetId } = await cdp.send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await cdp.send("Target.attachToTarget", { targetId, flatten: true });
  const S = (m, p = {}) => cdp.send(m, p, { sessionId, ms: 60000 });
  for (const d of ["Page", "Runtime", "Log"]) await S(d + ".enable");
  cdp.on("Runtime.exceptionThrown", (e, sid) => { if (sid === sessionId) consoleErrors.push(JSON.stringify(e.exceptionDetails).slice(0, 300)); });
  cdp.on("Log.entryAdded", (e, sid) => { if (sid === sessionId && e.entry.level === "error" && !e.entry.text.includes("closed before receiving a handshake")) consoleErrors.push(e.entry.text + " " + (e.entry.url || "")); });
  const size = (W, H, mobile = false) => S("Emulation.setDeviceMetricsOverride", { width: W, height: H, deviceScaleFactor: 1, mobile });
  await size(w, h);
  const ev = async (x) => { const r = await S("Runtime.evaluate", { expression: x, returnByValue: true, awaitPromise: true }); if (r.exceptionDetails) throw new Error(x.slice(0, 100) + ": " + JSON.stringify(r.exceptionDetails).slice(0, 300)); return r.result.value; };
  const until = async (x, ms = 20000) => { const end = Date.now() + ms; let v; while (Date.now() < end) { v = await ev(x); if (v) return v; await sleep(120); } return v; };
  const find = (sel, txt, nth = 0) => "(() => [...document.querySelectorAll(" + JSON.stringify(sel) + ")].filter((e) => e.offsetParent !== null && (" + JSON.stringify(txt || "") + " === '' || e.textContent.trim() === " + JSON.stringify(txt || "") + "))[" + nth + "])()";
  const click = async (sel, txt, nth) => {
    const f = find(sel, txt, nth);
    if (!(await until("!!" + f, 15000))) throw new Error("nothing to click: " + sel + " " + txt + " on " + (await ev("location.hash")) + " :: " + (await ev("document.body.innerText")).slice(0, 1200));
    await ev(f + ".scrollIntoView({block:'center'})"); await sleep(120);
    const r = await ev("(() => { const b = " + f + ".getBoundingClientRect(); return { x: b.left + b.width / 2, y: b.top + b.height / 2 }; })()");
    await S("Input.dispatchMouseEvent", { type: "mouseMoved", ...r });
    await S("Input.dispatchMouseEvent", { type: "mousePressed", ...r, button: "left", buttons: 1, clickCount: 1 }); await S("Input.dispatchMouseEvent", { type: "mouseReleased", ...r, button: "left", clickCount: 1 });
    await sleep(250);
  };
  /** a click on a button that may still move: wait until it is enabled, in the same place twice and on top there, then click. -> whether the click reached it */
  const clickSteady = async (sel, txt) => {
    const f = find(sel, txt);
    const spot = "(() => { const e = " + f + "; if (!e || e.disabled) return null; const r = e.getBoundingClientRect(), x = r.left + r.width / 2, y = r.top + r.height / 2; const h = document.elementFromPoint(x, y); return h && (h === e || e.contains(h)) ? { x, y } : null; })()";
    let at = null;
    for (const end = Date.now() + 20000; !at;) {
      if (await ev("!!" + f)) await ev(f + ".scrollIntoView({block:'center'})");
      const a = await ev(spot); await sleep(200); const b = await ev(spot);
      if (a && b && a.x === b.x && a.y === b.y) at = b;
      else if (Date.now() > end) throw new Error("never ready to click: " + sel + " " + txt + " :: " + (await ev("document.body.innerText")).slice(0, 1200));
    }
    await ev("(() => { window.__landed = false; " + f + ".addEventListener('click', () => { window.__landed = true; }, { capture: true, once: true }); })()");
    await S("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
    await S("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button: "left", buttons: 1, clickCount: 1 }); await S("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button: "left", clickCount: 1 });
    return ev("window.__landed");
  };
  const fill = async (sel, text, nth = 0) => { const f = find(sel, "", nth); if (!(await until("!!" + f))) throw new Error("no field " + sel); await ev("(() => { const e = " + f + "; e.scrollIntoView({block:'center'}); e.focus(); e.select && e.select(); })()"); await S("Input.insertText", { text }); await sleep(80); };
  const go = async (hash) => { await ev("location.hash = " + JSON.stringify(hash)); await sleep(500); };
  const text = () => ev("document.body.innerText");
  const pick = async (label, choice, nth = 0) => {
    await click("button.pkb[aria-label^=" + JSON.stringify(label) + "]", "", nth); await sleep(250);
    const opts = await ev("[...document.querySelectorAll('[role=option]')].map((e) => ({ t: e.textContent.trim(), off: e.getAttribute('aria-disabled') === 'true' || e.disabled === true || e.classList.contains('off') }))");
    if (choice) { const o = opts.find((x) => x.t.startsWith(choice)); if (!o) throw new Error("no option " + choice + " in " + JSON.stringify(opts)); await click("[role=option]", o.t); }
    else { await S("Input.dispatchKeyEvent", { type: "keyDown", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); await S("Input.dispatchKeyEvent", { type: "keyUp", key: "Escape", code: "Escape", windowsVirtualKeyCode: 27 }); await sleep(150); }
    return opts;
  };
  await S("Page.navigate", { url: origin + "/v2/" });
  // drawn, and past the console's own choice of its first page, which would replace the one a test goes to
  if (!(await until("location.hash.length > 2 && !!document.querySelector('nav.sb-nav a[data-dest=fleet]')", 60000))) throw new Error("the console was not drawn: " + (await text()).slice(0, 600));
  return { ev, until, click, clickSteady, fill, go, text, pick, size, S };
}
const has = (s) => "document.body.innerText.includes(" + JSON.stringify(s) + ")";
const layout = "(() => { const small = [...document.querySelectorAll('.flows button, .flows a.btn, .flows input:not([type=checkbox]), .flw-set button, .flw-set input:not([type=checkbox])')].filter((e) => e.offsetParent !== null).map((e) => [e.textContent.trim() || e.getAttribute('aria-label') || e.placeholder, Math.round(e.getBoundingClientRect().height)]).filter((x) => x[1] < 44 && x[0] !== 'Turn Workflows on'); return { over: document.documentElement.scrollWidth - innerWidth, inner: [...document.querySelectorAll('.flows *, .flw-set *')].filter((e) => e.offsetParent !== null && e.getBoundingClientRect().right > innerWidth + 1).length, small }; })()";
const git = (dir, ...a) => cp.execFileSync("git", ["-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", ...a], { stdio: "pipe" }).toString();
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

async function journey() {
  const cdp = await chrome();
  const s = await flowServer(t, { on: false });
  git(s.project, "init", "-q"); fs.writeFileSync(path.join(s.project, "a.txt"), "a\n"); git(s.project, "add", "."); git(s.project, "commit", "-qm", "one");
  const p = await page(cdp, await proxy(s));
  const base = await p.text();
  ok("the console opened", base.length > 50, base);
  ok("off: no Workflows in the sidebar", !(await p.ev("!!document.querySelector('a[href=\"#/flows\"]')")));
  await p.go("#/flows"); ok("off: the page says it is off", await p.until(has("Workflows are off")));
  await p.go("#/settings/flows"); await p.until(has("Workflows are billed per use"));
  ok("settings: billed per use note", await p.ev(has("Workflows are billed per use")));
  await p.click(".flw-set [role=switch], .flw-set input[type=checkbox], .flw-set .sw");
  ok("on: the sidebar entry shows", await p.until("!!document.querySelector('a[href=\"#/flows\"]')", 8000));
  await p.fill("input[name=flw-label]", "Test key"); await p.fill("input[name=flw-key]", KEY); await p.click("button", "Add key");
  ok("key added, shown as set only", await p.until(has("Key set"), 8000) && !(await p.ev("document.documentElement.outerHTML.includes(" + JSON.stringify(KEY) + ")")));

  await p.fill("input[name=flw-label]", "Plan"); await p.fill("input[name=flw-key]", ["sk", "ant", "oat01"].join("-") + "-" + "x".repeat(60)); await p.click("button", "Add key");
  ok("a plan token is refused in words", await p.until(has("Claude plan token"), 8000), await p.text());

  await p.ev("(() => { document.querySelector('.flw-set .set-err').dataset.old = '1'; const f = document.querySelector('input[name=flw-label]'); f.focus(); f.setSelectionRange(2, 2); [...document.querySelectorAll('.flw-set button')].find((b) => b.textContent === 'Add key').click(); })()");
  ok("a redraw leaves the cursor where it was", await p.until("!!document.querySelector('.flw-set .set-err:not([data-old])')", 8000) && (await p.ev("document.activeElement.name + ':' + document.activeElement.selectionStart")) === "flw-label:2", await p.ev("document.activeElement.outerHTML.slice(0, 200)"));

  part("the example");
  // the example, start to finish
  await p.go("#/flows"); await p.click("a", "Edit"); await p.until("!!document.querySelector('.flw-builder')");
  const opts = await p.pick("Account");
  ok("plan accounts greyed out: Claude, Codex, Copilot", ["Alpha", "Cx", "Cop"].every((n) => opts.some((o) => o.t.startsWith(n) && o.off)), JSON.stringify(opts));
  const modes = await p.pick("Permissions");
  ok("Bypass is absent while Byx does not allow it", !modes.some((o) => /bypass/i.test(o.t)), JSON.stringify(modes));
  await p.pick("Account", "API key", 0); await p.pick("Account", "API key", 1);
  await p.fill("input[list=flw-projects]", s.project);
  await p.fill(".flw-step input[placeholder='npm test']", "node -e \"process.exit(0)\"");
 await p.click("button", "Save");
  ok("saved, back on the list", await p.until("location.hash === '#/flows'", 8000), await p.text());
  await p.fill("input[placeholder='The task (optional)']", "Add a line"); await p.click("button", "Start");
  ok("it stops for approval", await p.until(has("Approve to continue"), 20000), await p.text());
 const before = s.starts().length; await sleep(800); ok("nothing runs while it waits", s.starts().length === before);
  ok("the approval card shows the output of the step before it, above the buttons", await p.ev("!!document.querySelector('.flw-ask pre') && document.querySelector('.flw-ask pre').textContent.includes('done') && !!(document.querySelector('.flw-ask pre').compareDocumentPosition(document.querySelector('.flw-ask button')) & Node.DOCUMENT_POSITION_FOLLOWING)"), await p.text());
  await p.click("button", "Approve");
  ok("example finished", await p.until("[...document.querySelectorAll('.flw-line')].some((e) => e.innerText.includes('Done'))", 20000), await p.text());
  ok("the last step's output is open when the run has ended", await p.until("!![...document.querySelectorAll('.flw-steps details')].pop()?.open", 5000), await p.text());
  ok("cost is shown", /About \$0\.0\d of \$5\.00/.test(await p.text()), await p.text());
  ok("the project folder is untouched", git(s.project, "status", "--short").trim() === "", git(s.project, "status", "--short"));

  await p.click("button", "Remove worktree"); ok("remove worktree names unsaved work", await p.until(has("made-by-step.txt"), 6000), await p.text());
  await p.click("button", "Remove"); ok("worktree removed", await p.until(has("(removed)"), 8000), await p.text());

  part("permission, stop and limit");
  const state = await s.state(), key = "key:" + state.keys[0].id;
  const make = async (name, prompt, extra = {}) => s.def([{ kind: "ai", name: "Work", account: key, mode: "default", prompt, ...extra }], { name });
  const start = async (name) => { await p.go("#/settings"); await p.go("#/flows"); await p.until(has(name)); const i = await p.ev("[...document.querySelectorAll('.flows .flw-step')].findIndex((e) => e.querySelector('b').textContent === " + JSON.stringify(name) + ")"); await p.click("button", "Start", i); await p.until("location.hash.startsWith('#/flows/run/')"); return p.ev("location.hash.split('/').pop()"); };

  await make("Asker", "ASK"); await start("Asker");
  ok("permission: the action is shown", await p.until(has("The step asks to use Bash"), 20000) && (await p.ev(has("echo hi"))), await p.text());
  await p.click("button", "Allow"); { const id = await p.ev("location.hash.split('/').pop()"); const r = await s.until(id, (x) => x.state === "done"); ok("Allow lets it through", /answered allow/.test(r.steps[0].output), JSON.stringify(r.steps[0])); }
  const idr = await start("Asker"); await p.until(has("The step asks to use Bash"), 20000); await p.click(".flw-ask button", "Refuse");
  const refused = await s.until(idr, (r) => r.state === "done"); ok("Refuse tells the step no", /answered deny/.test(refused.steps[0].output), JSON.stringify(refused.steps[0]));

  await make("Hanger", "HANG"); await start("Hanger"); const n = s.starts().length; for (let i = 0; i < 100 && !((s.starts().at(-1) || {}).prompt || "").includes("HANG"); i++) await sleep(100);
  const pid = s.starts().at(-1).pid; await p.until(has("Running")); await p.click("button", "Stop");
  ok("Stop: the page says stopped", await p.until(has("Stopped"), 8000), await p.text()); for (let i = 0; i < 100 && alive(pid); i++) await sleep(100); ok("Stop: the process is gone", !alive(pid));

  await make("Spender", "SPEND"); const ids = await start("Spender");
  ok("limit: it pauses and asks", await p.until(has("The run reached its limit"), 20000), await p.text());
  const sess = s.starts().at(-1).args; await p.click("button", "Add $5.00 more");
  const more = await s.until(ids, (r) => r.state === "done" || r.state === "failed"); const again = s.starts().at(-1).args;
  ok("Add more: same session carries on", more.state === "done" && again.includes("--resume") && again[again.indexOf("--resume") + 1] === sess[sess.indexOf("--session-id") + 1], JSON.stringify(more).slice(0, 500));

  for (const [w, say] of [["BADKEY", "The API key was not accepted"], ["NOCREDIT", "no credit left"]]) { await make(w + " flow", w); const c = s.starts().length; await start(w + " flow"); ok(w + ": plain message, run stops", await p.until(has(say), 20000), await p.text()); await sleep(1200); ok(w + ": no second process", s.starts().length === c + 1, s.starts().length - c); }

  part("the dropped connection");
  // the connection drops while a run works: the open page reads the run again when it is back, and when the page is looked at again
  {
    const wait = "node -e \"const f=require('fs');setInterval(()=>{if(f.existsSync('go'))process.exit(0)},100)\"", go = path.join(s.project, "go");
    for (const [how, back] of [["on reconnect", () => cut(false)], ["when looked at again", () => p.ev("document.dispatchEvent(new Event('visibilitychange'))")]]) {
      fs.rmSync(go, { force: true });
      await s.def([{ kind: "check", name: "Wait", command: wait }, { kind: "approval", name: "Look" }], { name: "Sleeper " + how, worktree: false });
      const id = await start("Sleeper " + how); await p.until(has("Running"));
      cut(true); await sleep(500); fs.writeFileSync(go, "");
      await s.until(id, (r) => r.state === "waiting"); await sleep(800);
      ok(how + ": the dropped page has not heard of it", !(await p.ev(has("Approve to continue"))), await p.text());
      await back();
      ok(how + ": the question shows without leaving the page", await p.until(has("Approve to continue: Look"), 40000), await p.text());
      cut(false); await p.until("document.querySelector('.conn-bar').hidden");      // the "connection lost" bar above the page goes when it is back and everything moves up: a press measured before that lands beside the button
      ok(how + ": the click reached 'Refuse and stop'", await p.clickSteady(".flw-ask button", "Refuse and stop"), await p.text()); await s.until(id, (r) => r.state === "stopped");
    }
  }

  part("double press and refusals");
  // a double press answers once
  { const d = await s.def([{ kind: "approval", name: "First" }, { kind: "approval", name: "Second" }], { name: "Twice", worktree: false }); void d; await p.go("#/settings"); await p.go("#/flows"); await p.until(has("Twice"));
    const i = await p.ev("[...document.querySelectorAll('.flows .flw-step')].findIndex((e) => e.querySelector('b').textContent === 'Twice')"); const runsBefore = (await s.state()).runs.length;
    await p.ev("(() => { const b = [...document.querySelectorAll('.flows .flw-step')][" + i + "].querySelector('.flw-key button'); b.click(); b.click(); })()"); await p.until("location.hash.startsWith('#/flows/run/')"); await sleep(600);
    ok("a double press on Start makes one run", (await s.state()).runs.length === runsBefore + 1, (await s.state()).runs.length - runsBefore);
    await p.until(has("Approve to continue: First")); await p.ev("(() => { const b = [...document.querySelectorAll('.flw-ask button')].find((x) => x.textContent === 'Approve'); b.click(); b.click(); })()"); await sleep(1000);
    ok("a double press on Approve approves one step", await p.ev(has("Approve to continue: Second")), await p.text()); await p.click(".flw-ask button", "Refuse and stop"); }
  // the server refuses by itself
  for (const a of ["alpha", "cx", "cop", "nobody", ""]) { const d = await s.def([{ kind: "ai", name: "Work", account: a, mode: "default", prompt: "hi" }], { name: "Plan " + a }); const c = s.starts().length, r = await s.flows({ op: "start", defId: d.id }); ok("server refuses account '" + a + "' at start", r.status === 400 && /API key/.test(r.json.error) && s.starts().length === c, r.body); await s.flows({ op: "delete", id: d.id }); }
  { const d = await s.def([{ kind: "ai", name: "One", account: key, mode: "default", prompt: "hi" }, { kind: "approval", name: "Ok" }, { kind: "ai", name: "Two", account: key, mode: "default", prompt: "hi" }], { name: "Removed key" });
    const r = await s.flows({ op: "start", defId: d.id }); const held = await s.until(r.json.run.id, (x) => x.state === "waiting"); const c = s.starts().length; await s.flows({ op: "removeKey", id: key.slice(4) }); await s.flows({ op: "approve", id: r.json.run.id, ask: held.wait.ask }); const e = await s.until(r.json.run.id, (x) => x.state !== "running" && x.state !== "waiting"); ok("key gone before step two: stopped, nothing started", e.state === "stopped" && s.starts().length === c, JSON.stringify(e).slice(0, 400)); }
  { const r = await s.flows({ op: "save", def: { name: "By", project: s.project, steps: [{ kind: "ai", name: "Work", account: key, mode: "bypassPermissions", prompt: "hi" }] } }); const k2 = (await s.flows({ op: "addKey", label: "Second", key: KEY })).json.key.id; if (r.json.ok) { const d = r.json.def; d.steps[0].account = "key:" + k2; const sv = await s.flows({ op: "save", def: d }); const st = await s.flows({ op: "start", defId: sv.json.def.id }); ok("server refuses Bypass while Byx does not allow it", st.status === 400 && /[Bb]ypass/.test(st.json.error), st.body); } else ok("server refuses Bypass while Byx does not allow it", /[Bb]ypass/.test(r.json.error), r.body); }

  part("three widths");
  for (const [w, h] of [[390, 844], [768, 1024], [1440, 900]]) for (const r of ["#/flows", "#/flows/edit/new", "#/flows/run/" + ids, "#/settings/flows"]) { await p.size(w, h, w < 700); await p.go(r); await sleep(500); const l = await p.ev(layout); ok("layout " + w + " " + r.replace(ids, "<id>") + ": no sideways overflow", l.over <= 0 && l.inner === 0, JSON.stringify(l)); if (w === 390) { ok("layout 390 " + r.replace(ids, "<id>") + ": 44px targets", !l.small.length, JSON.stringify(l.small)); } }

  const dump = fs.readdirSync(s.home); let leak = [];
  (function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.isFile() && e.name !== "flow-keys.json") { try { if (fs.readFileSync(f, "utf8").includes(KEY)) leak.push(path.relative(s.home, f)); } catch {} } } })(s.home);
  ok("the key is in no other file of the server", !leak.length, leak.join(", ")); ok("the key is not in the server's output or answers", !s.output().includes(KEY) && !JSON.stringify(await s.state()).includes(KEY)); ok("the key is in no process argument", !JSON.stringify(s.starts()).includes(KEY));

  part("Bypass");
  // a Byx that allows Bypass
  const b = await flowServer(t, { env: { BYX_ALLOW_BYPASS: "1" } }); const bk = await b.key(); await b.def([{ kind: "ai", name: "Work", account: "key:" + bk, mode: "default", prompt: "hi" }], { name: "Byp", worktree: false });
  const q = await page(cdp, await proxy(b)); await q.go("#/flows"); await q.until(has("Byp"));
  const bi = await q.ev("[...document.querySelectorAll('.flows .flw-step')].findIndex((e) => e.querySelector('b').textContent === 'Byp')"); await q.click("a", "Edit", bi); await q.until("!!document.querySelector('.flw-builder')");
  await q.pick("Permissions", "Bypass"); ok("Bypass: offered when allowed, with the plain warning", await q.until(has("Bypass is not a sandbox"), 5000), await q.text()); await q.click("button", "Save"); await q.until("location.hash === '#/flows'"); await sleep(400); await q.click("button", "Start", bi);
  await q.until("location.hash.startsWith('#/flows/run/')"); ok("Bypass: the run finishes", await q.until("[...document.querySelectorAll('.flw-line')].some((e) => e.innerText.includes('Done'))", 20000), await q.text());
  const ba = b.starts().at(-1).args; ok("Bypass: the step really ran with it", ba[ba.indexOf("--allowedTools") + 1].split(",").includes("Bash"), JSON.stringify(ba));
  consoleErrors = [...new Set(consoleErrors)].filter((x) => !/status of 400 .*\/api\/v2\/flows$/.test(x));      // a refused press answers 400 on purpose
  ok("no console errors", !consoleErrors.length, consoleErrors.join(" | "));
}

test("Workflows in a real browser: the switch, a key, the example, every question, the limit, the refusals and the three widths", { skip: SKIP, timeout: 170000 }, async (tc) => {
  // a run that is out of time never gets to the lines below
  tc.signal.addEventListener("abort", () => { if (partName !== "done") console.error(partTimes()); });
  try { await journey(); } catch (e) { failed.push("the journey ran to its end <- " + e.stack); }
  finally { for (const c of cleanups.reverse()) { try { await c(); } catch { /* gone */ } } }
  if (failed.length) console.error(partTimes());
  partName = "done";
  assert.deepEqual(failed, []);
});
