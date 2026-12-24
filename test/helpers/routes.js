"use strict";
// One module's routes in a route table of their own (server/http-kit.js createRoutes), answered as v2/index.js does: a path nothing has is a 404.
//   const handle = routesOf(module.routes, { send, read, write, scope, login });      await handle(req, res, url)
//     write: may this POST through (true, false, or a function of the request and the content type)   scope: the device's scope, a text or a function   login: the sign-in name
//     send, read: http-kit's sendJson and readBody unless the test brings its own
//   handle.table: the table itself (list())      handle.has(path): whether one of the module's routes has this path
const { createRoutes, answerError, sendJson, readBody } = require("../../server/http-kit");
const fn = (v) => (typeof v === "function" ? v : () => v);

function routesOf(routes, { write = true, scope = "", login = "you@example.com", send = sendJson, read = readBody } = {}) {
  const table = createRoutes({ send, read, writeAllowed: fn(write), deviceScope: fn(scope), loginOf: fn(login), onError: answerError });
  routes(table);
  const has = (p) => table.list().some(({ pattern }) => (pattern instanceof RegExp ? pattern.test(p) : p === pattern));
  return Object.assign(async (req, res, url) => { if (!(await table.handle(req, res, url))) send(res, 404, { ok: false, error: "not found" }); }, { table, has });
}

module.exports = { routesOf };
