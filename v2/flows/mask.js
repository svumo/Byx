"use strict";
// A workflow's key is masked as itself and in the two forms it most easily takes in output: base64 and URL-encoded. Best effort (.github/SECURITY.md).
const MASK = require("../../server/credential-mask");

function maskSecret(name, value) {
  const b = Buffer.from(String(value));
  const forms = [String(value), b.toString("base64").replace(/=+$/, ""), b.toString("base64url"), encodeURIComponent(value)];
  // Base64 of text around the key (a base64 of the key file): the key can start at any of three places in a group of four characters. Each time, the characters
  // made of the key's bytes alone are the same whatever stands around it.
  for (let at = 0; at < 3; at++) {
    const middle = Buffer.concat([Buffer.alloc(at), b]).toString("base64").slice(Math.ceil((at * 8) / 6), Math.floor(((at + b.length) * 8) / 6));
    forms.push(middle, middle.replace(/\+/g, "-").replace(/\//g, "_"));
  }
  for (const form of forms) MASK.add(name, form);
}

module.exports = { maskSecret };
