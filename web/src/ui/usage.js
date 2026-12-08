// Settings › Server usage (#/settings/usage, Web console only; spec 6.9, concept #prefs setSec = usage): how loaded this machine is. On top the concept's summary
// (CPU, memory and network cards with sparklines; disk, busiest programs, terminals with a Fleet link), then today's detail below it (build choice: kept, so nothing
// the page showed before is lost). GET /api/v2/server-usage paints the page (the current sample plus the last hour), then the
// read-only v2_server_usage_sub asks the server for a live sample every 5 s and a minute point once a minute while the page is open (v2/server-usage.js). Leaving the page
// sends on:false, so the server's live tick can stop. Each section shows only what this machine's reader can give (caps) and what the sample has.
// Everything the server sends goes in as text or as whole numbers in a sparkline; a process is its program name and user only, never its command line.
import { h } from "../lib/dom.js";
import { byxText } from "../lib/brand.js";
import { meter, segmented, card, item } from "../components.js";
import { getJson } from "../lib/socket.js";
import { fmtBytes, fmtRate, fmtPct, fmtUptime, levelOf, minuteSeries, mergeLive, mergeMinute, sortProcs, diskRows, psiRows } from "../lib/usageData.js";
import { sparkline } from "./spark.js";

const ok = (n) => typeof n === "number" && Number.isFinite(n);
const pctOf = (a, b) => (ok(a) && ok(b) && b > 0 ? (a / b) * 100 : null);

