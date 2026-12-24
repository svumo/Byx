// The device routes and the proof text on the wire (test/fixtures/device-protocol.json) against the real server.js: a Desktop that knows only the fixture pairs, proves its key
// and gets its tokens and socket ticket. The Rust tests of desktop/src-tauri/src/device.rs and linked.rs read the same file, so the Server and the shell cannot drift apart.
const test = require("node:test");
const assert = require("node:assert");
const fs = require("fs"), path = require("path"), crypto = require("crypto");
const P = require("../src/protocol.ts");
const { startServer, request } = require("./helpers/server");
const { newDevice } = require("./helpers/device-client");

const FACTS = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "device-protocol.json"), "utf8"));
const R = FACTS.routes, J = { "content-type": "application/json", "x-byx": "1" };
const proof = (o) => FACTS.proof.replace(/\{(\w+)\}/g, (_, k) => o[k]);

test("the protocol's device routes and proof text are the fixture's", () => {
  assert.deepEqual({ ...P.DEVICE_ROUTES }, R);
  for (const purpose of FACTS.purposes) assert.equal(P.deviceProof(purpose, "dev12345", "chal-1"), proof({ purpose, deviceId: "dev12345", challenge: "chal-1" }));
});

test("the real server answers a Desktop that knows only the fixture: pairing, the challenge, a token, the re-confirm and a socket ticket", { timeout: 60000 }, async (t) => {
  const dev = newDevice(), deviceId = "devFixture01";
  const s = await startServer(t, { prefix: "byx-devproto-", setup(home) {
    fs.mkdirSync(path.join(home, "data"), { recursive: true });
    fs.writeFileSync(path.join(home, "data", "devices.json"), JSON.stringify({ v: 1, devices: [{ id: deviceId, name: "Laptop", os: "linux", publicKey: dev.publicKey, login: "me@example.com", tailnetDevice: "d-100-3-3-3", pairedAt: Date.now(), confirmedAt: Date.now(), lastSeen: null }] }));
  } });
  const ask = (method, p, body, headers = {}) => request(s.port, method, p, { "tailscale-user-login": "me@example.com", "x-forwarded-for": "100.3.3.3", ...J, ...headers }, body && JSON.stringify(body));
  const signed = async (purpose) => {
    const c = await ask("POST", R.challenge, { deviceId }); assert.equal(c.status, 200, c.body);
    const challenge = c.json.challenge;
    return { deviceId, challenge, signature: crypto.sign(null, Buffer.from(proof({ purpose, deviceId, challenge })), dev.privateKey).toString("base64url") };
  };

  const st = await ask("POST", R.pairStart, { name: "Second", os: "linux", publicKey: newDevice().publicKey }); assert.equal(st.status, 200, st.body);
  assert.equal((await ask("GET", R.pairStatus + "?id=" + st.json.requestId)).json.state, "pending");

  const tk = await ask("POST", R.token, await signed("token")); assert.equal(tk.status, 200, tk.body);
  const swapped = await ask("POST", R.token, await signed("reconfirm")); assert.equal(swapped.json.code, "bad_proof", "the purpose is part of what is signed");
  // the proof is checked before the code, so "a fresh code, please" says the re-confirm's proof was good
  const re = await ask("POST", R.reconfirm, { ...(await signed("reconfirm")), code: "" }); assert.equal(re.status, 403, re.body); assert.equal(re.json.code, "fresh_code_required");
  assert.equal((await ask("POST", R.reconfirm, { ...(await signed("token")), code: "" })).json.code, "bad_proof");

  const ticket = await ask("POST", R.wsTicket, {}, { authorization: "Bearer " + tk.json.token }); assert.equal(ticket.status, 200, ticket.body); assert.ok(ticket.json.ticket);
});
