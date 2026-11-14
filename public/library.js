// Library overlay. Read-only: lists skills / MCP servers / commands / agents / plugins that were migrated from the old machine
// but are NOT installed into pi or Claude Code. Backend: GET /api/library and /api/library/item (library.js).
// Everything from disk is rendered with textContent only (skill files are untrusted text).
(function () {
  "use strict";
  Object.assign(ICONS, { lib: '<path d="M5 4.5h4.5v15H5zM10.5 4.5H15v15h-4.5zM16.3 5.4l3.7 1-3.4 13-3.7-1z"/>' });
  const LABEL = { skill: "Skills", mcp: "MCP servers", command: "Commands", agent: "Agents", plugin: "Plugins", marketplace: "Marketplaces" };
  const ORDER = ["skill", "mcp", "command", "agent", "plugin", "marketplace"];
  let DATA = null, ERR = null, q = "", kind = "all", detail = null;

  const V = el("div", { id: "libv" }), TOP = el("div", { className: "wf-top" }), BODY = el("div", { className: "wf-body" });
  V.append(TOP, BODY); document.body.appendChild(V);
  const ib = (icon, fn, title) => { const b = el("button", { className: "wf-ib", onclick: fn, title }); b.appendChild(ico(icon, 19)); return b; };

  async function load() {
    try {
      const r = await fetch("/api/library", { credentials: "same-origin", cache: "no-store" });
      if (!r.ok) throw new Error("HTTP " + r.status);
      DATA = await r.json(); ERR = null;
    } catch (e) { ERR = String(e.message || e); }
    if (V.classList.contains("on")) render();
  }
  function summary() {
    if (!DATA) return "loading…";
    if (!DATA.exists) return "library folder not found";
    return ORDER.filter((k) => DATA.counts[k]).map((k) => DATA.counts[k] + " " + LABEL[k].toLowerCase()).join(" · ") || "empty";
  }
  window.libHook = {
    entry() {
      const b = el("button", { className: "wf-ent", onclick: open }); b.appendChild(ico("lib", 20));
      const g = el("div", { className: "g" }); g.appendChild(el("b", {}, "Library"));
      g.appendChild(el("small", {}, DATA ? "not installed · " + summary() : "skills, MCP, commands · tap to open")); b.appendChild(g); return b;
    },
  };
  function open() { V.classList.add("on"); detail = null; render(); load(); }
  function close() { V.classList.remove("on"); }

  const match = (i) => (kind === "all" || i.type === kind) && (!q || (i.name + " " + i.description + " " + i.sources.join(" ")).toLowerCase().includes(q));

  function render() {
    TOP.textContent = ""; BODY.textContent = "";
    if (detail) return renderDetail();
    TOP.appendChild(ib("back", close, "Back"));
    const tt = el("div", { className: "tt" }); tt.appendChild(el("b", {}, "Library")); tt.appendChild(el("small", {}, "Catalogued only · not installed")); TOP.appendChild(tt);
    const S = el("div", { className: "wf-scroll" }); BODY.appendChild(S);
    const note = el("div", { className: "lib-note" });
    note.appendChild(el("b", {}, "Nothing here is installed. ")); note.appendChild(document.createTextNode("These were copied over so you can see them. Pi and Claude Code do not load them. Adding one to a project is a separate step, done later."));
    S.appendChild(note);
    if (ERR) { S.appendChild(el("div", { className: "lib-empty" }, "Could not load the library: " + ERR)); return; }
    if (!DATA) { S.appendChild(el("div", { className: "lib-empty" }, "Loading…")); return; }
    if (!DATA.exists) { S.appendChild(el("div", { className: "lib-empty" }, "No library folder at " + DATA.root)); return; }
    const inp = el("input", { className: "lib-q", type: "search", placeholder: "Search " + DATA.items.length + " items…", autocomplete: "off", value: q });
    const listBox = el("div");
    inp.oninput = () => { q = inp.value.trim().toLowerCase(); drawList(listBox); };
    S.appendChild(inp);
    const chips = el("div", { className: "lib-chips" });
    for (const k of ["all", ...ORDER.filter((k) => DATA.counts[k])]) {
      const b = el("button", { className: kind === k ? "on" : "" }, (k === "all" ? "All" : LABEL[k]) + " " + (k === "all" ? DATA.items.length : DATA.counts[k]));
      b.onclick = () => { kind = k; render(); }; chips.appendChild(b);
    }
    S.appendChild(chips); S.appendChild(listBox); drawList(listBox);
  }
  function drawList(box) {
    box.textContent = "";
    const items = DATA.items.filter(match);
    if (!items.length) { box.appendChild(el("div", { className: "lib-empty" }, "Nothing matches.")); return; }
    for (const i of items.slice(0, 300)) {
      const c = el("button", { className: "lib-card", onclick: () => { detail = i; render(); } });
      c.appendChild(el("b", {}, i.name));
      if (i.description) c.appendChild(el("p", {}, i.description));
      const t = el("div", { className: "lib-tags" }); t.appendChild(el("span", { className: "wf-pill" }, LABEL[i.type] ? LABEL[i.type].replace(/s$/, "") : i.type));
      for (const s of i.sources.slice(0, 3)) t.appendChild(el("span", { className: "wf-pill" }, s)); if (i.sources.length > 3) t.appendChild(el("span", { className: "wf-pill" }, "+" + (i.sources.length - 3)));
      c.appendChild(t); box.appendChild(c);
    }
    if (items.length > 300) box.appendChild(el("div", { className: "lib-empty" }, (items.length - 300) + " more, narrow the search."));
  }
  // ---- writes: add to a project / delete. Both go through POST endpoints that require a same-origin custom header (CSRF guard).
  const post = async (path, body) => {
    try { const r = await fetch(path, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", "X-Pi-Web": "1" }, body: JSON.stringify(body) }); return await r.json(); }
    catch (e) { return { ok: false, error: "no reply: " + (e.message || e) }; }
  };
  const ADDABLE = new Set(["skill", "command", "agent", "mcp"]);
  // bottom sheet inside the overlay (the app's own dialog sits underneath this overlay)
  function pickSheet(title, options, cb) {
    const wrap = el("div", { className: "lib-sheetwrap", onclick: (e) => { if (e.target === wrap) wrap.remove(); } }), box = el("div", { className: "lib-sheet" });
    box.appendChild(el("h3", {}, title));
    for (const o of options) { const b = el("button", { className: "lib-opt", onclick: () => { wrap.remove(); cb(o); } }); b.appendChild(el("b", {}, o.label)); if (o.sub) b.appendChild(el("small", {}, o.sub)); box.appendChild(b); }
    box.appendChild(el("button", { className: "lib-opt lib-cancel", onclick: () => wrap.remove() }, "Cancel"));
    wrap.appendChild(box); V.appendChild(wrap);
  }
  async function addToProject(i, out) {
    out.textContent = "";
    try { if (typeof loadProjects === "function") await loadProjects(); } catch {}
    const projects = (typeof PROJECTS !== "undefined" ? PROJECTS : []);
    if (!projects.length) { out.className = "lib-result bad"; out.textContent = "No projects found on this server yet."; return; }
    pickSheet("Add “" + i.name + "” to which project?", projects.map((p) => ({ label: p.name, sub: [p.repo, p.branch].filter(Boolean).join(" · "), v: p.name })), (p) => {
      const t = [{ label: "Pi", sub: i.type === "skill" ? ".pi/skills/" : i.type === "command" ? ".pi/prompts/" : i.type === "agent" ? ".pi/agents/" : ".pi/mcp.json", v: "pi" },
        { label: "Claude Code", sub: i.type === "skill" ? ".claude/skills/" : i.type === "command" ? ".claude/commands/" : i.type === "agent" ? ".claude/agents/" : ".mcp.json", v: "claude" }];
      pickSheet("Add to " + p.v + " for…", t, async (tg) => {
        out.className = "lib-result"; out.textContent = "Adding…";
        const r = await post("/api/library/install", { type: i.type, id: i.id, project: p.v, target: tg.v });
        if (!r.ok) { out.className = "lib-result bad"; out.textContent = r.error || "Could not add it."; return; }
        out.className = "lib-result ok"; out.textContent = "";
        out.appendChild(el("b", {}, "Added to " + r.project)); out.appendChild(el("div", {}, r.path + " · not committed yet"));
        if (r.needsEnv && r.needsEnv.length) out.appendChild(el("div", {}, "Set these environment variables on the server before it connects: " + r.needsEnv.join(", ")));
        if (r.note) out.appendChild(el("div", {}, r.note));
      });
    });
  }
  function deleteBtn(i, out) {
    let armed = false, t; const b = el("button", { className: "wf-btn warn" }, "Delete from library");
    b.onclick = async () => {
      if (!armed) { armed = true; b.classList.add("arm"); b.textContent = "Tap again to delete"; t = setTimeout(() => { armed = false; b.classList.remove("arm"); b.textContent = "Delete from library"; }, 3000); return; }
      clearTimeout(t); b.disabled = true; b.textContent = "Deleting…";
      const r = await post("/api/library/delete", { type: i.type, id: i.id });
      if (!r.ok) { b.disabled = false; armed = false; b.classList.remove("arm"); b.textContent = "Delete from library"; out.className = "lib-result bad"; out.textContent = r.error || "Could not delete it."; return; }
      detail = null; await load(); render();
    };
    return b;
  }
  async function renderDetail() {
    const i = detail;
    TOP.appendChild(ib("back", () => { detail = null; render(); }, "Back"));
    const tt = el("div", { className: "tt" }); tt.appendChild(el("b", {}, i.name)); tt.appendChild(el("small", {}, (LABEL[i.type] || i.type) + " · not installed")); TOP.appendChild(tt);
    const S = el("div", { className: "wf-scroll" }); BODY.appendChild(S);
    const tags = el("div", { className: "lib-tags", style: "margin-bottom:12px" }); for (const s of i.sources) tags.appendChild(el("span", { className: "wf-pill" }, s)); S.appendChild(tags);
    if (i.description) S.appendChild(el("p", { style: "margin:0 0 12px;color:var(--dim);font-size:14px" }, i.description));
    const out = el("div", { className: "lib-result" }), acts = el("div", { className: "wf-btns lib-actions" });
    if (ADDABLE.has(i.type)) acts.appendChild(el("button", { className: "wf-btn pri", onclick: () => addToProject(i, out) }, "Add to project"));
    acts.appendChild(deleteBtn(i, out)); S.appendChild(acts); S.appendChild(out);
    S.appendChild(el("div", { className: "lib-fine" }, ADDABLE.has(i.type) ? "Add copies it into one project (never overwrites). Delete removes it from this library only; copies already added to projects stay." : "Plugins and marketplaces can't be added to a project from here. Delete removes it from this library only."));
    if (i.type === "mcp") { S.appendChild(el("div", { className: "lib-note" }, "Secrets are hidden here. The real definition stays on disk, unused.")); S.appendChild(el("pre", { className: "lib-pre" }, JSON.stringify(i.server, null, 2))); return; }
    if (i.type !== "skill" && i.type !== "command" && i.type !== "agent") return;
    const hold = el("div", { className: "lib-empty" }, "Loading…"); S.appendChild(hold);
    try {
      const r = await fetch("/api/library/item?type=" + encodeURIComponent(i.type) + "&id=" + encodeURIComponent(i.id), { credentials: "same-origin", cache: "no-store" });
      const j = await r.json(); if (detail !== i) return; hold.remove();
      if (!j.ok) { S.appendChild(el("div", { className: "lib-empty" }, j.error || "not found")); return; }
      if (j.files && j.files.length > 1) S.appendChild(el("div", { className: "lib-files" }, "Files: " + j.files.join(", ")));
      S.appendChild(el("pre", { className: "lib-pre" }, j.text + (j.truncated ? "\n\n… truncated" : "")));
    } catch (e) { hold.textContent = "Could not load: " + e.message; }
  }
  load(); // so the entry shows counts
})();
