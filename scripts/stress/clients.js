#!/usr/bin/env node
"use strict";
// Browser load clients for the stress harness: one headless Chromium with --pages pages against the test instance (scripts/stress/run.js start + login). Page i shows
// chat ids[i] in the console, and every page also subscribes to ALL the given terminals the way the console does: one /term-ws per terminal (the raw stream) and one /ws
// with v2_term_open for each (status and items). The replay driver (scripts/stress/agent.js) stamps its spinner with @@<seq>:<ms>@@, so each page times output to frame.
//   node scripts/stress/clients.js --ids t1,t2,t3,t4 [--pages 3] [--cdp 9333] [--root <dir>] [--session session-<tag>.json]
// Each page also times a small request (GET /ver) every 2 s: how responsive Byx feels whatever the agents print (a real CLI's output carries no stamps).
// Every 5 s it appends a line to <root>/out/clients.jsonl. It reads commands from <root>/out/clients.ctl (one per line, the file is removed once read):
//   reset              start the measuring window again (latency samples, frame counts)
//   blip <ms>          every page goes offline for <ms> (DevTools network emulation; open sockets are left to the server side to cut, see run.js)
//   unsub <id>         stop watching a terminal (its probes close, a page showing it moves to the Fleet), so it can go idle unviewed
//   stop               write a final summary (<root>/out/clients-final.json) and exit
const fs = require("fs"), path = require("path");
const { launch, sleep } = require("./browser.js");
const argv = process.argv.slice(2), opt = {}; for (let i = 0; i < argv.length; i += 2) opt[argv[i].replace(/^--/, "")] = argv[i + 1];
const ROOT = path.resolve(opt.root || path.join(__dirname, "..", "..", ".."));
const OUT = path.join(ROOT, "out"), CTL = path.join(OUT, "clients.ctl"), LOG = path.join(OUT, "clients.jsonl");
const ses = JSON.parse(fs.readFileSync(path.join(ROOT, "inst", opt.session || "session.json"), "utf8"));
const base = "http://127.0.0.1:" + ses.port, ids = String(opt.ids || "").split(",").filter(Boolean), pages = Number(opt.pages || 3);

