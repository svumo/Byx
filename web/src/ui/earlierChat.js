// An earlier chat, read-only (route #/earlier/<id>). It shows the old conversation as a plain scrollable list and offers one thing: "Continue in Claude Code",
// which starts a NEW terminal that is given a hand-off note made from the last turns (the server builds it, see terminal-bridge.js opContinue).
// There is no composer, no chips and no running state: nothing is running this chat any more.
import { h, clear, put } from "../lib/dom.js";
import { projColor } from "../lib/projColor.js";
import { icon } from "../lib/icons.js";
import { chip, menu, menuButton } from "../components.js";
import { getJson } from "../lib/socket.js";
import { createChatLog } from "./chat.js";
import { accountList, accountColor, baseName, projectOf } from "../lib/group.js";
import { earlierTitle, earlierWhen, continueNote } from "../lib/earlierChats.js";
import { createContinueTracker } from "../lib/earlierContinue.js";

export function createEarlierChatView({ ws, bus, getState, nav, noteFor }) {
  let curId = null, chat = null, loadErr = "", loading = false, account = "", startErr = "", seq = 0;
  // Requests that have not been answered yet, per earlier chat. They outlive the 20 s "slow" point and a change of screen: the button stays off until the
  // answer comes (even a late one) or the new terminal shows in the terminal list, so a second click can never start a second terminal.
  const flights = createContinueTracker({});
  const log = createChatLog();
  const head = h("header", { class: "chat-head" });
  const banner = h("div", { class: "earlier-banner", role: "note" });
  const err = h("div", { class: "earlier-err", role: "alert", hidden: true });
  const body = h("div", { class: "chat-body" }, log.el);
  const el = h("section", { class: "chat chat--earlier", "aria-label": "Earlier chat (read-only)" }, head, banner, err, body);

  const rawList = () => (getState().earlierChats || []).find((c) => c.id === curId) || null;

  function drawHead() {
    const row = chat || rawList(), st = getState(), proj = row ? projectOf(row.cwd, st.projects) : null;
    clear(head);
    put(head,
      menuButton(),
      h("div", { class: "chat-title" }, h("b", null, row ? earlierTitle(row) : "Earlier chat"), h("div", { class: "chat-sub" },
        row && row.cwd ? chip({ label: proj ? proj.name : baseName(row.cwd) || "Home", dot: proj ? projColor(row.cwd) : "var(--tx3)", dotTitle: proj ? proj.name : null, title: row.cwd }) : null,
        row && row.model ? chip({ label: row.model, title: "The model used last", disabled: true }) : null,
        row && row.at ? chip({ label: earlierWhen(row.at), title: "Last written", disabled: true }) : null)),
      h("span", { class: "grow" }),
      h("span", { class: "pill pill--idle" }, h("span", { class: "dot dot--stopped" }), "Read-only"));
  }

  function drawBanner() {
    clear(banner);
    const accLabel = account || "auto", busy = flights.busy(curId), slow = flights.slow(curId);
    put(banner,
      h("p", { class: "earlier-text" }, "This is an earlier chat. It is kept for reading. To go on with it, start a Claude Code terminal: it is given the last few turns as a hand-off note."),
      h("div", { class: "earlier-actions" },
        chip({ label: ["Account: ", accLabel, " ", icon("chevron", 12)], dot: account ? accountColor(account) : null, title: "Auto uses the account this chat last ran on if it is signed in, else your default account",
          onClick: (e) => menu(e.currentTarget, [{ label: "Auto", hint: "last used, else default", value: "", selected: !account }, ...accountList().map((a) => ({ label: a.id, dot: a.color, value: a.id, selected: a.id === account }))], (it) => { account = it.value; drawBanner(); }) }),
        h("button", { class: "btn btn--primary", type: "button", disabled: busy || !chat ? true : null, onClick: start }, busy ? "Starting…" : [icon("send", 15), "Continue in Claude Code"])));
    const text = startErr || (slow ? "Still waiting for the server. The terminal may already be starting: this page opens it as soon as it shows up in the sidebar. Continue stays off until then." : "");
    err.hidden = !text; err.textContent = text; err.className = "earlier-err" + (startErr ? "" : " earlier-err--wait");
  }

  function start() {
    if (!chat || flights.busy(curId)) return;
    const rid = "pc" + (++seq) + "-" + Date.now(), earlierId = curId;
    const f = flights.begin({ earlierId, rid, knownIds: (getState().v2terms || []).map((t) => t.id), name: String(chat.name || "Earlier chat").slice(0, 60), onSlow: () => { if (curId === earlierId) drawBanner(); } });
    if (!f) return;
    startErr = ""; drawBanner();
    if (!ws.send({ type: "v2_term_continue", earlierId, account, rid })) { flights.cancel(f); startErr = "Not connected to the server. Try again in a moment."; drawBanner(); }
  }
  // Goes to the new terminal when the person is still on the earlier chat that asked for it; if they moved on, the terminal is simply in the sidebar.
  function arrived(f, id, handoff) {
    if (handoff) { const note = continueNote(handoff); if (note) noteFor(id, "", note); }
    if (curId === f.earlierId) nav("#/sessions/" + encodeURIComponent(id)); else drawBanner();
  }
  // The server answers with the same messages as a new chat. A request is matched by its id, so the answer counts however late it is.
  bus.on("v2_term_created", (m) => {
    const f = flights.reply(m.rid); if (!f) return;
    const id = m.terminal && m.terminal.id;
    if (!id) { if (curId === f.earlierId) { startErr = "The server did not say which terminal it started. Check the sidebar."; } drawBanner(); return; }
    arrived(f, id, m.handoff);
  });
  bus.on("v2_term_error", (m) => {
    const f = flights.reply(m.rid); if (!f) return;
    if (curId === f.earlierId) startErr = m.error || "Could not start the terminal";
    drawBanner();
  });

  async function load(id) {
    loading = true; loadErr = ""; chat = null; log.reset(); drawHead(); drawBanner();
    const r = await getJson("/api/v2/earlier-chats/" + encodeURIComponent(id));
    if (id !== curId) return;                                     // another chat was opened meanwhile
    loading = false;
    if (!r || !r.ok) { loadErr = "That earlier chat could not be read. It may have been moved or deleted."; log.note("err", loadErr); drawHead(); drawBanner(); return; }
    chat = r.chat; drawHead(); drawBanner();
    if (!chat.messages.length) log.note("", "There are no messages to show in this chat.");
    else log.show(chat.messages);
    if (chat.truncated) { const first = log.el.firstChild; log.el.insertBefore(h("div", { class: "note" }, "Only the last " + chat.messages.length + " messages are shown."), first); }
  }

  return {
    el,
    update(st) {
      const id = st.route.id;
      // a slow request whose terminal has shown up in the list is finished, answer or not
      for (const { flight, terminal } of flights.appeared(st.v2terms)) arrived(flight, terminal.id, null);
      if (id !== curId) { curId = id; startErr = ""; if (id) load(id); else { chat = null; drawHead(); drawBanner(); } return; }
      if (!chat && !loading) drawHead();                          // the list arrived after the page did: the title can be filled in
    },
    hide() { /* a request that is still out keeps waiting for its answer: see `flights` */ },
  };
}
