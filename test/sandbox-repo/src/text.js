"use strict";
// Small text helpers used by the demo app.
function capitalize(s) {
  return s[0].toUpperCase() + s.slice(1);
}
function words(s) {
  return String(s).split(/\s+/).filter(Boolean);
}
module.exports = { capitalize, words };
