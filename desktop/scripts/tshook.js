// Byx Desktop's engine loader hook (node --require tshook.js server.js): serves the .ts files of src/ and v2/ from tscache/, the copies
// scripts/assemble.js stripped of their types at build time, so Node's built-in TypeScript stripping (about 35 MB of idle RAM) never loads.
// A .ts with no stripped copy falls through to Node unchanged. Remove once the engine's own pre-strip build step (B1) lands.
"use strict";
const fs = require("fs"), path = require("path"), { registerHooks } = require("module"), { fileURLToPath } = require("url");
const root = __dirname, cache = path.join(__dirname, "tscache");
registerHooks({
  load(url, ctx, next) {
    if (url.startsWith("file:") && url.endsWith(".ts")) {
      const c = path.join(cache, path.relative(root, fileURLToPath(url)).replace(/\.ts$/, ".js"));
      if (fs.existsSync(c)) {
        const r = next(url, ctx);
        const format = String(r.format || "").replace("-typescript", "") || "module";
        return { format, source: fs.readFileSync(c, "utf8"), shortCircuit: true };
      }
    }
    return next(url, ctx);
  },
});
