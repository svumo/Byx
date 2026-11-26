// Quick new chat: the small window the split view's + list turns into ("New chat" at its top). Just the essentials: the first message, Agent or Plan,
// the model and the project folder. Start sends the same v2_term_create as the new-chat screen (lib/newChatModels.js), on the account new chats start on,
// and hands the new chat's id to onStarted (the split view opens it as a tab of that window).
import { h, clear } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { menu, segmented } from "../components.js";
import { accountOrDefault, baseName, projectOf } from "../lib/group.js";
import { modelKind } from "../lib/accounts.js";
import { modelsFor, modelStorageKey, termModel, modelLabel, newChatMessage, folderIssue, createStartTracker } from "../lib/newChatModels.js";
import { projColor } from "../lib/projColor.js";

const ls = { get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } }, set(k, v) { try { localStorage.setItem(k, v); } catch { /* ignore */ } } };
let open = null;
export function closeQuickNew() { if (open) open.close(); }

/** anchor: the button it opens under. project: the folder to start in (the window's project, "" = home). onStarted(id): the chat was started. */
export function openQuickNew(anchor, { ws, bus, getState, project = "", onStarted }) {
  closeQuickNew();
  const account = accountOrDefault(ls.get("byx.v2.accountPref", "")), kind = modelKind(account), mKey = modelStorageKey(kind);
  let mode = "agent", folder = project, model = termModel(kind, ls.get(mKey, "")), busy = false, timer = 0;
  const tracker = createStartTracker();
  const projects = () => getState().projects || [];
  if (projects().length && folderIssue(folder, projects())) folder = "";      // a window outside every project starts at home

  const ta = h("textarea", { class: "qn-ta", rows: 3, placeholder: "Describe a task", "aria-label": "First message" });
  const go = h("button", { class: "sendbtn qn-go", type: "button", "aria-label": "Start the chat", title: "Start (Enter)" }, icon("send", 16));
  const row = h("div", { class: "qn-row" }), msg = h("div", { class: "qn-msg", role: "status" });
  const el = h("div", { class: "qn", role: "dialog", "aria-label": "New chat" },
    h("div", { class: "qn-h" }, h("b", null, "New chat"), h("span", { class: "grow" }), h("button", { class: "qn-x", type: "button", "aria-label": "Close", title: "Close", onClick: () => close() }, icon("x", 14))),
    ta, row, msg);
  const pill = (label, title, onClick, dot) => h("button", { class: "qn-pill", type: "button", title, onClick }, dot ? h("span", { class: "dot", style: { background: dot } }) : null, h("span", { class: "qn-pl" }, label), icon("chevron", 12));

  function drawRow() {
    const p = projectOf(folder, projects());
    clear(row);
    row.append(
      segmented({ options: [{ value: "agent", label: "Agent" }, { value: "plan", label: "Plan" }], value: mode, onChange: (v) => { mode = v; ta.focus(); } }),
      pill(modelLabel(kind, model), "Model", (e) => menu(e.currentTarget, modelsFor(kind).map((m) => ({ label: m[1], value: m[0], selected: m[0] === model })), (it) => { model = it.value; ls.set(mKey, model); drawRow(); ta.focus(); })),
      pill(p ? p.name : folder ? baseName(folder) : "Home", folder || "Your home folder", (e) => menu(e.currentTarget, [{ title: "Project folder" },
        ...projects().map((x) => ({ label: x.name, value: x.path, dot: projColor(x.path), selected: !!p && p.path === x.path })), { label: "Home", hint: "your home folder", value: "", selected: !folder }],
      (it) => { folder = it.value; drawRow(); ta.focus(); }), p ? projColor(p.path) : null),
      h("span", { class: "grow" }), go);
  }
  const say = (k, t) => { msg.className = "qn-msg" + (k ? " " + k : ""); msg.textContent = t; };
  function fail(t) { clearTimeout(timer); busy = false; go.disabled = false; ta.disabled = false; say("err", t); ta.focus(); }
  function start() {
    if (busy) return;
    const text = ta.value.trim(); if (!text) { ta.focus(); return; }
    const issue = projects().length ? folderIssue(folder, projects()) : ""; if (issue) { say("err", issue); return; }
    let name = text.replace(/\s+/g, " "); if (name.length > 40) name = name.slice(0, 40).replace(/\s\S*$/, "") + "…";
    const b = tracker.begin(); if (b.busy) return;
    let out; try { out = newChatMessage({ text, name, account, kind, project: folder, model, plan: mode === "plan", rid: b.rid }); } catch (e) { tracker.abort(); say("err", e.message); return; }
    busy = true; go.disabled = true; ta.disabled = true; say("", "Starting…");
    timer = setTimeout(() => { if (tracker.expire()) fail("The server did not answer. Check the sidebar: the chat may have been started."); }, 20500);
    if (!ws.send(out)) { tracker.abort(); fail("Not connected to the server. Try again in a moment."); }
  }
  const offOk = bus.on("v2_term_created", (m) => {
    if (!tracker.claim(m)) return;
    const id = m.terminal && m.terminal.id; if (!id) { fail("The server did not say which chat it started"); return; }
    close(); onStarted(id);
  });
  const offErr = bus.on("v2_term_error", (m) => { if (tracker.failure(m)) fail(m.error || "Could not start the chat"); });
  ta.addEventListener("keydown", (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); start(); } });
  ta.addEventListener("input", () => { ta.style.height = "auto"; ta.style.height = Math.min(ta.scrollHeight, 220) + "px"; });
  go.addEventListener("click", start);

  const away = (e) => { if (el.contains(e.target) || anchor.contains(e.target) || (e.target.closest && e.target.closest(".menu"))) return; if (!busy) close(); };
  const key = (e) => { if (e.key === "Escape" && !document.querySelector(".menu")) { e.stopPropagation(); close(); } };
  function close() {
    if (open !== api) return; open = null; clearTimeout(timer); offOk(); offErr(); el.remove();
    document.removeEventListener("pointerdown", away, true); document.removeEventListener("keydown", key, true);
  }
  const api = { close, el };
  drawRow(); document.body.append(el);
  const r = anchor.getBoundingClientRect(), eh = el.offsetHeight, ew = el.offsetWidth;
  const above = r.bottom + eh + 8 > innerHeight && r.top > eh + 8;
  el.style.top = Math.max(8, above ? r.top - eh - 6 : r.bottom + 6) + "px";
  el.style.left = Math.max(8, Math.min(r.left, innerWidth - ew - 8)) + "px";
  document.addEventListener("pointerdown", away, true); document.addEventListener("keydown", key, true);
  open = api; ta.focus();
  return api;
}
