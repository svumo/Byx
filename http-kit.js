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

const sendJson = (res, code, o) => { res.statusCode = code; res.setHeader("Content-Type", "application/json; charset=utf-8"); res.setHeader("Cache-Control", "no-store"); res.setHeader("X-Content-Type-Options", "nosniff"); return res.end(JSON.stringify(o)); };

// Answers a failed read (or a coded check such as an image check): 413 for too_large (with Connection: close), 400 for the other known codes.
// Anything else is a 500 that says only "internal error" (the message can hold a local path); the real error is logged here.
function replyError(res, e) {
  const known = !!(e && STATUS[e.code]), status = statusOf(e);
  if (!known) console.error("[http] internal error: " + ((e && e.stack) || e));
  if (res.headersSent) { try { res.end(); } catch {} return; }
  if (e && e.code === "too_large") res.setHeader("Connection", "close");
  return sendJson(res, status, { ok: false, error: known ? String(e.message || e.code).slice(0, 300) : "internal error", ...(known ? { code: e.code } : {}) });
}

module.exports = { readBody, sendJson, replyError, statusOf, fail };
