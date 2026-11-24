"use strict";
// The one "is this path inside that folder" rule. It decides where a terminal may be started (v2/terminal-bridge.js allowedFolder), which project a chat or a
// workflow belongs to (v2/index.js, workflow/wfprojects.js) and where the Library may copy to (library.js), so it lives in one place.
//   norm(p)                              absolute, no trailing separator, lower-case where the file system ignores case (Windows, macOS: src/platform pathKey)
//   isInside(child, parent, {allowEqual}) true when child is parent (unless allowEqual is false) or anywhere below it
const path = require("path");
const { pathKey } = require("./src/platform/index.ts");

function norm(p) {
  let s = path.resolve(String(p || ""));
  s = s.replace(/[\\/]+$/, "");                 // "C:\" and "/" become "C:" and "": still a valid prefix once the separator is added back below
  return pathKey(s);
}
function isInside(child, parent, { allowEqual = true } = {}) {
  const c = norm(child), p = norm(parent);
  if (c === p) return allowEqual;
  return c.startsWith(p + path.sep);
}

module.exports = { norm, isInside };
