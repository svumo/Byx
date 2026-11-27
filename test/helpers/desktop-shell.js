// Byx Desktop's shell as the tests play it: the same six commands, answers and refusals as desktop/src-tauri/src/linked.rs (whose own flow is a Rust unit test),
// in node, so the console's side (web/src/lib/linkedServers.js) runs against a real Server in test/desktop-pairing.test.js.
//   createFakeShell({ send, computer, now }) -> { links, linkStart, linkStatus, accessToken, reconfirm, unlink, keys, tokens, calls }
//     send(method, origin, path, body?) -> { status, json }: one request to the Server, as the shell makes it (X-Byx and JSON, no Origin)
//   invokeOf(shell) -> a stand-in for window.__TAURI_INTERNALS__.invoke(cmd, args): rejects with { code, error } as Tauri hands back a command's Err
const { newDevice } = require("./device-client");

const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
function serverOrigin(text) {      // device.rs server_origin
  let s = String(text || "").trim();
  if (s.startsWith("https://")) s = s.slice(8); else if (s.includes("://")) return null;
  if (s.endsWith("/")) s = s.slice(0, -1);
  let port = ""; const c = s.lastIndexOf(":");
  if (c >= 0) { port = s.slice(c + 1); s = s.slice(0, c); if (!/^\d{1,5}$/.test(port) || +port === 0 || +port > 65535) return null; }
  const host = s.toLowerCase(), l = host.split(".");
  if (l.length < 4 || l.at(-2) !== "ts" || l.at(-1) !== "net" || !l.every((x) => LABEL.test(x))) return null;
  return "https://" + host + (port && +port !== 443 ? ":" + +port : "");
}
const refusal = (code, error) => Object.assign(new Error(error), { refusal: { code, error } });
const answer = (r) => { if (r.status === 200 && r.json && r.json.ok === true) return r.json; throw refusal((r.json && r.json.code) || "http_" + r.status, (r.json && r.json.error) || "the Server answered " + r.status); };

