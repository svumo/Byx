"use strict";
// Request intake: one way to read a request body and one way to answer an error.
//   readBody(req, { limit, as })  -> Promise. Limits count bytes. Rejects with an error whose `code` is:
//        "too_large"  the body is over `limit` bytes (replyError answers 413 with Connection: close; up to 1 MB of the rest of the upload is read and thrown away so the answer can arrive, then the socket is destroyed)
//        "bad_json"   the body is not JSON (as "json" only; message "bad json")
//        "aborted"    the client went away before the body was complete
//   as: "json"          an object ({} for an empty body, and for JSON that is not an object)
//       "json-or-text"  the parsed JSON as it is (an array or a scalar too; {} for an empty body), and a body that is not JSON comes back as { text: <first 20000 characters> } (the /hook webhook)
//       "form"          a URLSearchParams
//       "raw"           a Buffer
//   sendJson(res, status, obj), replyError(res, err).
const MASK = require("./credential-mask");
const STATUS = { too_large: 413, bad_json: 400, bad_request: 400, bad_image: 400, aborted: 400 };
const DRAIN = 1 << 20;                                                   // how far past the limit an oversize upload is read and discarded before the socket is destroyed
const fail = (code, message) => Object.assign(new Error(message), { code });
const statusOf = (e) => (e && STATUS[e.code]) || 500;

function readBody(req, { limit = 65536, as = "json" } = {}) {
  return new Promise((resolve, reject) => {
    const chunks = []; let n = 0, done = false;
    const settle = (fn, v) => { if (done) return; done = true; fn(v); };
    let draining = false;
    const tooLarge = () => { settle(reject, fail("too_large", "too large")); chunks.length = 0; draining = true; if (typeof req.resume === "function") req.resume(); };   // keep reading and discard (up to limit + 1 MB), so the 413 can still reach the client
    req.on("data", (d) => {
      if (typeof d === "string") d = Buffer.from(d);                 // a request with an encoding set (or a test double) delivers strings
      if (done) {
        if (draining) { n += d.length; if (n > limit + DRAIN && typeof req.destroy === "function") req.destroy(); }   // enough: stop reading, drop the connection
        return;
      }
      n += d.length;
      if (n > limit) return tooLarge();
      chunks.push(d);
    });
    req.on("end", () => {
      if (done) return;
      const buf = Buffer.concat(chunks);
      if (as === "raw") return settle(resolve, buf);
      const text = buf.toString("utf8");
      if (as === "form") return settle(resolve, new URLSearchParams(text));
      let j;
      try { j = JSON.parse(text || "{}"); }
      catch { return as === "json-or-text" ? settle(resolve, { text: text.slice(0, 20000) }) : settle(reject, fail("bad_json", "bad json")); }
      if (as === "json-or-text") return settle(resolve, j);                  // whatever the JSON is (array, number, string, null), as the old /hook passed it through
      return settle(resolve, j && typeof j === "object" && !Array.isArray(j) ? j : {});
    });
    req.on("error", (e) => settle(reject, e));
    req.on("close", () => settle(reject, fail("aborted", "request aborted")));       // after "end" this is a no-op
    const declared = parseInt(req.headers && req.headers["content-length"], 10);
    if (declared > limit) tooLarge();                                               // refused without reading; the listeners above drain what the client still sends
  });
}

