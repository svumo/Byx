"use strict";
// Headless Chromium for the stress harness, over the DevTools protocol (v2/cdp.js). One browser, any number of pages; each page sends the identity headers the
// whois stub knows (a tailnet login and address, as tailscale serve would) and carries the unlock cookie of scripts/stress/run.js login.
//   const B = await launch({ bin, port, kind, base });  const pg = await B.page({ base, cookie, width, height, mobile });  await pg.goto("#/fleet");  await pg.eval("1+1");  await B.close();
const fs = require("fs"), cp = require("child_process"), http = require("http");
const cdp = require("../../v2/cdp.js");
const CP = require("../../server/chrome-profile");      // the profile folder is a fixed one per purpose (chrome-profile.js: a new folder per launch costs a failed Windows logon)
const ID = { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.1.1.1" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const getJson = (url) => new Promise((res, rej) => http.get(url, (r) => { let s = ""; r.on("data", (d) => (s += d)); r.on("end", () => { try { res(JSON.parse(s)); } catch (e) { rej(e); } }); }).on("error", rej));

async function launch({ bin = "/usr/bin/chromium", port = 9333, kind = "stress", base, args = [] } = {}) {
  // The browser runs inside withProfile (its lock is held until close()), on the folder withProfile hands over.
  let started, failed, done; const up = new Promise((a, b) => { started = a; failed = b; }), closed = new Promise((a) => (done = a));
  CP.withProfile(kind, async (profile) => {
    const proc = cp.spawn(bin, ["--headless=new", "--remote-debugging-port=" + port, "--remote-debugging-address=127.0.0.1", "--user-data-dir=" + profile, "--no-first-run", "--no-default-browser-check",
      "--disable-dev-shm-usage", "--disable-gpu", "--disable-extensions", "--disable-background-networking", "--disable-component-update", "--mute-audio", ...args, "about:blank"], { stdio: "ignore" });
    let v = null;
    for (let i = 0; i < 100 && !v; i++) { await sleep(200); try { v = await getJson("http://127.0.0.1:" + port + "/json/version"); } catch { /* not yet */ } }
    if (!v) { try { proc.kill(); } catch { /* gone */ } throw new Error("chromium did not start"); }
    started({ proc, ver: v }); await closed; try { proc.kill(); } catch { /* gone */ }
  }, { base }).catch(failed);
  const { proc, ver } = await up;
  const b = await cdp.connect(ver.webSocketDebuggerUrl, { timeoutMs: 30000 });
  async function page({ base, cookie, width = 1280, height = 900, mobile = false, headers = {} }) {
    const { targetId } = await b.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await b.send("Target.attachToTarget", { targetId, flatten: true });
    const send = (m, p = {}, ms) => b.send(m, p, { sessionId, ...(ms ? { ms } : {}) });
    const on = (ev, fn) => b.on(ev, (p, sid) => { if (sid === sessionId) fn(p); });
    const errors = [], bad = [];
    on("Runtime.exceptionThrown", (p) => errors.push("exception: " + ((p.exceptionDetails && (p.exceptionDetails.exception && p.exceptionDetails.exception.description || p.exceptionDetails.text)) || "").slice(0, 300)));
    on("Runtime.consoleAPICalled", (p) => { if (p.type === "error" || p.type === "assert") errors.push("console." + p.type + ": " + (p.args || []).map((a) => a.value != null ? String(a.value) : a.description || "").join(" ").slice(0, 300)); });
    on("Log.entryAdded", (p) => { if (p.entry && p.entry.level === "error") errors.push("log: " + String(p.entry.text).slice(0, 200) + (p.entry.url ? " " + p.entry.url : "")); });
    on("Network.responseReceived", (p) => { if (p.response && p.response.status >= 400) bad.push(p.response.status + " " + p.response.url); });
    await send("Runtime.enable"); await send("Log.enable"); await send("Network.enable"); await send("Page.enable");
    await send("Network.setExtraHTTPHeaders", { headers: { ...ID, ...headers } });
    if (cookie) { const [name, ...v] = cookie.split("="); await send("Network.setCookie", { name, value: v.join("="), url: base, httpOnly: true }); }
    await send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile });
    if (mobile) await send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    const evalJs = async (expr, ms) => { const r = await send("Runtime.evaluate", { expression: expr, returnByValue: true, awaitPromise: true }, ms); if (r.exceptionDetails) throw new Error("eval: " + (r.exceptionDetails.exception && r.exceptionDetails.exception.description || r.exceptionDetails.text)); return r.result && r.result.value; };
    const pg = {
      sessionId, targetId, send, on, errors, bad, eval: evalJs,
      async load(hash = "") { await send("Page.navigate", { url: base + "/" + hash }); await sleep(2500); },
      async goto(hash, wait = 2000) { await evalJs("location.hash = " + JSON.stringify(hash) + "; true"); await sleep(wait); },
      async shot(file) { const r = await send("Page.captureScreenshot", { format: "png" }, 30000); fs.writeFileSync(file, Buffer.from(r.data, "base64")); },
      async offline(on) { await send("Network.emulateNetworkConditions", { offline: !!on, latency: 0, downloadThroughput: -1, uploadThroughput: -1 }); },
      close: () => b.send("Target.closeTarget", { targetId }).catch(() => {}),
    };
    return pg;
  }
  return { proc, b, page, close: async () => { try { b.close(); } catch { /* gone */ } try { proc.kill(); } catch { /* gone */ } done(); await sleep(500); } };
}
module.exports = { launch, ID, sleep };
