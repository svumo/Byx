// Terminals: real `claude` sessions that pi-web runs in pseudo-terminals (backend: terminals.js, /api/terminals*, /term-ws).
// Drawer section lists them; tapping one opens a full-screen xterm.js view with quick keys and a send box for phone typing.
// Everything that comes from the server is rendered with textContent only. xterm.js itself is loaded the first time you open one.
(function () {
  "use strict";
  Object.assign(ICONS, { claude: '<path d="M12 3.5l1.9 5.1 5.1 1.9-5.1 1.9L12 17.5l-1.9-5.1L5 10.5l5.1-1.9z"/><path d="M18.5 16l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8z"/>' });
  let LIST = [], META = { projects: [], accounts: [], modes: [], available: true, reason: null, account: "" }, loaded = false, ERR = null, openId = null, view = "view";
  let sock = null, term = null, fit = null, ro = null, retry = null, pill = null, subEl = null, xtermP = null;

  const post = async (p, body) => { try { const r = await fetch(p, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Pi-Web": "1" }, body: JSON.stringify(body || {}) }); return await r.json(); } catch (e) { return { ok: false, error: String(e.message || e) }; } };
  const get = async (p) => { try { const r = await fetch(p, { credentials: "same-origin", cache: "no-store" }); return await r.json(); } catch (e) { return { ok: false, error: String(e.message || e) }; } };
  const redraw = () => { try { drawer(); } catch {} };
  const base = (p) => String(p || "").replace(/[\\/]+$/, "").split(/[\\/]/).pop() || p;
  const stat = (t) => t.login && ["starting", "menu", "url", "code", "verifying"].includes(t.login.phase) ? ["signing in", "wait"] : t.needsLogin ? ["not logged in", "err"] : t.needsInput ? ["needs you", "wait"] : t.status === "busy" ? ["working", "run"] : t.status === "starting" ? ["starting", "wait"] : t.status === "idle" ? ["ready", "ok"] : t.status === "exited" ? ["exited", "err"] : ["stopped", ""];
  const bits = (t) => [base(t.cwd), t.model || "default model", t.account, t.source === "workflow" ? "workflow" : ""].filter(Boolean).join(" · ");

  async function load() {
    const r = await get("/api/terminals");
    if (r.ok) { const same = JSON.stringify(r.terminals) === JSON.stringify(LIST) && loaded; LIST = r.terminals; META = r; ERR = null; loaded = true; if (same) return; } else { ERR = r.error || "could not load"; loaded = true; }
    redraw(); if (openId && view === "view") paintHead();
  }

  // ---- overlay
  const V = el("div", { id: "termv" }), TOP = el("div", { className: "wf-top" }), BODY = el("div", { className: "wf-body" });
  V.append(TOP, BODY); document.body.appendChild(V);
  const ib = (icon, fn, title, cls) => { const b = el("button", { className: "wf-ib" + (cls ? " " + cls : ""), onclick: fn, title }); b.appendChild(ico(icon, 19)); return b; };
  function closeSock() { clearTimeout(retry); retry = null; if (sock) { sock.onclose = null; try { sock.close(); } catch {} sock = null; } if (ro) { ro.disconnect(); ro = null; } if (term) { try { term.dispose(); } catch {} term = null; } fit = null; }
  const closeOv = () => { closeSock(); V.classList.remove("on"); openId = null; pill = subEl = null; load(); };
  const twoTap = (btn, label, fn) => { let armed = null; btn.onclick = () => { if (!armed) { btn.dataset.l = btn.textContent; btn.textContent = "Tap again"; armed = setTimeout(() => { armed = null; btn.textContent = btn.dataset.l; }, 3500); return; } clearTimeout(armed); armed = null; btn.textContent = btn.dataset.l; fn(); }; btn.title = label; };

  function loadXterm() {
    if (xtermP) return xtermP;
    const script = (src) => new Promise((res, rej) => { const s = document.createElement("script"); s.src = src; s.onload = res; s.onerror = () => rej(new Error("could not load " + src)); document.head.appendChild(s); });
    const l = document.createElement("link"); l.rel = "stylesheet"; l.href = "/vendor/xterm/xterm.css"; document.head.appendChild(l);
    xtermP = script("/vendor/xterm/xterm.js").then(() => script("/vendor/xterm/addon-fit.js")).catch((e) => { xtermP = null; throw e; });
    return xtermP;
  }

  function paintHead() {
    const t = LIST.find((x) => x.id === openId); if (!t || !pill) return;
    const [txt, cls] = stat(t); pill.textContent = txt; pill.className = "wf-pill " + cls;
    if (subEl) subEl.textContent = bits(t) + (t.needsInput ? " · " + t.needsInput.message : "");
    paintLogin(t);
  }
  // Sign-in card shown above the terminal: the link to open, and a box for the code the sign-in page gives you.
  let loginHost = null, loginSig = "";
  const safeUrl = (u) => { try { const x = new URL(u); return x.protocol === "https:" ? x.href : null; } catch { return null; } };
  function paintLogin(t) {
    if (!loginHost) return;
    const L = t.login, need = !!t.needsLogin && !(L && ["starting", "menu", "url", "code", "verifying"].includes(L.phase));
    const sig = JSON.stringify([L && L.phase, L && L.url, L && L.error, L && L.email, need, t.account]); if (sig === loginSig) return; loginSig = sig;
    loginHost.textContent = ""; loginHost.style.display = L || need ? "" : "none"; if (!L && !need) return;
    const card = el("div", { className: "wf-card trm-login" }); loginHost.appendChild(card);
    const retry = (label) => { const b = el("button", { className: "wf-btn pri", type: "button" }, label); b.onclick = async () => { b.disabled = true; const r = await post("/api/terminals/login", { id: t.id }); if (!r.ok) { b.disabled = false; card.appendChild(el("p", { className: "trm-err" }, r.error || "could not start the sign-in")); return; } loginSig = ""; await load(); }; return b; };
    if (!L) { card.appendChild(el("h4", {}, "Not logged in" + (t.account ? " (" + t.account + ")" : ""))); card.appendChild(el("p", {}, "This account has no working login on this machine. Sign in here, no need to leave the page.")); card.appendChild(retry("Log in")); return; }
    if (L.phase === "done") { card.appendChild(el("h4", {}, "Logged in" + (L.email ? " as " + L.email : ""))); card.appendChild(el("p", {}, t.source === "login" ? "You can close this; the terminal closes itself." : "You can carry on in this terminal.")); return; }
    if (L.phase === "failed") { card.appendChild(el("h4", {}, "Sign-in did not finish")); card.appendChild(el("p", { className: "trm-err" }, L.error || "unknown error")); card.appendChild(retry("Try again")); return; }
    if (L.phase !== "code" && L.phase !== "verifying") { card.appendChild(el("h4", {}, "Getting the sign-in link…")); card.appendChild(el("p", {}, "Claude is opening its login menu.")); return; }
    card.appendChild(el("h4", {}, "Sign in" + (t.account ? " to " + t.account : "")));
    const url = safeUrl(L.url);
    const steps = el("ol", { className: "trm-steps" }); card.appendChild(steps);
    const s1 = el("li", {}, ""); s1.appendChild(document.createTextNode("Open the link and approve: "));
    if (url) { const a = el("a", { className: "wf-btn pri", href: url, target: "_blank", rel: "noopener noreferrer" }, "Open sign-in page"); s1.appendChild(a); const cp = el("button", { className: "wf-btn", type: "button" }, "Copy link"); cp.onclick = async () => { try { await navigator.clipboard.writeText(url); cp.textContent = "Copied"; } catch { cp.textContent = "Press and hold the button to copy"; } setTimeout(() => (cp.textContent = "Copy link"), 2000); }; s1.appendChild(cp); }
    steps.appendChild(s1); steps.appendChild(el("li", {}, "Sign in with the right Claude account, then copy the code the page shows."));
    const s3 = el("li", {}, "Paste the code here:"); steps.appendChild(s3);
    const f = el("form", { className: "trm-send" }), inp = el("input", { className: "lib-q", placeholder: "Code from the sign-in page", autocomplete: "off", autocapitalize: "off", spellcheck: "false" }), go = el("button", { className: "wf-btn pri", type: "submit" }, L.phase === "verifying" ? "Checking…" : "Submit code");
    go.disabled = L.phase === "verifying"; f.append(inp, go); card.appendChild(f);
    const err = el("div", { className: "trm-err" }, L.error || ""); card.appendChild(err);
    f.onsubmit = async (e) => { e.preventDefault(); const code = inp.value.trim(); if (!code) return; go.disabled = true; go.textContent = "Checking…"; const r = await post("/api/terminals/login-code", { id: t.id, code }); if (!r.ok) { go.disabled = false; go.textContent = "Submit code"; err.textContent = r.error || "could not send the code"; return; } inp.value = ""; loginSig = ""; await load(); };
  }
  const KEYS = [["Esc", "\x1b"], ["⏎", "\r"], ["^C", "\x03"], ["↑", "\x1b[A"], ["↓", "\x1b[B"], ["Tab", "\t"], ["⇧Tab", "\x1b[Z"], ["1", "1"], ["2", "2"], ["3", "3"], ["y", "y"], ["n", "n"]];
  const sendWs = (o) => { if (sock && sock.readyState === 1) sock.send(JSON.stringify(o)); };

  function renderView() {
    closeSock(); TOP.textContent = ""; BODY.textContent = ""; loginHost = null;
    const t = LIST.find((x) => x.id === openId); if (!t) return closeOv();
    TOP.appendChild(ib("back", closeOv, "Back"));
    const tt = el("div", { className: "tt" }); tt.appendChild(el("b", {}, t.name)); subEl = el("small", {}, ""); tt.appendChild(subEl); TOP.appendChild(tt);
    pill = el("span", { className: "wf-pill" }, ""); TOP.appendChild(pill);
    if (t.live) { const stop = el("button", { className: "wf-ib warn" }, "Stop"); twoTap(stop, "Stop this terminal", async () => { await post("/api/terminals/kill", { id: t.id }); await load(); renderView(); }); TOP.appendChild(stop); }
    const rm = el("button", { className: "wf-ib warn" }, "Remove"); twoTap(rm, "Remove this terminal", async () => { await post("/api/terminals/remove", { id: t.id }); closeOv(); }); TOP.appendChild(rm);
    paintHead();
    if (!t.live) {
      const S = el("div", { className: "wf-scroll" }); BODY.appendChild(S); const card = el("div", { className: "wf-card" });
      card.appendChild(el("h4", {}, t.status === "exited" ? "This terminal ended" : "This terminal is stopped"));
      card.appendChild(el("p", {}, "Resume starts Claude again in " + t.cwd + " and reopens the same conversation (claude --resume)." + (t.error ? " Last error: " + t.error : "")));
      const go = el("button", { className: "wf-btn pri" }, "Resume"); go.onclick = async () => { go.disabled = true; go.textContent = "Starting…"; const r = await post("/api/terminals/resume", { id: t.id }); if (!r.ok) { go.disabled = false; go.textContent = "Resume"; card.appendChild(el("p", { className: "trm-err" }, r.error || "could not resume")); return; } await load(); renderView(); };
      card.appendChild(go); S.appendChild(card); return;
    }
    const wrap = el("div", { className: "trm-wrap" }), screen = el("div", { className: "trm-screen" }), keys = el("div", { className: "trm-keys" }), box = el("form", { className: "trm-send" });
    for (const [lab, seq] of KEYS) { const b = el("button", { type: "button", className: "trm-key" }, lab); b.onmousedown = (e) => e.preventDefault(); b.onclick = () => { sendWs({ type: "in", data: seq }); if (term) term.focus(); }; keys.appendChild(b); }
    const inp = el("input", { className: "lib-q", placeholder: "Message Claude…", autocomplete: "off", autocapitalize: "sentences", enterkeyhint: "send" }), go = el("button", { className: "wf-btn pri", type: "submit" }, "Send"), err = el("div", { className: "trm-err" }, "");
    box.append(inp, go); wrap.append(screen, keys, err, box); BODY.appendChild(wrap);
    loginHost = el("div", { className: "trm-loginhost", style: "display:none" }); wrap.prepend(loginHost); loginSig = ""; paintLogin(t);
    box.onsubmit = async (e) => { e.preventDefault(); const text = inp.value.trim(); if (!text) return; go.disabled = true; const r = await post("/api/terminals/send", { id: t.id, text }); go.disabled = false; if (r.ok) { inp.value = ""; err.textContent = ""; } else err.textContent = r.error || "could not send"; };
    const id = t.id;
    loadXterm().then(() => {
      if (openId !== id) return;
      // xterm keeps its own palette but takes background/foreground from the design tokens, and follows the theme switch
      const tokTheme = () => { const css = getComputedStyle(document.documentElement), fg = css.getPropertyValue("--text-primary").trim(); return { background: css.getPropertyValue("--surface-sunken").trim(), foreground: fg, cursor: fg }; };
      term = new window.Terminal({ cursorBlink: true, fontSize: 13, scrollback: 5000, fontFamily: getComputedStyle(document.documentElement).getPropertyValue("--font-mono").trim() || "monospace", theme: tokTheme() });
      const myTerm = term, themeObs = new MutationObserver(() => { if (term !== myTerm) return themeObs.disconnect(); try { myTerm.options.theme = tokTheme(); } catch (e) {} });
      themeObs.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });
      fit = new window.FitAddon.FitAddon(); term.loadAddon(fit); term.open(screen);
      // fit.fit() picks the row count from a line height that can differ slightly from the one actually drawn (seen at 1x pixel ratio:
      // 31 rows drawn, 30 fit, last row cut by the key bar). So after fitting, measure and drop rows until the drawing fits its box.
      const refit = () => {
        try {
          fit.fit();
          const cs = getComputedStyle(screen), avail = screen.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
          for (let n = 0; n < 4 && term.rows > 2 && avail > 0 && term.element.getBoundingClientRect().height > avail + 0.5; n++) term.resize(term.cols, term.rows - 1);
        } catch {}
      };
      refit();
      term.onData((d) => sendWs({ type: "in", data: d })); term.onResize((s) => sendWs({ type: "resize", cols: s.cols, rows: s.rows }));
      ro = new ResizeObserver(refit); ro.observe(screen);
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => { if (term) refit(); });
      connect(id);
    }).catch((e) => { err.textContent = "Could not load the terminal viewer: " + e.message; });
  }
  function connect(id) {
    if (openId !== id || !term) return;
    sock = new WebSocket((location.protocol === "https:" ? "wss://" : "ws://") + location.host + "/term-ws?id=" + encodeURIComponent(id));
    sock.onopen = () => sendWs({ type: "resize", cols: term.cols, rows: term.rows });
    sock.onmessage = (e) => {
      let m; try { m = JSON.parse(e.data); } catch { return; }
      if (m.type === "hello") { term.reset(); sendWs({ type: "resize", cols: term.cols, rows: term.rows }); }
      else if (m.type === "out") term.write(m.data);
      else if (m.type === "state") load();
      else if (m.type === "exit") { term.write("\r\n\x1b[2m[terminal ended]\x1b[0m\r\n"); load().then(() => { if (openId === id) setTimeout(renderView, 400); }); }
      else if (m.type === "gone") closeOv();
    };
    sock.onclose = () => { sock = null; if (openId === id && term) { term.write("\r\n\x1b[2m[disconnected, reconnecting…]\x1b[0m\r\n"); retry = setTimeout(() => connect(id), 2000); } };
  }
  function renderNew() {
    closeSock(); TOP.textContent = ""; BODY.textContent = ""; pill = subEl = null; openId = null;
    TOP.appendChild(ib("back", closeOv, "Back")); const tt = el("div", { className: "tt" }); tt.appendChild(el("b", {}, "New terminal")); tt.appendChild(el("small", {}, "A real Claude Code session on this machine")); TOP.appendChild(tt);
    const S = el("div", { className: "wf-scroll" }); BODY.appendChild(S); const card = el("div", { className: "wf-card" }); S.appendChild(card);
    const sel = (label, opts, cur) => { card.appendChild(el("h4", {}, label)); const s = el("select", { className: "wf-sel" }); for (const [v, l] of opts) { const o = el("option", { value: v }, l); if (v === cur) o.selected = true; s.appendChild(o); } card.appendChild(s); return s; };
    const proj = sel("Folder", [["~", "Home folder"], ...META.projects.map((p) => [p, p])], "~");
    const stOf = (a) => { const s = (META.accountStatus || []).find((x) => x.name === a); return !s || s.loggedIn == null ? "" : s.loggedIn ? " · logged in" + (s.email ? " (" + s.email + ")" : "") : " · NOT logged in"; };
    const acc = sel("Claude account", [["", "Active account" + (META.account ? " (" + META.account + ")" : "") + stOf(META.account)], ...META.accounts.map((a) => [a, a + stOf(a)])], "");
    const model = sel("Model", [["", "Claude's default"], ["sonnet", "Sonnet"], ["opus", "Opus"], ["haiku", "Haiku"], ["fable", "Fable"]], "");
    const modes = sel("When Claude wants to run something", [["default", "Ask me each time (default)"], ["acceptEdits", "Edit files freely, ask for commands"], ["plan", "Plan only, change nothing"], ["auto", "Auto mode"]], "default");
    const name = el("input", { className: "lib-q", placeholder: "Name (optional)", autocomplete: "off", style: "margin-top:10px" }); card.appendChild(name);
    const err = el("div", { className: "trm-err" }, ""), go = el("button", { className: "wf-btn pri" }, "Start"); card.append(go, err);
    go.onclick = async () => { go.disabled = true; go.textContent = "Starting…"; const r = await post("/api/terminals/new", { project: proj.value, account: acc.value, model: model.value, permissionMode: modes.value, name: name.value.trim() }); if (!r.ok) { go.disabled = false; go.textContent = "Start"; err.textContent = r.error || "could not start"; return; } await load(); openTerm(r.terminal.id); };
    const lg = el("button", { className: "wf-btn", type: "button", style: "margin-top:10px" }, ""); const lgLabel = () => { lg.textContent = "Log in to " + (acc.value || META.account || "this account"); }; lgLabel(); acc.onchange = lgLabel;
    lg.onclick = async () => { lg.disabled = true; lg.textContent = "Starting…"; const r = await post("/api/terminals/login", { account: acc.value }); lg.disabled = false; lgLabel(); if (!r.ok) { err.textContent = r.error || "could not start the sign-in"; return; } await load(); openTerm(r.terminal.id); };
    card.appendChild(lg);
    if (!META.available) err.textContent = "Terminals are not available on this server: " + (META.reason || "unknown reason");
    S.appendChild(el("div", { className: "lib-fine" }, "This runs the same interactive Claude Code you would start in a terminal, using the chosen account's normal login. Everything you type reaches that machine, so it sits behind the same Tailscale and second-factor gates as the rest of pi-web."));
  }
  function openTerm(id) { openId = id; view = "view"; V.classList.add("on"); renderView(); }
  // New-chat box -> a real Claude Code session (not the Pi wrapper): starts it, queues the first message, opens its terminal view.
  window.piRealChat = async (o) => {
    const r = await post("/api/terminals/new", { project: o.project, account: o.account, model: o.model, permissionMode: "auto", name: o.name, message: o.message });
    if (!r.ok) return r;
    await load(); openTerm(r.terminal.id); return { ok: true };
  };

  window.termHook = {
    // the workflow run page links each step to the terminal it used; false = that terminal is gone (finished steps close theirs)
    open: async (id) => { await load(); if (!LIST.some((x) => x.id === id)) return false; openTerm(id); return true; },
    section(q) {
      const det = el("details", { className: "fold", open: !!q || localStorage.getItem("termOpen") === "1" }); det.ontoggle = () => { try { localStorage.setItem("termOpen", det.open ? "1" : "0"); } catch {} };
      const sm = el("summary", {}, ""), lab = el("span", { className: "fl" }, ""); lab.appendChild(ico("claude", 18)); lab.appendChild(document.createTextNode("Terminals")); sm.appendChild(lab);
      const live = LIST.filter((t) => t.live).length, ask = LIST.some((t) => t.needsInput); sm.appendChild(el("span", { className: ask ? "trm-ask" : "" }, loaded ? (ask ? "needs you · " : "") + (live ? live + " / " : "") + LIST.length : "…")); det.appendChild(sm);
      if (ERR) det.appendChild(el("div", { className: "none", style: "padding-left:6px" }, "Could not load terminals: " + ERR));
      else if (loaded && !LIST.length) det.appendChild(el("div", { className: "none", style: "padding-left:6px" }, META.available ? "No terminals yet" : "Not available: " + (META.reason || "")));
      for (const t of LIST.filter((x) => !q || (x.name + " " + x.cwd + " " + (x.model || "") + " " + (x.account || "")).toLowerCase().includes(q))) {
        const b = el("button", { className: "wf-ent srv-ent", onclick: () => openTerm(t.id) }); b.appendChild(ico("claude", 18));
        const g = el("div", { className: "g" }); g.appendChild(el("b", {}, t.name)); g.appendChild(el("small", {}, bits(t))); const [txt, cls] = stat(t); g.appendChild(el("small", { className: "srv-st " + cls }, txt + (t.needsInput ? ": " + t.needsInput.message : ""))); b.appendChild(g); det.appendChild(b);
      }
      const row = el("div", { className: "wf-btns srv-bar" }); row.appendChild(el("button", { className: "wf-btn pri", onclick: () => { V.classList.add("on"); renderNew(); } }, "New terminal")); det.appendChild(row);
      return det;
    },
  };
  setInterval(() => { const d = document.getElementById("drawer"); if (document.visibilityState === "visible" && (V.classList.contains("on") || (d && d.classList.contains("on")))) load(); }, 4000);
  load();
})();
