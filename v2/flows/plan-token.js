"use strict";
// Values that sign in a plan or a claude.ai session, not an API account: a plan token (claude setup-token, sk-ant-oat), a refresh token (sk-ant-ort) and a
// session key (sk-ant-sid). Refused wherever they sit in a value. It stays a deny list: API keys start sk-ant-api or sk-ant-usr-, and new prefixes must keep working.
const isPlanToken = (v) => /sk-ant-(oat|ort|sid)/i.test(String(v || ""));
const PLAN_TOKEN = "That is a Claude plan token or sign-in, not an API key. Byx does not use plan tokens.";

module.exports = { isPlanToken, PLAN_TOKEN };
