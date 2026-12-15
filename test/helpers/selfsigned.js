// A throwaway self-signed certificate for a test's HTTPS stand-in (a headless Chrome started with --ignore-certificate-errors trusts it), made with node:crypto only:
// the X.509 structure is written out as DER by hand, so no key or certificate file is committed and no dependency is added.
//   const { key, cert } = selfSigned("byx-test");   // PEM strings for https.createServer({ key, cert })
"use strict";
const crypto = require("crypto");

const len = (n) => (n < 128 ? Buffer.from([n]) : n < 256 ? Buffer.from([0x81, n]) : Buffer.from([0x82, n >> 8, n & 255]));
const tlv = (tag, ...parts) => { const body = Buffer.concat(parts); return Buffer.concat([Buffer.from([tag]), len(body.length), body]); };
const seq = (...p) => tlv(0x30, ...p);
const ECDSA_SHA256 = seq(tlv(0x06, Buffer.from("2a8648ce3d040302", "hex")));      // 1.2.840.10045.4.3.2
const name = (cn) => seq(tlv(0x31, seq(tlv(0x06, Buffer.from("550403", "hex")), tlv(0x0c, Buffer.from(cn)))));      // CN=<cn>

function selfSigned(cn = "byx-test") {
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),      // version 3
    tlv(0x02, Buffer.from([1])),                  // serial 1
    ECDSA_SHA256, name(cn),
    seq(tlv(0x17, Buffer.from("250101000000Z")), tlv(0x17, Buffer.from("491231235959Z"))),
    name(cn), publicKey.export({ type: "spki", format: "der" }));
  const sig = crypto.sign("sha256", tbs, privateKey);      // an EC key signs to DER by default
  const der = seq(tbs, ECDSA_SHA256, tlv(0x03, Buffer.concat([Buffer.from([0]), sig])));
  const pem = der.toString("base64").replace(/(.{64})/g, "$1\n").replace(/\n$/, "");
  return { key: privateKey.export({ type: "pkcs8", format: "pem" }), cert: "-----BEGIN CERTIFICATE-----\n" + pem + "\n-----END CERTIFICATE-----\n" };
}
module.exports = { selfSigned };
