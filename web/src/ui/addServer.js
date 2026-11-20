// Add an SSH server from the console. The server appends one Host block to ~/.ssh/config (servers.js addHost); every field is checked there against a strict
// whitelist, and these checks only give the answer sooner. No password or key text is ever typed here: a key is the NAME of a file already in ~/.ssh.
import { h } from "../lib/dom.js";
import { button, modal } from "../components.js";
import { addServer, checkServer } from "../lib/data.js";
import { showServerDetail } from "./fleet.js";

const FIELDS = [
  ["alias", "Name", "text", "e.g. build-box (what it is called in the sidebar)", true],
  ["host", "Address", "text", "A host name or IP address, e.g. 192.168.1.20", true],
  ["user", "User", "text", "Optional. Leave empty to use ssh's default", false],
  ["port", "Port", "number", "Optional, 22 by default", false],
  ["key", "Key file", "text", "Optional: the name of a key already in .ssh, e.g. id_ed25519", false],
];

export function openAddServer({ refreshLists } = {}) {
  const inputs = {}, err = h("p", { class: "srvd-bad", role: "alert", hidden: true }), note = h("p", { class: "empty-note" }, "Pi-web does not store passwords. The computer must already accept your key. The first time, connect to it once from a terminal so its host key is trusted (pi-web never trusts a host key by itself).");
  const rows = FIELDS.map(([id, label, type, ph, req]) => {
    const inp = h("input", { class: "field", type, name: id, placeholder: ph, autocomplete: "off", spellcheck: "false", required: req ? "" : null, ...(id === "port" ? { min: "1", max: "65535", inputmode: "numeric" } : {}), "aria-label": label });
    inputs[id] = inp;
    return h("label", { class: "as-row" }, h("span", { class: "as-k" }, label + (req ? "" : " (optional)")), inp);
  });
  // Upload a private key instead of naming one: the file's text goes to the server, which checks it (a real key, no passphrase), saves it in .ssh as pi-web-<name> for the owner
  // only, and points the new Host at it. The text is kept in this variable only until the request is sent.
  let keyText = "";
  const upStatus = h("span", { class: "as-up-t" }, "or upload one");
  const pick = h("input", { type: "file", hidden: true, "aria-label": "Private key file", onChange: async () => {
    const f = pick.files && pick.files[0]; keyText = ""; inputs.key.disabled = false; upStatus.textContent = "or upload one"; show("");
    if (!f) return;
    if (f.size > 12 * 1024) { show("That file is too big to be a private key."); pick.value = ""; return; }
    try { keyText = await f.text(); } catch { show("Could not read that file."); pick.value = ""; return; }
    if (!/^\s*-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(keyText)) { keyText = ""; pick.value = ""; show("That is not a private key file (it should start with -----BEGIN ... PRIVATE KEY-----)."); return; }
    inputs.key.value = ""; inputs.key.disabled = true; upStatus.textContent = f.name + " (saved in .ssh when you add the server)";
  } });
  const upRow = h("div", { class: "as-up" }, h("button", { type: "button", class: "btn btn--ghost", onClick: () => pick.click() }, "Choose key file…"), upStatus, pick);
  rows[FIELDS.findIndex((f) => f[0] === "key")].append(upRow);
  const body = h("form", { class: "as-form", onSubmit: (e) => { e.preventDefault(); save(); } }, err, ...rows, note);      // the error comes first so it is never below the fold
  let busy = false;
  const addBtn = button("Add server", { variant: "primary", onClick: () => save() });
  const m = modal({ title: "Add a server", body, foot: [addBtn, button("Cancel", { onClick: () => m.close() })] });
  setTimeout(() => inputs.alias.focus(), 30);
  async function save() {
    if (busy) return;
    const v = Object.fromEntries(Object.entries(inputs).map(([k, el]) => [k, el.value.trim()]));
    if (!v.alias || !v.host) { show("Fill in the name and the address."); return; }
    busy = true; addBtn.disabled = true; addBtn.textContent = "Adding"; show("");
    const r = await addServer(keyText ? { ...v, key: "", keyText } : v);
    if (r && r.ok) keyText = "";
    if (!r || !r.ok) { busy = false; addBtn.disabled = false; addBtn.textContent = "Add server"; show((r && r.error) || "Could not add the server."); return; }
    addBtn.textContent = "Checking the connection";
    await checkServer(r.server.alias); if (refreshLists) refreshLists();      // the first check can take a few seconds; the detail sheet then says why it is red, if it is
    m.close(); showServerDetail(r.server, refreshLists);
  }
  function show(t) { err.textContent = t; err.hidden = !t; }
  return m;
}
