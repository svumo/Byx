"use strict";
// A workflow's key is masked as itself and in the two forms it most easily takes in output: base64 and URL-encoded. Best effort (.github/SECURITY.md).
const MASK = require("../../server/credential-mask");

function maskSecret(name, value) {
  const b = Buffer.from(String(value));
  for (const form of [String(value), b.toString("base64").replace(/=+$/, ""), b.toString("base64url"), encodeURIComponent(value)]) MASK.add(name, form);
}

module.exports = { maskSecret };
