// The Desktop half of device pairing, for the tests (the real one is Byx Desktop's Rust shell, a later ticket): an Ed25519 key pair and the proof it signs.
//   newDevice() -> { publicKey (32 raw bytes, base64url), sign(purpose, deviceId, challenge) -> base64url signature }
const crypto = require("crypto");
const { deviceProof } = require("../../src/protocol.ts");

function newDevice() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const raw = publicKey.export({ format: "jwk" }).x;      // the 32 raw bytes, base64url
  return { publicKey: raw, privateKey, sign: (purpose, deviceId, challenge) => crypto.sign(null, Buffer.from(deviceProof(purpose, deviceId, challenge)), privateKey).toString("base64url") };
}
module.exports = { newDevice };
