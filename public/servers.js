// Servers section (SSH hosts from ~/.ssh/config on this machine) + detail overlay. Backend: servers.js (/api/servers*).
// Actions: Test connection, one-click "Install Claude Code" (official installer, over ssh), run a one-shot command.
// Everything from the server is rendered with textContent only.
(function () {
  "use strict";
  Object.assign(ICONS, { ssh: '<rect x="3.5" y="5" width="17" height="6" rx="1.6"/><rect x="3.5" y="13" width="17" height="6" rx="1.6"/><path d="M7 8h.01M7 16h.01"/>' });
  let LIST = [], ERR = null, loaded = false, autoChecked = false, bulkMsg = "", openAlias = null;
  const checking = new Set(), JOB = new Map(); // alias -> { id, state, log }

  const post = async (p, body) => { try { const r = await fetch(p, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Pi-Web": "1" }, body: JSON.stringify(body) }); return await r.json(); } catch (e) { return { ok: false, error: "no reply: " + (e.message || e) }; } };
  const get = async (p) => { try { const r = await fetch(p, { credentials: "same-origin", cache: "no-store" }); return await r.json(); } catch (e) { return { ok: false, error: String(e.message || e) }; } };
  const redraw = () => { try { drawer(); } catch {} if (V.classList.contains("on")) render(); };

  async function load() { const r = await get("/api/servers"); if (r.ok) { LIST = r.servers; ERR = null; } else ERR = r.error || "could not load"; loaded = true; redraw(); }
  async function check(alias) {
    checking.add(alias); redraw();
    const r = await post("/api/servers/check", { alias });
    checking.delete(alias);
    const h = LIST.find((x) => x.alias === alias); if (h) h.status = r.ok ? r.status : { state: "error", error: r.error || "check failed", at: Date.now() };
    redraw();
  }
  async function checkAll() { const q = LIST.slice(); const worker = async () => { while (q.length) await check(q.shift().alias); }; await Promise.all([worker(), worker(), worker()]); }

  const needs = (h) => h.status && h.status.state === "online" && h.status.claude && !h.status.claude.installed;
  function chip(h) {
    const s = h.status;
    if (checking.has(h.alias)) return ["checking…", "wait"];
    if (JOB.has(h.alias) && JOB.get(h.alias).state === "running") return ["installing Claude…", "run"];
    if (!s) return ["not checked", ""];
    if (s.state === "online") return [s.os + " · " + (s.claude && s.claude.installed ? "Claude " + s.claude.version.replace(/\s*\(Claude Code\)/, "") : "no Claude"), s.claude && s.claude.installed ? "ok" : "wait"];
    return [s.error || "offline", "err"];
  }
  const who = (h) => (h.user ? h.user + "@" : "") + h.host + (h.port !== 22 ? ":" + h.port : "");

  // ---- overlay
  const V = el("div", { id: "srvv" }), TOP = el("div", { className: "wf-top" }), BODY = el("div", { className: "wf-body" });
  V.append(TOP, BODY); document.body.appendChild(V);
  const ib = (icon, fn, title) => { const b = el("button", { className: "wf-ib", onclick: fn, title }); b.appendChild(ico(icon, 19)); return b; };
  const closeOv = () => { V.classList.remove("on"); openAlias = null; };

  async function pollJob(alias) {
    const j = JOB.get(alias); if (!j) return;
    for (;;) {
      const r = await get("/api/servers/job?id=" + encodeURIComponent(j.id));
      if (!r.ok) { j.state = "failed"; j.log += "\nLost track of the install job."; break; }
      j.state = r.state; j.log = r.log; if (V.classList.contains("on") && openAlias === alias) paintJob(alias);
      if (r.state !== "running") break;
      await new Promise((x) => setTimeout(x, 1200));
    }
    await check(alias);
  }
  async function startInstall(alias) {
    const r = await post("/api/servers/install", { alias });
    if (!r.ok) { JOB.set(alias, { id: "", state: "failed", log: r.error || "could not start" }); redraw(); return false; }
    JOB.set(alias, { id: r.job, state: "running", log: "Starting…\n" }); redraw(); pollJob(alias); return true;
  }
  async function bulkInstall() {
    const todo = LIST.filter(needs); if (!todo.length) { bulkMsg = "Nothing to install: every online server already has Claude."; redraw(); return; }
    bulkMsg = "Installing Claude on " + todo.length + " server" + (todo.length > 1 ? "s" : "") + "…"; redraw();
    await Promise.all(todo.map((h) => startInstall(h.alias)));
    const t = setInterval(() => { const running = todo.filter((h) => JOB.has(h.alias) && JOB.get(h.alias).state === "running").length; if (!running) { clearInterval(t); const ok = todo.filter((h) => JOB.get(h.alias).state === "done").length; bulkMsg = "Claude installed on " + ok + " of " + todo.length + (ok < todo.length ? ". Open the others to see what went wrong." : "."); redraw(); } }, 1500);
  }

  let jobBox = null, outBox = null;
  function paintJob(alias) { const j = JOB.get(alias); if (!jobBox || !j) return; jobBox.textContent = j.log; jobBox.className = "srv-log " + (j.state === "done" ? "ok" : j.state === "failed" ? "bad" : ""); jobBox.style.display = "block"; jobBox.scrollTop = jobBox.scrollHeight; }
  function render() {
    TOP.textContent = ""; BODY.textContent = ""; jobBox = outBox = null;
    const h = LIST.find((x) => x.alias === openAlias); if (!h) return closeOv();
    TOP.appendChild(ib("back", closeOv, "Back"));
    const tt = el("div", { className: "tt" }); tt.appendChild(el("b", {}, h.alias)); tt.appendChild(el("small", {}, who(h))); TOP.appendChild(tt);
    const S = el("div", { className: "wf-scroll" }); BODY.appendChild(S);
    const [txt, cls] = chip(h); const card = el("div", { className: "wf-card" });
    card.appendChild(el("h4", {}, "Status")); const st = el("span", { className: "wf-pill " + cls }, txt); card.appendChild(st);
    const facts = [["Host", h.host + ":" + h.port], ["User", h.user || "(default)"], ["Key", h.key || "(default keys)"], ["Via proxy", h.proxied ? "yes" : "no"], ["Last checked", h.status ? new Date(h.status.at).toLocaleTimeString() : "never"]];
    card.appendChild(el("p", { className: "srv-facts" }, facts.map((f) => f[0] + ": " + f[1]).join("  ·  "))); S.appendChild(card);
    const acts = el("div", { className: "wf-btns" });
    acts.appendChild(el("button", { className: "wf-btn", disabled: checking.has(h.alias), onclick: () => check(h.alias) }, checking.has(h.alias) ? "Testing…" : "Test connection"));
    const online = h.status && h.status.state === "online", has = online && h.status.claude && h.status.claude.installed, running = JOB.has(h.alias) && JOB.get(h.alias).state === "running";
    const ib2 = el("button", { className: "wf-btn " + (has ? "" : "pri"), disabled: running || h.busy || (h.status && h.status.state !== "online" && !!h.status.error && h.status.state === "offline"), onclick: () => startInstall(h.alias) }, running ? "Installing…" : has ? "Reinstall / update Claude" : "Install Claude Code");
    acts.appendChild(ib2); S.appendChild(acts);
    const os = h.status && h.status.os; S.appendChild(el("div", { className: "lib-fine" }, "Runs the official installer on " + h.alias + ": " + (os === "windows" ? "irm https://claude.ai/install.ps1 | iex" : "curl -fsSL https://claude.ai/install.sh | bash") + (os ? "" : "  (Windows servers use the PowerShell one)") + ". Afterwards run  claude  on that server once to sign in."));
    jobBox = el("pre", { className: "srv-log", style: "display:none" }); S.appendChild(jobBox); if (JOB.has(h.alias)) paintJob(h.alias);
    // one-shot command
    S.appendChild(el("div", { className: "wf-h" }, "Run a command"));
    const row = el("div", { className: "srv-run" }), inp = el("input", { className: "lib-q", placeholder: "e.g. uptime", autocomplete: "off", autocapitalize: "off", spellcheck: false });
    const go = el("button", { className: "wf-btn pri" }, "Run"); row.append(inp, go); S.appendChild(row);
    outBox = el("pre", { className: "srv-log", style: "display:none" }); S.appendChild(outBox);
    const run = async () => { const c = inp.value.trim(); if (!c) return; go.disabled = true; go.textContent = "Running…"; outBox.style.display = "block"; outBox.className = "srv-log"; outBox.textContent = "$ " + c + "\n";
      const r = await post("/api/servers/run", { alias: h.alias, command: c }); go.disabled = false; go.textContent = "Run";
      outBox.textContent += r.ok ? (r.output || "(no output)") + (r.timedOut ? "\n[timed out after 60s]" : "") + "\n[exit " + r.code + "]" : (r.error || "failed"); outBox.className = "srv-log " + (r.ok && r.code === 0 ? "ok" : "bad"); };
    go.onclick = run; inp.onkeydown = (e) => { if (e.key === "Enter") run(); };
    S.appendChild(el("div", { className: "lib-fine" }, "One command at a time, no interactive programs. It runs as " + (h.user || "the default user") + " on " + h.alias + "."));
  }
  function openDetail(alias) { openAlias = alias; V.classList.add("on"); render(); if (!LIST.find((x) => x.alias === alias).status) check(alias); }

  window.srvHook = {
    section(q) {
      const open = !!q || localStorage.getItem("sshOpen") === "1";
      const det = el("details", { className: "fold", open }); det.ontoggle = () => { try { localStorage.setItem("sshOpen", det.open ? "1" : "0"); } catch {} if (det.open && !autoChecked && loaded) { autoChecked = true; checkAll(); } };
      const sm = el("summary", {}, ""), lab = el("span", { className: "fl" }, ""); lab.appendChild(ico("ssh", 18)); lab.appendChild(document.createTextNode("Servers")); sm.appendChild(lab);
      const up = LIST.filter((h) => h.status && h.status.state === "online").length; sm.appendChild(el("span", {}, loaded ? (up ? up + " / " : "") + LIST.length : "…")); det.appendChild(sm);
      if (open && loaded && !autoChecked) { autoChecked = true; setTimeout(checkAll, 50); }
      if (ERR) det.appendChild(el("div", { className: "none", style: "padding-left:6px" }, "Could not load servers: " + ERR));
      else if (loaded && !LIST.length) det.appendChild(el("div", { className: "none", style: "padding-left:6px" }, "No servers in ~/.ssh/config"));
      const shown = LIST.filter((h) => !q || (h.alias + " " + h.host + " " + h.user).toLowerCase().includes(q));
      for (const h of shown) {
        const b = el("button", { className: "wf-ent srv-ent", onclick: () => openDetail(h.alias) }); b.appendChild(ico("ssh", 18));
        const g = el("div", { className: "g" }); g.appendChild(el("b", {}, h.alias)); g.appendChild(el("small", {}, who(h)));
        const [txt, cls] = chip(h); g.appendChild(el("small", { className: "srv-st " + cls }, txt)); b.appendChild(g); det.appendChild(b);
      }
      if (LIST.length && !q) {
        const row = el("div", { className: "wf-btns srv-bar" });
        row.appendChild(el("button", { className: "wf-btn", onclick: () => checkAll() }, "Check all"));
        row.appendChild(el("button", { className: "wf-btn pri", onclick: bulkInstall }, "Install Claude on all that need it")); det.appendChild(row);
        if (bulkMsg) det.appendChild(el("div", { className: "lib-fine", style: "padding:0 8px" }, bulkMsg));
      }
      return det;
    },
  };
  load();
})();
