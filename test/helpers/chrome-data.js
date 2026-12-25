"use strict";
// A made-up Chrome user data folder: { folder: { name, email, extension } }.
const fs = require("fs"), path = require("path");
const EXT = "fcoeoabgfenejglbffodgkkbkcdhcgfn";
function chromeData(base, profiles) {
  const info_cache = {};
  fs.mkdirSync(base, { recursive: true });
  for (const [folder, p] of Object.entries(profiles)) {
    info_cache[folder] = { name: p.name, user_name: p.email || "", gaia_id: "not-kept" };
    fs.mkdirSync(path.join(base, folder, ...(p.extension ? ["Extensions", EXT] : [])), { recursive: true });
  }
  fs.writeFileSync(path.join(base, "Local State"), JSON.stringify({ profile: { info_cache } }));
  return base;
}
module.exports = { chromeData, EXT };