const PROBE = String.raw`(() => {
  if (window.__st) return true;
  const S = { lat: [], all: [], frames: 0, bytes: 0, v2: 0, reconnects: 0, open: {}, v2open: false, items: {}, since: Date.now(), socks: {} };
  const strip = (s) => s.replace(/\x1b\[[0-9;?]*[ -\/]*[@-~]|\x1b[\]P^_][^\x07\x1b]*(\x07|\x1b\\)|\x1b[@-Z\\-_]/g, "");
  const seen = new Set(), wsUrl = (p) => (location.protocol === "https:" ? "wss://" : "ws://") + location.host + p;
  function term(id) {
    let ws, carry = "", alive = true;
    const go = () => { if (!alive) return; ws = new WebSocket(wsUrl("/term-ws?id=" + id));
      ws.onopen = () => { S.open[id] = true; };
      ws.onmessage = (e) => { const now = Date.now(); S.frames++; S.bytes += e.data.length; let m; try { m = JSON.parse(e.data); } catch { return; }
        if (m.type !== "out") return; const text = carry + strip(String(m.data || "")); let last = 0;
        for (const x of text.matchAll(/@@(\d+):(\d{13})@@/g)) { last = x.index + x[0].length; const k = id + ":" + x[1] + ":" + x[2]; if (seen.has(k)) continue; seen.add(k); const d = now - Number(x[2]); S.lat.push(d); S.all.push(d); }
        carry = text.slice(Math.max(last, text.length - 40)); };
      ws.onclose = () => { S.open[id] = false; if (alive) { S.reconnects++; setTimeout(go, 1000); } };
      ws.onerror = () => {};
    };
    go(); return { close() { alive = false; try { ws.close(); } catch {} } };
  }
  let v2, v2alive = true; const watched = new Set();
  function v2go() { if (!v2alive) return; v2 = new WebSocket(wsUrl("/ws")); let csrf = "";
    v2.onmessage = (e) => { S.v2++; let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === "csrf") { csrf = m.token; S.v2open = true; for (const id of watched) v2.send(JSON.stringify({ type: "v2_term_open", id, limit: 50, csrf })); }
      if (m.type === "v2_term_snapshot" && m.id) S.items[m.id] = (m.items || []).length;
      if (m.type === "v2_term_items" && m.id) S.items[m.id] = (S.items[m.id] || 0) + (m.upserts || []).length; };
    v2.onclose = () => { S.v2open = false; if (v2alive) { S.reconnects++; setTimeout(v2go, 1000); } };
    v2.onerror = () => {};
    S.v2send = (o) => { try { v2.send(JSON.stringify({ ...o, csrf })); } catch {} };
  }
  S.watch = (list) => { for (const id of list) { watched.add(id); S.socks[id] = term(id); } v2go(); };
  S.unwatch = (id) => { watched.delete(id); if (S.socks[id]) S.socks[id].close(); delete S.socks[id]; if (S.v2send) S.v2send({ type: "v2_term_close", id }); };
  const q = (xs, p) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p / 100 * s.length))]; };
  S.rtt = []; S.rttAll = []; setInterval(async () => { const t = performance.now(); try { await fetch("/ver", { cache: "no-store" }); const d = Math.round(performance.now() - t); S.rtt.push(d); S.rttAll.push(d); } catch { /* offline */ } }, 2000);      // the page asking the server something small: how responsive Byx feels, with any agent
  S.take = () => { const w = S.lat; S.lat = []; const rw = S.rtt; S.rtt = []; const dom = document.querySelectorAll(".row.u, .row.a, details.tools").length;
    return { rtt: { n: rw.length, p50: q(rw, 50), max: rw.length ? Math.max(...rw) : null, cumP99: q(S.rttAll, 99), cumMax: S.rttAll.length ? Math.max(...S.rttAll) : null }, n: w.length, p50: q(w, 50), p99: q(w, 99), max: w.length ? Math.max(...w) : null, cum: { n: S.all.length, p50: q(S.all, 50), p99: q(S.all, 99), max: S.all.length ? Math.max(...S.all) : null },
      frames: S.frames, bytes: S.bytes, v2: S.v2, reconnects: S.reconnects, open: Object.values(S.open).filter(Boolean).length, v2open: S.v2open, items: S.items, dom, hash: location.hash,
      offline: !!document.querySelector(".conn--off, .offline, [data-conn=closed]"), heap: performance.memory ? performance.memory.usedJSHeapSize : null }; };
  S.reset = () => { S.lat = []; S.all = []; S.rttAll = []; S.frames = 0; S.bytes = 0; S.v2 = 0; S.reconnects = 0; S.since = Date.now(); };
  window.__st = S; return true;
})()`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const B = await launch({ port: Number(opt.cdp || 9333), kind: "stress-clients", base: path.join(ROOT, "chrome") });
  const P = [];
  for (let i = 0; i < pages; i++) {
    const pg = await B.page({ base, cookie: ses.cookie, width: 1280, height: 900 });
    await pg.load("#/sessions/" + (ids[i % ids.length] || ""));
    await pg.eval(PROBE); await pg.eval("__st.watch(" + JSON.stringify(ids) + "); true");
    P.push(pg);
  }
  let stop = false, t0 = Date.now();
  const final = [];
  while (!stop) {
    await sleep(5000);
    let cmds = []; try { cmds = fs.readFileSync(CTL, "utf8").split("\n").map((s) => s.trim()).filter(Boolean); fs.unlinkSync(CTL); } catch { /* none */ }
    for (const c of cmds) {
      const [k, a] = c.split(/\s+/);
      if (k === "reset") { for (const pg of P) await pg.eval("__st.reset(); true").catch(() => {}); t0 = Date.now(); }
      if (k === "blip") { const ms = Number(a || 10000); for (const pg of P) await pg.offline(true).catch(() => {}); fs.appendFileSync(LOG, JSON.stringify({ t: Date.now(), event: "offline", ms }) + "\n"); await sleep(ms); for (const pg of P) await pg.offline(false).catch(() => {}); fs.appendFileSync(LOG, JSON.stringify({ t: Date.now(), event: "online" }) + "\n"); }
      if (k === "unsub") { for (const pg of P) { await pg.eval("__st.unwatch(" + JSON.stringify(a) + "); if (location.hash.endsWith('/' + " + JSON.stringify(a) + ")) location.hash = '#/fleet'; true").catch(() => {}); } }
      if (k === "stop") stop = true;
    }
    const rows = [];
    for (const pg of P) { try { rows.push({ ...(await pg.eval("__st.take()", 10000)), errors: pg.errors.length }); } catch (e) { rows.push({ error: String(e.message).slice(0, 120) }); } }
    const line = { t: Date.now(), since: t0, pages: rows };
    fs.appendFileSync(LOG, JSON.stringify(line) + "\n");
    if (stop) final.push(line);
  }
  const errs = P.map((pg) => pg.errors.slice(-10));
  fs.writeFileSync(path.join(OUT, "clients-final.json"), JSON.stringify({ final: final[0], errors: errs, failed: P.map((pg) => pg.bad.slice(-10)) }, null, 1));
  await B.close();
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