/** ws: the console's socket (send). bus: its event bus (v2_server_usage). nav(hash): go to a screen. */
export function createUsage({ ws, bus, nav = (hash) => { location.hash = hash; } } = {}) {
  const body = h("div", { class: "us-body" });
  const el = h("div", { class: "set-sec" }, body);      // a section of the Settings shell (ui/settings.js)
  let data = null, failed = false, on = false, subbed = false, gen = 0, sortBy = "cpu";

  bus.on("v2_server_usage", (m) => {
    if (!on || !data || !m) return;
    if (m.snapshot) data = mergeLive(data, m.snapshot);
    if (m.minute) data = mergeMinute(data, m.minute);
    draw();
  });

  // ---- small pieces
  const sec = (title, note, ...kids) => h("section", { class: "us-sec" }, h("div", { class: "us-sh" }, h("h2", { class: "set-h" }, title), note ? h("span", { class: "us-note" }, note) : null), ...kids);
  const tile = (label, value, sub, pct) => h("div", { class: "us-tile" }, h("span", null, label), h("b", null, value), sub ? h("small", null, sub) : null, ok(pct) ? meter(pct) : null);
  const kv = (k, v) => h("div", { class: "kv" }, h("span", null, k), h("b", null, v));
  const bar = (pct) => h("span", { class: "us-bar" }, meter(ok(pct) ? pct : 0), h("span", { class: "us-num us-" + levelOf(pct) }, fmtPct(pct)));
  const chart = (label, values, opts, legend) => h("div", { class: "us-chart" }, h("div", { class: "us-ch" }, h("span", null, label), legend ? h("span", { class: "us-leg" }, legend) : null), sparkline(values, { w: 600, h: 48, ...opts }));
  const chart2 = (label, a, b, names) => {      // two lines on one scale (in and out, read and write)
    const max = Math.max(1, ...[...a, ...b].filter(ok));
    return h("div", { class: "us-chart us-chart--2" }, h("div", { class: "us-ch" }, h("span", null, label), h("span", { class: "us-leg" }, h("i", { class: "us-k" }), names[0], h("i", { class: "us-k us-k--2" }), names[1], " · peak " + fmtRate(max))),
      h("div", { class: "us-stack" }, sparkline(a, { w: 600, h: 48, max }), sparkline(b, { w: 600, h: 48, max, cls: "spark--2" })));
  };
  /** A table that becomes one card per row below 899px: cols are [label, cell(row), class?]; the first column is the card's title. */
  function table(cols, rows, tmpl) {
    const t = h("div", { class: "ut", role: "table" },
      h("div", { class: "ut-r ut-head", role: "row" }, ...cols.map(([label, , cls]) => h("span", { class: "ut-c" + (cls ? " " + cls : ""), role: "columnheader" }, label))),
      ...rows.map((r) => h("div", { class: "ut-r", role: "row" }, ...cols.map(([label, cell, cls]) => { const v = cell(r); return h("span", { class: "ut-c" + (cls ? " " + cls : ""), role: "cell", "data-label": label }, v == null ? "–" : v); }))));
    t.style.setProperty("--cols", tmpl);
    return t;
  }

  // ---- sections
  function host(s) {
    const x = s.host || {};
    return h("p", { class: "set-p us-host" }, [x.name, x.kernel, x.cores ? x.cores + (x.cores === 1 ? " core" : " cores") : null, x.model].filter(Boolean).join(" · "));
  }
  function tiles(s, caps) {
    const m = s.mem || {};
    return h("div", { class: "us-tiles" },
      tile("CPU", fmtPct(s.cpu && s.cpu.pct), s.cpu && ok(s.cpu.iowait) ? "IO wait " + fmtPct(s.cpu.iowait) : null, s.cpu && s.cpu.pct),
      tile("Memory", fmtBytes(m.used), "of " + fmtBytes(m.total), pctOf(m.used, m.total)),
      tile("Swap", m.swapTotal ? fmtBytes(m.swapUsed) : "None", m.swapTotal ? "of " + fmtBytes(m.swapTotal) : null, m.swapTotal ? pctOf(m.swapUsed, m.swapTotal) : null),
      caps.load && s.load ? tile("Load", s.load[0].toFixed(2), s.load[1].toFixed(2) + " · " + s.load[2].toFixed(2) + " (5, 15 min)") : null,
      tile("Uptime", fmtUptime(s.host && s.host.uptimeS), s.procs ? s.procs.count + " processes, " + s.procs.running + " running" : null));
  }
  function cpuSec(s, caps, now) {
    const minute = data.history.minute, live = data.history.live;
    const cores = (s.cpu && s.cpu.cores) || [];
    const extra = s.cpu ? [ok(s.cpu.iowait) ? "IO wait " + fmtPct(s.cpu.iowait) : null, ok(s.cpu.steal) && s.cpu.steal > 0 ? "stolen " + fmtPct(s.cpu.steal) : null].filter(Boolean).join(" · ") : "";
    return sec("CPU", extra,
      h("div", { class: "us-charts" },
        chart("Last hour, per minute", minuteSeries(minute, "cpu", now), { max: 100 }, "peak " + fmtPct(Math.max(0, ...minute.map((p) => p.cpu).filter(ok)))),
        chart("Last 5 minutes, every 5 s", live.map((x) => x.cpu && x.cpu.pct), { max: 100 }, "now " + fmtPct(s.cpu && s.cpu.pct))),
      caps.cores && cores.length ? h("div", { class: "us-cores" }, ...cores.map((p, i) => h("div", { class: "us-core" }, h("span", { class: "mono" }, "cpu" + i), meter(ok(p) ? p : 0), h("b", { class: "us-num" }, fmtPct(p))))) : null);
  }
  function psiSec(s) {
    const rows = psiRows(s.psi); if (!rows.length) return null;
    return sec("Pressure", "share of time work waited for the resource",
      table([["Resource", (r) => r.name + " " + r.kind], ["10 s", (r) => bar(r.avg10)], ["1 min", (r) => fmtPct(r.avg60), "ut-n"], ["5 min", (r) => fmtPct(r.avg300), "ut-n"]], rows, "minmax(120px, 1fr) minmax(140px, 1.4fr) 80px 80px"));
  }
  function memSec(s, now) {
    const m = s.mem || {};
    return sec("Memory", fmtBytes(m.avail) + " available",
      h("div", { class: "us-split" },
        h("div", { class: "us-kv" }, kv("Used", fmtBytes(m.used) + " (" + fmtPct(pctOf(m.used, m.total)) + ")"), kv("Available", fmtBytes(m.avail)), kv("Cached", fmtBytes(m.cached)), kv("Buffers", fmtBytes(m.buffers)), kv("Total", fmtBytes(m.total)),
          m.swapTotal ? kv("Swap used", fmtBytes(m.swapUsed) + " of " + fmtBytes(m.swapTotal)) : kv("Swap", "none")),
        chart("Used, last hour", minuteSeries(data.history.minute, "memUsed", now), { max: m.total || undefined }, "of " + fmtBytes(m.total))));
  }
  function diskSec(s) {
    const rows = diskRows(s.disks); if (!rows.length) return null;
    return sec("Disks", null, table([["Mount", (r) => h("span", { class: "mono ut-t" }, r.mount)], ["File system", (r) => r.fs], ["Used", (r) => fmtBytes(r.used), "ut-n"], ["Free", (r) => fmtBytes(r.avail), "ut-n"], ["Size", (r) => fmtBytes(r.total), "ut-n"], ["Use", (r) => bar(r.pct)], ["Inodes", (r) => fmtPct(r.inodesPct), "ut-n"]],
      rows, "minmax(120px, 2fr) minmax(70px, 1fr) 90px 90px 90px minmax(120px, 1.4fr) 64px"));
  }
  function ioSec(s, now) {
    const rows = s.diskIo || []; if (!rows.length) return null;
    const mm = data.history.minute;
    return sec("Disk IO", null,
      chart2("Last hour, per minute", minuteSeries(mm, "rBps", now), minuteSeries(mm, "wBps", now), ["read", "write"]),
      table([["Device", (r) => h("span", { class: "mono ut-t" }, r.dev)], ["Read", (r) => fmtRate(r.rBps), "ut-n"], ["Write", (r) => fmtRate(r.wBps), "ut-n"], ["Busy", (r) => bar(r.util)]], rows, "minmax(100px, 1.4fr) 110px 110px minmax(140px, 1.4fr)"));
  }
  function netSec(s, now) {
    const n = s.net; if (!n) return null;
    const mm = data.history.minute;
    return sec("Network", "in " + fmtRate(n.total.rxBps) + " · out " + fmtRate(n.total.txBps),
      chart2("Last hour, per minute", minuteSeries(mm, "rxBps", now), minuteSeries(mm, "txBps", now), ["in", "out"]),
      n.ifaces.length ? table([["Interface", (r) => h("span", { class: "mono ut-t" }, r.name)], ["In", (r) => fmtRate(r.rxBps), "ut-n"], ["Out", (r) => fmtRate(r.txBps), "ut-n"], ["Errors", (r) => String(r.errs), "ut-n"], ["Dropped", (r) => String(r.drops), "ut-n"]],
        n.ifaces, "minmax(110px, 1.6fr) 110px 110px 80px 80px") : null);
  }
  function termSec(s) {
    const terms = s.terminals || [], self = s.self;
    if (!terms.length && !self) return null;
    const rows = [...terms.map((t) => ({ title: t.name || t.id, sub: t.id, account: t.account, cpu: t.cpu, rss: t.rss, memMax: t.memMax, procs: t.procs })), ...(self ? [{ title: byxText("Byx itself"), sub: "server", account: null, cpu: self.cpu, rss: self.rss, memMax: null, procs: 1 }] : [])];
    return sec(h("span", null, ...byxText("Byx terminals")), terms.length + " running",
      table([["Terminal", (r) => h("span", { class: "ut-t" }, h("b", null, ...[].concat(r.title)), h("small", { class: "mono" }, r.sub))], ["Account", (r) => r.account || "–"], ["CPU", (r) => fmtPct(r.cpu), "ut-n"], ["Memory", (r) => fmtBytes(r.rss) + (ok(r.memMax) ? " of " + fmtBytes(r.memMax) : ""), "ut-n"], ["Processes", (r) => String(r.procs), "ut-n"]],
        rows, "minmax(160px, 2fr) minmax(90px, 1fr) 70px minmax(110px, 1.2fr) 90px"));
  }
  function sliceSec(s, now) {
    const x = s.slice; if (!x) return null;
    const ev = Object.entries(x.events || {}).filter(([, v]) => v > 0).map(([k, v]) => k.replace(/_/g, " ") + " " + v).join(" · ") || "none";
    return sec("Terminal slice", "the systemd slice every terminal runs in, and its limits",
      h("div", { class: "us-split" },
        h("div", { class: "us-kv" },
          kv("Memory now", fmtBytes(x.current) + (ok(x.max) ? " of " + fmtBytes(x.max) : " (no limit)")),
          ok(x.max) ? h("div", { class: "us-kvbar" }, bar(pctOf(x.current, x.max))) : null,
          kv("Peak", fmtBytes(x.peak)), kv("Throttled from", ok(x.high) ? fmtBytes(x.high) : "no limit"), kv("Swap", fmtBytes(x.swap)), kv("CPU", fmtPct(x.cpu)),
          kv("Memory pressure (10 s)", fmtPct(x.psiMem)), kv("CPU pressure (10 s)", fmtPct(x.psiCpu)), kv("Memory events", ev)),
        chart("Memory, last hour", minuteSeries(data.history.minute, "sliceMem", now), { max: ok(x.max) ? x.max : undefined }, ok(x.max) ? "of " + fmtBytes(x.max) : null)));
  }
  function procSec(s, caps) {
    const p = s.procs; if (!p || !p.top || !p.top.length) return null;
    const rows = sortProcs(p.top, sortBy);
    return sec("Top processes", caps.allProcs ? "every user's, by program name" : "only the processes this server can see",
      h("div", { class: "us-tools" }, segmented({ options: [{ value: "cpu", label: "By CPU" }, { value: "mem", label: "By memory" }], value: sortBy, onChange: (v) => { sortBy = v; draw(); } })),
      table([["Program", (r) => h("span", { class: "ut-t" }, h("b", { class: "mono" }, r.comm), h("small", { class: "mono" }, "pid " + r.pid))], ["User", (r) => r.user], ["State", (r) => r.state, "ut-n"], ["CPU", (r) => fmtPct(r.cpu), "ut-n"], ["Memory", (r) => fmtBytes(r.rss), "ut-n"], ["Terminal", (r) => r.term || ""]],
        rows, "minmax(150px, 2fr) minmax(80px, 1fr) 56px 70px 90px minmax(70px, 1fr)"));
  }

  // The concept's summary: three cards with a sparkline each, then one card of rows (the root disk, the busiest programs, the terminals with a Fleet link).
  function summary(s, caps, now) {
    const m = s.mem || {}, n = s.net, mm = data.history.minute, live = data.history.live;
    const lc = (label, value, values, max) => h("div", { class: "card us-lc" }, h("b", null, label), h("span", { class: "us-note" }, value), sparkline(values, { w: 180, h: 40, max }));
    const cpuVals = live.length > 1 ? live.map((x) => x.cpu && x.cpu.pct) : minuteSeries(mm, "cpu", now);
    const cores = s.host && s.host.cores;
    const disks = caps.disks ? diskRows(s.disks) : [], root = disks.find((d) => d.mount === "/") || disks[0];
    const top = s.procs && s.procs.top ? sortProcs(s.procs.top, "cpu").slice(0, 3) : [];
    const terms = s.terminals || [];
    const rows = [
      root ? item("Disk " + root.mount, fmtBytes(root.avail) + " free of " + fmtBytes(root.total), null) : null,
      top.length ? item("Busiest programs", top.map((p) => p.comm + " " + fmtPct(p.cpu)).join(" · "), null) : null,
      item("Terminals", terms.length + " running", h("a", { class: "btn", href: "#/fleet", onClick: (e) => { e.preventDefault(); nav("#/fleet"); } }, "Fleet")),
    ].filter(Boolean);
    return [
      h("div", { class: "us-grid3" },
        lc("CPU", fmtPct(s.cpu && s.cpu.pct) + (cores ? " of " + cores + (cores === 1 ? " core" : " cores") : ""), cpuVals, 100),
        lc("Memory", fmtBytes(m.used) + " of " + fmtBytes(m.total), minuteSeries(mm, "memUsed", now), m.total || undefined),
        caps.net && n ? lc("Network", "↓ " + fmtRate(n.total.rxBps) + " ↑ " + fmtRate(n.total.txBps), minuteSeries(mm, "rxBps", now)) : null),
      card(rows, { list: true })];
  }

  function draw() {
    const head = (...kids) => h("div", { class: "grp" }, h("h3", null, "Server usage"), h("p", { class: "d" }, "This machine, live every 5 seconds while the page is open."), ...kids);
    if (!data) { body.replaceChildren(head(h("p", { class: "set-p" }, failed ? "Could not load the server usage. It tries again when the connection comes back." : "Loading…"))); return; }
    if (!data.supported) { body.replaceChildren(head(h("p", { class: "set-p" }, "Not available on this system yet."))); return; }
    const s = data.snapshot, caps = data.caps || {};
    if (!s) { body.replaceChildren(head(h("p", { class: "set-p" }, "Waiting for the first sample…"))); return; }
    const now = Math.max(data.now || 0, s.t);
    body.replaceChildren(head(...summary(s, caps, now)), h("div", { class: "us" },
      h("div", { class: "us-top" }, h("h3", { class: "us-h" }, "In detail"), h("span", { class: "grow" }), h("span", { class: "us-note" }, (subbed ? "Live, every 5 s · " : "") + "updated " + new Date(s.t).toLocaleTimeString())),
      host(s), tiles(s, caps), cpuSec(s, caps, now), caps.psi ? psiSec(s) : null, memSec(s, now), caps.disks ? diskSec(s) : null, caps.diskIo ? ioSec(s, now) : null,
      caps.net ? netSec(s, now) : null, termSec(s), caps.slice ? sliceSec(s, now) : null, procSec(s, caps)));
  }

  // The subscription follows the socket: a new connection has none, so it is asked for again once the socket is open.
  function sub(st) {
    if (!st || st.conn !== "open") { subbed = false; return; }
    if (on && data && data.supported && !subbed) { subbed = ws.send({ type: "v2_server_usage_sub", on: true }); if (subbed) draw(); }
  }
  let lastSt = null;
  async function load() {
    const g = ++gen, r = await getJson("/api/v2/server-usage");
    if (g !== gen || !on) return;      // left the page (or opened it again) before the answer came
    if (r && r.ok) { data = { ...r, history: { minute: (r.history && r.history.minute) || [], live: (r.history && r.history.live) || [] } }; failed = false; } else failed = true;
    draw(); sub(lastSt);
  }
  return {
    el,
    update(st) {
      const wasOpen = lastSt && lastSt.conn === "open"; lastSt = st;
      if (!on) { on = true; subbed = false; draw(); load(); return; }
      if (st && st.conn === "open" && !wasOpen && failed) { load(); return; }      // the connection came back after a failed load: try again
      sub(st);
    },
    hide() {
      on = false; gen++;
      if (subbed) ws.send({ type: "v2_server_usage_sub", on: false });
      subbed = false;
    },
  };
}
