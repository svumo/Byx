"use strict";
// A minisign key pair in the Tauri CLI's format (base64 of the minisign text files), made per test run: no private key is ever in the repo.
const crypto = require("crypto");

function keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const pk = Buffer.from(/** @type {string} */ (publicKey.export({ format: "jwk" }).x), "base64url"), id = crypto.randomBytes(8);
  const pub = Buffer.from("untrusted comment: minisign public key: X\n" + Buffer.concat([Buffer.from("Ed"), id, pk]).toString("base64") + "\n").toString("base64");
  const sign = (data, version, { prehash = true } = {}) => {
    const msg = prehash ? crypto.createHash("blake2b512").update(data).digest() : data;
    const sig = crypto.sign(null, msg, privateKey), tc = "timestamp:1700000000\tfile:x" + (version ? "\tversion:" + version : "");
    const global = crypto.sign(null, Buffer.concat([sig, Buffer.from(tc)]), privateKey);
    const text = "untrusted comment: signature from tauri secret key\n" + Buffer.concat([Buffer.from(prehash ? "ED" : "Ed"), id, sig]).toString("base64") + "\ntrusted comment: " + tc + "\n" + global.toString("base64") + "\n";
    return Buffer.from(text).toString("base64");
  };
  return { pub, sign };
}

module.exports = { keypair };
