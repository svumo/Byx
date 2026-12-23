"use strict";
// The apiKeyHelper of one step: claude runs it to get the key. It asks Byx over the step's local pipe or socket (the address and one-time secret are in the
// owner-only file named on the command line) and prints the answer. Byx answers once; after that, or if anything goes wrong, it exits with 1.
const fs = require("fs"), net = require("net");

const { address, secret } = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
let key = "";
const s = net.connect(address, () => s.write(JSON.stringify({ secret, key: true }) + "\n"));
s.setEncoding("utf8");
s.on("data", (d) => { key += d; });
s.on("error", () => { /* "close" follows */ });
s.on("close", () => { if (key) process.stdout.write(key); else process.exitCode = 1; });
