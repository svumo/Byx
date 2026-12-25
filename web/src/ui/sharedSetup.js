// Settings › Shared setup (spec 6.9, concept #prefs setSec=shared): Share my setup between accounts. One tickbox: every account of Claude Code, GitHub Copilot and OpenAI Codex gets the same instructions, skills and MCP
// servers. Files are linked (never over something an account already has), MCP servers are passed when a chat starts, no login is ever opened. Server: v2/shared-setup.js.
// Everything the server sends goes in as text.
import { h, clear } from "../lib/dom.js";
import { button, switchEl, card, item } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { ITEMS, stateWord, summaryLine, resultLine, mcpTools, importable, itemName, memoryWords, mergeable, mergeLine, memoryOffLine } from "../lib/sharedData.js";
import { toolName } from "../lib/loginsData.js";
import { isReduced, readOnlyLine } from "../lib/readOnlyView.js";

const URL_ = "/api/v2/shared";

export function createSharedSetup() {
  let v = null, note = "", noteBad = false, busy = false, loadedAt = 0, draft = null;
  const el = h("div", { class: "grp sh" });

  async function load(force) {
    if (busy || (!force && v && Date.now() - loadedAt < 15000)) return;
    const r = await getJson(URL_); loadedAt = Date.now();
    if (r && r.ok) { v = r; if (draft === null) draft = r.instructions || ""; } else if (!v) v = { failed: true, accounts: [], sources: {}, mcp: { servers: [] }, items: {} };
    draw();
  }
  const say = (t, bad) => { note = t; noteBad = !!bad; draw(); };
  async function send(body, done) {
    busy = true; say("Working…"); const r = await postJson(URL_, body); busy = false;
    if (r && r.ok) { v = r.view || r; draft = (r.view || r).instructions || ""; note = done ? done(r) : resultLine(r); noteBad = !!(r.problems && r.problems.length); draw(); return; }
    say((r && r.error) || "That did not work.", true);
  }

  // A setting in an item row [.li]: the words on the left, the switch on the right.
  const tick = (label, checked, onChange, hint) => h("div", { class: "li" }, h("div", { class: "li-t" }, h("b", null, label), hint ? h("small", null, hint) : null), switchEl({ checked, onChange, label }));

  function accountsTable() {
    if (!v.enabled || !v.accounts.length) return null;
    // Project memory (Claude accounts, when its item is on): one line per account in counts, and Merge into shared for an account with notes of its own
    const memory = (a) => (a.memory ? [
      ...memoryWords(a.memory).map(([t, tone], i) => h("div", { class: "kv" }, h("span", null, i ? "" : itemName("memory")), h("b", { class: "sh-st sh-st--" + tone }, t))),
      mergeable(a.memory) ? h("div", { class: "prov-btns" }, button("Merge into shared", { disabled: busy, title: "Moves this account's own project notes into your memory store. A note that differs from the shared one is kept under both names.", onClick: () => send({ op: "merge", account: a.id }, mergeLine) })) : null,
    ].filter(Boolean) : []);
    return h("div", { class: "sh-grid" }, ...v.accounts.map((a) => h("div", { class: "acc-card" },
      h("div", { class: "acc-h" }, h("b", null, a.label), h("span", { class: "grow" }), h("span", { class: "st st--idle" }, toolName(a.kind))),
      ...(a.rows.filter((r) => r.state !== "no-source").length ? a.rows.filter((r) => r.state !== "no-source").map((r) => { const [t, tone] = stateWord(r.state); return h("div", { class: "kv" }, h("span", null, itemName(r.item)), h("b", { class: "sh-st sh-st--" + tone }, t)); }) : a.memory ? [] : [h("div", { class: "kv" }, h("span", null, "Nothing in the shared folder for this tool yet"), h("b", null, "-"))]),
      ...memory(a))));
  }
  function instructionsBox() {
    const seed = importable(v);
    return h("div", { class: "sh-box" },
      h("b", null, "Shared instructions"),
      h("p", { class: "set-p" }, "Written once here; every account reads it as its own instructions file. Anything an account already has in its own file stays as it is."),
      (() => { const t = h("textarea", { class: "field sh-text", rows: "7", maxlength: "20000", name: "shared-instructions", "aria-label": "Shared instructions", placeholder: "For example: answer briefly, use British spelling, run the tests before saying done." }); t.value = draft || ""; t.addEventListener("input", () => { draft = t.value; }); return t; })(),
      h("div", { class: "prov-btns" },
        button("Save instructions", { variant: "primary", disabled: busy, onClick: () => send({ op: "instructions", text: draft || "" }, () => "Saved. Every account that has no instructions of its own now uses them.") }),
        ...seed.map((a) => button("Start from " + a.label + "'s file", { variant: "ghost", disabled: busy, title: "Copies this account's own instruction file into the shared one (once, you can edit it after)", onClick: () => send({ op: "import", account: a.id }, () => "Copied from " + a.label + ". Its own file was left as it was.") }))));
  }
  function mcpBox() {
    if (!v.items.mcp) return null;
    const s = v.mcp.servers;
    return h("div", { class: "sh-box" },
      h("b", null, "MCP servers"),
      s.length ? null : h("p", { class: "set-p" }, "None listed yet. Servers are read from " + v.mcp.file + " (an mcpServers list, the same shape Claude Code's .mcp.json uses); add one there and it is passed to the next chat on every account."),
      ...s.map((x) => h("div", { class: "kv" }, h("span", { class: "mono" }, x.name), h("b", null, mcpTools(x) + (x.why ? "  -  " + x.why : "")))),
      s.length ? h("p", { class: "set-p" }, "A server with a secret in it (an environment value or a header) goes to Claude only, which fills the secret in itself. For Copilot and Codex, add that one inside the tool.") : null);
  }

  // While it is off, the section leads with why to turn it on and one clear button (recommended); the safety words follow as a reason not to wait.
  function pitch() {
    return h("div", { class: "sh-pitch", role: "region", "aria-label": "Turn on shared setup" },
      h("div", { class: "sh-pitch-h" }, h("b", null, "Set up once, use it on every account"), h("span", { class: "pill p-run" }, "Recommended")),
      h("ul", { class: "sh-pitch-l" },
        h("li", null, "Write your instructions once and every account follows them, Claude Code, Copilot and Codex alike."),
        h("li", null, "Your skills and MCP servers are there on every login, so a second account is ready to work, not a blank install."),
        h("li", null, "Change something in one place and every account has it on its next chat.")),
      h("div", { class: "sh-pitch-acts" }, button("Turn on shared setup", { variant: "primary", disabled: busy, onClick: () => send({ op: "set", enabled: true }) })),
      h("p", { class: "sh-pitch-safe" }, "Safe to try: it never touches a login, never replaces a file an account already has, and turning it off removes only the links it made."));
  }

  function draw() {
    clear(el);
    el.append(h("h3", null, "Share my setup between accounts"));
    if (!v) { el.append(h("p", { class: "d" }, "Loading…")); return; }
    if (v.failed) { el.append(h("p", { class: "prov-note prov-note--bad", role: "status" }, "Could not load the shared setup from the server.")); return; }
    if (isReduced(v)) {      // what is on, and counts: no switch, the Server refuses every change from here
      const n = v.counts || {};
      el.append(h("p", { class: "d" }, (v.enabled ? "On for " + n.accounts + (n.accounts === 1 ? " account. " : " accounts. ") : "Off. ") + readOnlyLine("the shared folder, the instructions and the servers are")),
        ...(v.enabled ? [card(ITEMS.map((i) => { const c = i.key === "mcp" ? n.servers : n[i.key]; return item(i.label, v.items[i.key] && typeof c === "number" ? c + " shared" : "", h("b", null, v.items[i.key] ? "On" : "Off")); }), { list: true })] : []));
      return;
    }
    if (!v.enabled) el.append(pitch());
    else el.append(h("p", { class: "d" }, "Every account, whichever tool it is, starts with the same instructions, skills and MCP servers. It never touches a login, never replaces a file an account already has, and turning it off removes only the links it made."));
    el.append(h("p", { class: "d" }, "Chat history is not shared: to bring a conversation across, use Carry on in a new chat."));
    const rows = [tick("Same instructions, skills and MCP servers on every account", v.enabled, (on) => send({ op: "set", enabled: on }), summaryLine(v))];
    if (v.enabled) {
      rows.push(...ITEMS.map((i) => tick(i.label, !!v.items[i.key], (on) => send({ op: "set", items: { [i.key]: on } }, i.key === "memory" && !on ? memoryOffLine : undefined), i.hint + (i.key !== "mcp" && v.sources[i.key] !== undefined ? "  (" + (typeof v.sources[i.key] === "number" ? v.sources[i.key] + " in the shared folder" : v.sources[i.key] ? "file found" : "no file yet") + ")" : ""))),
        h("div", { class: "li" }, h("div", { class: "li-t" }, h("b", null, "Shared folder"), h("small", { class: "mono" }, v.dir)), button("Check again", { variant: "ghost", disabled: busy, onClick: () => send({ op: "recheck" }) })));
    }
    el.append(card(rows, { list: true }));
    if (v.enabled) el.append(...[accountsTable(), v.items.instructions ? instructionsBox() : null, mcpBox()].filter(Boolean));
    if (note) el.append(h("div", { class: "prov-note" + (noteBad ? " prov-note--bad" : ""), role: "status" }, note));
  }
  draw();
  return { el, update() { load(false); } };
}
