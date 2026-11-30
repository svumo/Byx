// A record a Byx Desktop synced to this Server, read-only (route #/synced/<device id>~<cli>~<sid>; v2/synced.js). It shows the conversation as a plain list and offers
// "Continue here in a new chat", which starts a NEW chat on this Server with a short note of the last turns (the server builds it: create.ts opContinueSynced), and Delete.
// There is no composer, no chips and no running state: nothing here runs that chat, and Sync carries no live state.
import { h, clear, put } from "../lib/dom.js";
import { icon } from "../lib/icons.js";
import { menu, menuButton, armedButton, tag, pill } from "../components.js";
import { createArms } from "../lib/armed.js";
import { getJson, postJson } from "../lib/socket.js";
import { createChatLog } from "./chat.js";
import { accountList } from "../lib/group.js";
import { earlierWhen } from "../lib/earlierChats.js";
import { parseSyncedId, syncedTitle, cliName, syncedImageSrc, agoText } from "../lib/syncedChats.js";

export function createSyncedChatView({ getState, nav, refreshSynced = () => {}, noteFor = () => {} }) {
  let curId = null, chat = null, account = "", err = "", busy = false;
  const arms = createArms();
  const log = createChatLog({ imageSrc: (b) => { const p = parseSyncedId(curId); return p ? syncedImageSrc(p.deviceId, b.sha256) : ""; } });
  // Spec 6.12 (concept #synced): the page header (the device square, the title, device / kind / model / "2h ago" tags, the Read-only pill), the banner card
  // (why it cannot be resumed, the account picker tag, "Continue here in a new chat", Delete in two steps), then the transcript in the chat style.
  const head = h("header", { class: "hd synced-hd" });
  const banner = h("div", { class: "sbanner", role: "note" });
  const errEl = h("div", { class: "earlier-err", role: "alert", hidden: true });
  const el = h("section", { class: "chat chat--earlier", "aria-label": "Synced chat (read-only)" }, head, banner, errEl, h("div", { class: "chat-body" }, log.el));
  const listRow = () => { const p = parseSyncedId(curId); return p ? ((getState().synced || {}).records || []).find((r) => r.deviceId === p.deviceId && r.cli === p.cli && r.sid === p.sid) || null : null; };

  function drawHead() {
    const row = chat || listRow();
    clear(head);
    put(head, menuButton(),
      h("div", { class: "hd-t" }, h("span", { class: "hd-sq", "aria-hidden": "true" }), h("h2", null, row ? syncedTitle(row) : "Synced chat"),
        row ? h("span", { class: "chipsrow" },
          tag(row.deviceName || "a device", { title: "The device this chat ran on" }),
          tag(cliName(row.cli)),
          row.model ? tag(row.model, { title: "The model used last" }) : null,
          row.lastActiveAt ? tag(agoText(row.lastActiveAt), { title: "Last active on the device: " + earlierWhen(row.lastActiveAt) }) : null) : null),
      h("div", { class: "acts" }, pill("idle", "Read-only")));
  }
  function drawBanner() {
    clear(banner);
    const row = chat || listRow(), when = row && row.syncedAt ? agoText(row.syncedAt) : "";
    put(banner,
      h("p", null, "Synced from " + ((row && row.deviceName) || "a device") + (when ? ", last update " + when : "") + ", read-only. It cannot be resumed here. To go on with it, start a new chat on this Server: it is given the last few turns as a hand-off note." + (chat && !chat.paired ? " That device was removed from this Server." : "")),
      h("div", { class: "chipsrow sbanner-acts" },
        tag("Account: " + (account || "default"), { title: "The account the new chat runs on",
          onClick: (e) => menu(e.currentTarget, [{ label: "Default", value: "", selected: !account }, ...accountList().map((a) => ({ label: a.id, dot: a.color, value: a.id, selected: a.id === account }))], (it) => { account = it.value; drawBanner(); }) }),
        h("button", { class: "btn btn--primary", type: "button", disabled: busy || !chat ? true : null, onClick: start }, busy ? "Starting…" : [icon("send", 15), "Continue here in a new chat"]),
        chat ? armedButton({ label: "Delete", confirmLabel: "Confirm delete", variant: "ghost", arms, armKey: "synced:" + curId, onConfirm: remove }) : null));
    errEl.hidden = !err; errEl.textContent = err; errEl.className = "earlier-err";
  }
  async function start() {
    const p = parseSyncedId(curId); if (!p || busy) return;
    busy = true; err = ""; drawBanner();
    const id = curId, r = await postJson("/api/v2/synced/continue", { ...p, account, rid: "sc" + Date.now() });
    busy = false;
    if (r && r.ok && r.terminal && r.terminal.id) {
      if (r.handoff && r.handoff.folderFellBack) noteFor(r.terminal.id, "", "The synced chat's folder is not on this Server (or is not a project here), so this chat started in your home folder. The hand-off note says where it was working.");
      if (curId === id) nav("#/sessions/" + encodeURIComponent(r.terminal.id)); return;
    }
    err = (r && r.error) || "Could not start the chat"; if (curId === id) drawBanner();
  }
  async function remove() {
    const p = parseSyncedId(curId); if (!p) return;
    const r = await postJson("/api/v2/synced/delete", p);
    if (r && r.ok) { refreshSynced(); nav("#/fleet"); return; }
    err = (r && r.error) || "Could not delete it"; drawBanner();
  }
  async function load(id) {
    chat = null; err = ""; log.reset(); drawHead(); drawBanner();
    const p = parseSyncedId(id);
    const r = p ? await getJson("/api/v2/synced/record?device=" + encodeURIComponent(p.deviceId) + "&cli=" + p.cli + "&sid=" + p.sid) : null;
    if (id !== curId) return;
    if (!r || !r.ok) { log.note("err", "That synced chat could not be read. It may have been deleted."); drawHead(); drawBanner(); return; }
    chat = { ...r.chat, syncedAt: (listRow() || {}).syncedAt || 0 }; drawHead(); drawBanner();
    if (!chat.messages.length) log.note("", "There are no messages to show in this chat yet.");
    else log.show(chat.messages);
    if (chat.truncated) log.el.prepend(h("p", { class: "note synced-cap" }, "Only the last " + chat.messages.length + " messages are shown."));
  }
  return {
    el,
    update(st) {
      const id = st.route.id;
      if (id !== curId) { curId = id; busy = false; account = ""; if (id) load(id); else { chat = null; drawHead(); drawBanner(); } return; }
      if (!chat) drawHead();
    },
  };
}