function createFakeShell({ send, computer = "LAPTOP", now = Date.now } = {}) {
  const entries = new Map(), keys = new Map(), tokens = new Map(), calls = [];
  const post = async (o, p, b) => { calls.push("POST " + p); return answer(await send("POST", o, p, b)); };
  const get = async (o, p) => { calls.push("GET " + p.split("?")[0]); return answer(await send("GET", o, p)); };
  // pair/start; the same key already paired from this machine is told its id (linked.rs ask_pairing)
  const ask = async (o, key, name) => {
    calls.push("POST /api/devices/pair/start");
    const r = await send("POST", o, "/api/devices/pair/start", { name, os: "linux", publicKey: key.publicKey });
    if (r.status === 409 && r.json && r.json.code === "already_paired" && typeof r.json.deviceId === "string") return { paired: r.json.deviceId };
    return answer(r);
  };
  const originOf = (a) => { const o = serverOrigin(a); if (!o) throw refusal("bad_address", "Use the Server's tailnet address, like <name>.<tailnet>.ts.net"); return o; };
  const revokedHere = (o) => { keys.delete(o); tokens.delete(o); const e = entries.get(o); if (e) Object.assign(e, { state: "revoked", deviceId: null, requestId: null, code: null, since: now() }); };
  const linked = (a) => { const o = originOf(a), e = entries.get(o); if (e && e.state === "linked") return [o, e.deviceId]; if (e && e.state === "revoked") throw refusal("device_removed", "This Server removed this device"); throw refusal("not_linked", "That Server is not linked."); };
  async function proof(o, id, purpose) {
    const k = keys.get(o); if (!k) { revokedHere(o); throw refusal("device_removed", "This computer's key for that Server is gone. Link again."); }
    const c = await post(o, "/api/devices/challenge", { deviceId: id });
    return { deviceId: id, challenge: c.challenge, signature: k.sign(purpose, id, c.challenge) };
  }
  async function take(o, fn) {
    try { const v = await fn(); const t = { token: v.token, expiresAt: Math.min(v.expiresAt, now() + 15 * 60 * 1000), reconfirmBy: v.reconfirmBy || 0 }; tokens.set(o, t); return t; }
    catch (e) { if (e.refusal && e.refusal.code === "device_removed") revokedHere(o); throw e; }
  }
  const shell = {
    keys, tokens, calls, entries,
    async links() { return { servers: [...entries.values()].map((e) => ({ origin: e.origin, name: e.name, state: e.state, since: e.since, code: e.code })), deviceName: computer, os: "linux" }; },
    async linkStart(address, name) {
      const o = originOf(address), old = entries.get(o);
      if (old && old.state === "linked") throw refusal("already_linked", "This computer is already linked to that Server.");
      const key = (old && old.state === "pending" && keys.get(o)) || newDevice();
      keys.set(o, key);
      const nm = String(name || "").trim() || computer;
      let v; try { v = await ask(o, key, nm); }
      catch (e) { if (old && old.state === "pending") entries.delete(o); keys.delete(o); throw e; }
      tokens.delete(o);
      const base = { origin: o, name: o.slice(8).split(/[.:]/)[0], state: "pending", deviceId: null, requestId: null, code: null, device: nm, since: now() };
      if (v.paired) { entries.set(o, { ...base, state: "linked", deviceId: v.paired }); return { origin: o, code: null, name: nm, linked: true }; }
      entries.set(o, { ...base, requestId: v.requestId, code: v.code });
      return { origin: o, code: v.code, name: nm, expiresAt: v.expiresAt };
    },
    async linkStatus(origin) {
      const o = originOf(origin), e = entries.get(o);
      if (!e) throw refusal("not_linked", "That Server is not linked.");
      if (e.state !== "pending") return { state: e.state };
      const gone = (state) => { keys.delete(o); entries.delete(o); tokens.delete(o); return { state }; };
      let v; try { v = await get(o, "/api/devices/pair/status?id=" + e.requestId); }
      catch (err) {
        if (!(err.refusal && err.refusal.code === "not_found")) throw err;
        const k = keys.get(o); if (!k) return gone("expired");
        const a = await ask(o, k, e.device || computer);      // the Server lost the request: the same key asks again (linked.rs link_status)
        if (a.paired) { Object.assign(e, { state: "linked", deviceId: a.paired, requestId: null, code: null, since: now() }); return { state: "linked" }; }
        Object.assign(e, { requestId: a.requestId, code: a.code }); return { state: "pending", code: a.code };
      }
      if (v.state === "approved") { Object.assign(e, { state: "linked", deviceId: v.deviceId, requestId: null, code: null, since: now() }); return { state: "linked" }; }
      if (v.state === "denied" || v.state === "expired") return gone(v.state);
      return { state: "pending", code: e.code };
    },
    async accessToken(origin, fresh = false) {
      const [o, id] = linked(origin);
      const t = tokens.get(o);
      if (!fresh && t && t.expiresAt > now() + 60000) return t;
      tokens.delete(o);
      return take(o, async () => post(o, "/api/devices/token", await proof(o, id, "token")));
    },
    async reconfirm(origin, code) {
      const [o, id] = linked(origin);
      const c = String(code || "").replace(/\s+/g, "");
      if (!/^\d{6,8}$/.test(c)) throw refusal("fresh_code_required", "Enter the 6-digit code from the Server's authenticator app.");
      return take(o, async () => post(o, "/api/devices/reconfirm", { ...(await proof(o, id, "reconfirm")), code: c }));
    },
    async unlink(origin) { const o = originOf(origin); keys.delete(o); tokens.delete(o); entries.delete(o); return { ok: true }; },
  };
  return shell;
}

const COMMANDS = { server_links: (s) => s.links(), server_link_start: (s, a) => s.linkStart(a.address, a.name), server_link_status: (s, a) => s.linkStatus(a.origin),
  server_access_token: (s, a) => s.accessToken(a.origin, a.fresh), server_reconfirm: (s, a) => s.reconfirm(a.origin, a.code), server_unlink: (s, a) => s.unlink(a.origin) };
function invokeOf(shell, log = []) {
  return async (cmd, args = {}) => {
    log.push([cmd, args]);
    if (!Object.hasOwn(COMMANDS, cmd)) throw "command " + cmd + " not allowed";      // what Tauri answers for a command the capability does not allow
    try { return await COMMANDS[cmd](shell, args); } catch (e) { throw e.refusal || { code: "failed", error: String(e.message || e) }; }
  };
}

module.exports = { createFakeShell, invokeOf, serverOrigin };
