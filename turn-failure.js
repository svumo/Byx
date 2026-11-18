"use strict";
// What a StopFailure hook event means. The one reading of it: terminals.js acts on it (sign-in needed, usage limit) and the v2 bridge shows it.
const failureMessage = (ev) => String(ev.error_details || ev.error || ev.message || "the turn failed");

// "auth" | "billing" | "rate_limit" | "error"
function failureKind(ev) {
  const msg = failureMessage(ev), code = String(ev.error || "");
  if (/authentication|not logged in|unauthorized|invalid.*(token|credential)/i.test(msg) || /auth/i.test(code)) return "auth";
  if (code === "billing_error" || /billing|credit balance|insufficient/i.test(msg)) return "billing";
  if (code === "rate_limit" || /rate.?limit|usage.?limit|limit reached|hit your limit|quota/i.test(msg)) return "rate_limit";
  return "error";
}

// The form the console receives: { kind, message, at }
const failureOf = (ev) => ({ kind: failureKind(ev), message: failureMessage(ev).slice(0, 300), at: ev.t || Date.now() });

module.exports = { failureKind, failureMessage, failureOf };
