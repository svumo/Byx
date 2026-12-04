// Add an SSH host from the console (concept ov=addsrv: a sheet, each label above its field). The server appends one Host block to ~/.ssh/config (servers.js addHost); every field is checked there against a strict
// whitelist, and these checks only give the answer sooner. No password or key text is ever typed or uploaded here (SG-6b): a key is the NAME of a file already in ~/.ssh.
import { byxText } from "../lib/brand.js";
import { h } from "../lib/dom.js";
import { button, modal } from "../components.js";
import { addServer, checkServer } from "../lib/data.js";
import { showServerDetail } from "./fleet.js";

const FIELDS = [
  ["alias", "Name", "text", "build-box", true],
  ["host", "Address", "text", "build-box.example.net or 192.0.2.20", true],
  ["user", "User", "text", "ssh's default", false],
  ["port", "Port", "number", "22", false],
  ["key", "Key file in ~/.ssh", "text", "id_ed25519", false],
];

export function openAddServer({ refreshLists } = {}) {
  const inputs = {}, err = h("p", { class: "srvd-bad", role: "alert", hidden: true }), note = h("p", { class: "as-note" }, ...byxText("Adds one Host block to ~/.ssh/config. No password or key text is typed here. The first time, connect to it once from a terminal so its host key is trusted (Byx never trusts a host key by itself)."));
  const rows = FIELDS.map(([id, label, type, ph, req]) => {
    const inp = h("input", { class: "field", type, name: id, placeholder: ph, autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false", required: req ? "" : null, ...(id === "port" ? { min: "1", max: "65535", inputmode: "numeric" } : {}), "aria-label": label });
    inputs[id] = inp;
    return h("label", { class: "as-row" }, h("span", { class: "as-k" }, label + (req ? "" : " (optional)")), inp);      // the concept's .fl: the label above its field
  });
  const body = h("form", { class: "as-form", onSubmit: (e) => { e.preventDefault(); save(); } }, err, ...rows, note);      // the error comes first so it is never below the fold
  let busy = false;
  const addBtn = button("Add", { variant: "pri", onClick: () => save() });
  const m = modal({ title: "Add an SSH host", body, cls: "as-sheet", foot: [button("Cancel", { variant: "ghost", onClick: () => m.close() }), addBtn] });
  setTimeout(() => inputs.alias.focus(), 30);
  async function save() {
    if (busy) return;
    const v = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value.trim()]));
    if (!v.alias || !v.host) { show("Fill in the name and the address."); return; }
    busy = true; addBtn.disabled = true; addBtn.textContent = "Adding"; show("");
    const r = await addServer(v);
    if (!r || !r.ok) { busy = false; addBtn.disabled = false; addBtn.textContent = "Add"; show((r && r.error) || "Could not add the SSH host."); return; }
    addBtn.textContent = "Checking the connection";
    await checkServer(r.server.alias); if (refreshLists) refreshLists();      // the first check can take a few seconds; the detail sheet then says why it is red, if it is
    m.close(); showServerDetail(r.server, refreshLists);
  }
  function show(t) { err.textContent = t; err.hidden = !t; }
  return m;
}
