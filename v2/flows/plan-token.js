"use strict";
// A Claude plan token (claude setup-token) starts sk-ant-oat: it signs in a plan, not an API account, so Byx takes it neither as a workflow key nor as a provider's key.
const isPlanToken = (v) => /^\s*sk-ant-oat/i.test(String(v || ""));
const PLAN_TOKEN = "That is a Claude plan token, not an API key. Byx does not use plan tokens.";

module.exports = { isPlanToken, PLAN_TOKEN };