// (every JSON answer goes through Library > Credentials' masking: a value Byx loaded for a chat reads "[credential <name>]", credential-mask.js)
const sendJson = (res, code, o) => { res.statusCode = code; res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff"); return res.end(MASK.mask(JSON.stringify(o))); };

// The method and write-permission checks every route used to spell out for itself. `send` is the caller's sendJson (a test passes one that records the answer).
//   onlyMethod(req, res, "GET", send)         true when the method is right; otherwise answers 405 { ok:false, error:"GET only" } and returns false
//   needPost(req, res, writeAllowed, send)    POST only, and the caller must also pass writeAllowed(req) (the CSRF / second-factor guard), else 403 { ok:false, error:"forbidden" }
const onlyMethod = (req, res, method, send = sendJson) => { if (req.method === method) return true; send(res, 405, { ok: false, error: method + " only" }); return false; };
const needPost = (req, res, writeAllowed, send = sendJson) => { if (!onlyMethod(req, res, "POST", send)) return false; if (!writeAllowed(req)) { send(res, 403, { ok: false, error: "forbidden" }); return false; } return true; };

// The route table: the one way to register a route under /api/v2/ (v2/index.js makes the table; each module adds its own routes to it, in the order createV2 lists them).
//   const table = createRoutes({ writeAllowed, deviceScope, onError });      send, loginOf and read are the kit's own unless a test brings others
//   table.get(pattern, { readOnly }, handler)       pattern: an exact path, or a RegExp tested against the path; handler(c)
//   table.post(pattern, handler) or table.post(pattern, { type, readOnly }, handler)      every POST passes writeAllowed first (405, then 403: needPost); type: the content type it takes instead of JSON
//   table.with({ onError })                         the same table, with another error -> status mapping for the routes added through it; onError(c, e, otherwise), otherwise() is the mapping it replaces
//   table.list()                                    [{ method, pattern, readOnly }], in order
//   await table.handle(req, res, url)               false when no route has this path (the caller answers 404), else true once answered
// Every GET says what a Read only paired device gets; a GET that does not is refused here, so Byx does not start:
//   readOnly: "same"        the same answer as everyone else
//   readOnly: "refused"     nothing: gate.js refuses every device's token on this path before the table is asked (DEVICE_NEVER)
//   readOnly: (c) => ...    an answer of its own, sent instead of the handler's
// A POST from a Read only device is refused by gate.js too (read_only). A POST may still name a readOnly answer of its own; it runs after writeAllowed.
// The request context c: { req, res, url, match (the RegExp's exec result, or [path]), send(status, obj), body(limit, as) (readBody above), login (lower case, "" without one),
//   scope ("" for a caller that is not a paired device, "full" or "read") }
// A path that exists with another method -> 405 "GET only" / "POST only" / "GET or POST only", or the route's own wrongMethod(c) (the Files tab names its refusal's code). A handler that
// throws goes to the route's onError (or is thrown on when there is none). An onError that fails itself, or answers with a status that is not 400-599 (an error can carry any number, and a 1xx answer would leave the client waiting), is a 500
// "internal error", so the request is always answered; the real error is logged.
const READ_ONLY = new Set(["same", "refused"]);
const loginOfHeader = (req) => String(req.headers["tailscale-user-login"] || "").toLowerCase();
function createRoutes({ send = sendJson, read = readBody, writeAllowed = null, loginOf = loginOfHeader, deviceScope = () => "", onError = null } = {}) {
  const routes = [];
  const exec = (pattern, p) => (pattern instanceof RegExp ? pattern.exec(p) : p === pattern ? [p] : null);
  const contextOf = (req, res, url, match) => ({ req, res, url, match, send: (status, o) => send(res, status, o), body: (limit = 65536, as = "json") => read(req, { limit, as }), get login() { return loginOf(req); }, get scope() { return deviceScope(req); } });
  const add = (method, pattern, opts, handler, onErr) => {
    const at = method + " " + pattern + ": ", { readOnly, type, wrongMethod } = opts;
    if (typeof handler !== "function") throw new Error(at + "a route needs a handler");
    if (method === "GET" ? !READ_ONLY.has(readOnly) && typeof readOnly !== "function" : readOnly !== undefined && typeof readOnly !== "function") throw new Error(at + (method === "GET" ? "say what a Read only device gets: readOnly \"same\", \"refused\" or a function" : "a POST's readOnly is a function or left out"));
    if (method === "POST" && !writeAllowed) throw new Error(at + "a POST needs the table's writeAllowed");
    if (routes.some((r) => r.method === method && String(r.pattern) === String(pattern))) throw new Error(at + "registered twice");
    routes.push({ method, pattern, handler, readOnly, type, wrongMethod, onError: onErr });
  };
  const view = (onErr) => {
    const table = {
      get: (pattern, opts, handler) => { add("GET", pattern, opts || {}, handler, onErr); return table; },
      post: (pattern, opts, handler) => { if (typeof opts === "function") add("POST", pattern, {}, opts, onErr); else add("POST", pattern, opts || {}, handler, onErr); return table; },
      with: (o) => view((c, e) => o.onError(c, e, () => { if (!onErr) throw e; return onErr(c, e); })),
      list: () => routes.map(({ method, pattern, readOnly }) => ({ method, pattern, readOnly })),
      async handle(req, res, url) {
        const hits = [];
        for (const r of routes) { const match = exec(r.pattern, url.pathname); if (match) hits.push({ r, match }); }
        if (!hits.length) return false;
        const hit = hits.find((h) => h.r.method === req.method), own = hits.find((h) => h.r.wrongMethod);
        if (!hit && own) { own.r.wrongMethod(contextOf(req, res, url, own.match)); return true; }
        if (!hit) { send(res, 405, { ok: false, error: [...new Set(hits.map((h) => h.r.method))].join(" or ") + " only" }); return true; }
        const { r } = hit, c = contextOf(req, res, url, hit.match);
        try {
          if (r.method === "POST" && !needPost(req, res, (q) => (r.type ? writeAllowed(q, r.type) : writeAllowed(q)), send)) return true;
          await (typeof r.readOnly === "function" && c.scope === "read" ? r.readOnly : r.handler)(c);
        } catch (e) {
          if (!r.onError) throw e;
          const send0 = c.send; c.send = (status, o) => { if (Number.isInteger(status) && status >= 400 && status <= 599) return send0(status, o); throw new Error("an error was mapped to status " + status + ": " + ((e && e.stack) || e)); };
          try { await r.onError(c, e); }
          catch (e2) {
            if (e2 === e) throw e;      // handed on, with nothing to hand on to
            console.error("[http] internal error: " + ((e2 && e2.stack) || e2));
            if (res.headersSent) { try { res.end(); } catch { /* the connection is gone */ } } else send(res, 500, { ok: false, error: "internal error" });
          }
        }
        return true;
      },
    };
    return table;
  };
  return view(onError);
}

// The error -> status mappings more than one module shares; a module whose answers differ (security, flows, claude-memory, setup-adopt, setup-memory, the terminal bridge) has its own.
//   answerError       the table's usual one: 413 and 400 for the codes above, 400 for a message that starts "bad " or says "must be", else 500 with the message
//   answerShort(...)  every refused body is a 400 (an oversize one too), and so is an error with one of these codes; else 500
const answerError = (c, e) => { const msg = String((e && e.message) || e).slice(0, 200), st = statusOf(e); return c.send(st !== 500 ? st : /^bad |must be/.test(msg) ? 400 : 500, { ok: false, error: msg }); };
//   answerFixed(text) the refused bodies as answerError does, and for anything else a 500 with this text: for a module that reads the owner's files, whose errors have paths in them
//   ownWords(e, codes, text)      what a change that failed is told: the error's own message when its code is one of the module's refusals, else this text
// Both log the real error when they do not say it.
const logged = (e, text) => { console.error("[http] " + text + ": " + ((e && e.stack) || e)); return text; };
const answerFixed = (text) => (c, e) => { const st = statusOf(e); return st !== 500 ? answerError(c, e) : c.send(500, { ok: false, error: logged(e, text) }); };
const ownWords = (e, codes, text) => (e && codes.includes(e.code) ? e.message : logged(e, text));
const answerShort = (...codes) => (c, e) => c.send((e && codes.includes(e.code)) || /bad json|too large/.test(String(e && e.message)) ? 400 : 500, { ok: false, error: String((e && e.message) || e).slice(0, 160) });

// Answers a failed read (or a coded check such as an image check): 413 for too_large (with Connection: close), 400 for the other known codes.
// Anything else is a 500 that says only "internal error" (the message can hold a local path); the real error is logged here.
function replyError(res, e) {
  const known = !!(e && STATUS[e.code]), status = statusOf(e);
  if (!known) console.error("[http] internal error: " + ((e && e.stack) || e));
  if (res.headersSent) { try { res.end(); } catch {} return; }
  if (e && e.code === "too_large") res.setHeader("Connection", "close");
  return sendJson(res, status, { ok: false, error: known ? String(e.message || e.code).slice(0, 300) : "internal error", ...(known ? { code: e.code } : {}) });
}

module.exports = { readBody, sendJson, replyError, statusOf, fail, onlyMethod, needPost, createRoutes, answerError, answerShort, answerFixed, ownWords };
