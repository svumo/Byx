"use strict";
// Small number helpers used by the demo app.
function sum(xs) {
  return xs.reduce((a, b) => a + b, 0);
}
function mean(xs) {
  return xs.length ? sum(xs) / xs.length : 0;
}
module.exports = { sum, mean };
