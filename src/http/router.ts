// The HTTP route table: one ordered list of entries, tried top to bottom, and the first entry whose path matches answers.
// server.js keeps all of its own routes in one such table (after the gate, see the request handler there); the v2 modules keep using
// http-kit.js createRoutes for the one table under /api/v2/. Loaded from CommonJS as require("./src/http/router.ts") (see src/platform/index.ts).
//
//   const route = createRouter([ ...entries ], { send, needPost, deviceScope });      send: the caller's sendJson; needPost(req, res): its POST + writeAllowed check; deviceScope(req): "", "full" or "read"
//   route(req, res, url)     true once an entry took the request, false when none matched (the caller answers)
//
// An entry names its path in exactly one way:
//   path: "/x"            exactly this path
//   prefix: "/api/v2/"    every path that starts with this text (plain startsWith: a prefix with no trailing slash also takes a longer word)
//   match: /^\/v2\/?$/     a RegExp tested against the path
// and then, optionally:
//   methods: ["GET"]      the methods it takes (none listed: every method). Another method is answered as wrongMethod says:
//       "json" (default)    405 { ok: false, error: "GET only" } through send (the answer of http-kit onlyMethod)
//       "empty"             405 with no body
//       "next"              this entry does not take it: the table goes on with the next entry
//   write: true           a POST that changes something: needPost(req, res) runs first and answers itself when it says no
//                         (405 "POST only", then 403 forbidden: http-kit needPost). Cannot be combined with methods.
//   readOnly: "same" | "by-route" | (req, res, url) => ...      every entry that can take a GET says what a Read only paired device gets there: the same answer as everyone else,
//                         ("by-route") what each route behind the prefix declares in its own table (http-kit.js createRoutes), or an answer of its own, sent for a GET instead of the
//                         handler's (deviceScope(req) in the options says who asks). An entry without it stops the start.
//   handler(req, res, url)   called once the checks above pass; what it returns (a promise too) is not awaited, as before the table
//
// Every route string in this table must be a literal in the source: the release gate (test/security-release-gate.test.js) reads them
// there, so a new entry fails that test until its path is added to the list of routes the gate walks.
import type { IncomingMessage, ServerResponse } from "node:http";

export type Handler = (req: IncomingMessage, res: ServerResponse, url: URL) => unknown;
export type WrongMethod = "json" | "empty" | "next";
export interface RouteEntry {
  path?: string;
  prefix?: string;
  match?: RegExp;
  methods?: string[];
  wrongMethod?: WrongMethod;
  write?: boolean;
  readOnly?: "same" | "by-route" | Handler;
  handler: Handler;
}
export interface RouterOptions {
  send: (res: ServerResponse, status: number, body: unknown) => unknown;
  needPost?: (req: IncomingMessage, res: ServerResponse) => boolean;
  deviceScope?: (req: IncomingMessage) => string;
}
export type Router = ((req: IncomingMessage, res: ServerResponse, url: URL) => boolean) & { entries: readonly Readonly<RouteEntry>[] };

const WRONG = new Set(["json", "empty", "next"]);

// Checks the table once, when it is built, so a malformed entry stops the server at startup instead of misrouting a request later.
function check(e: RouteEntry, i: number, o: RouterOptions): void {
  const at = "route " + i + " (" + String(e.path ?? e.prefix ?? e.match) + "): ";
  const ways = [e.path !== undefined, e.prefix !== undefined, e.match !== undefined].filter(Boolean).length;
  if (ways !== 1) throw new Error(at + "give exactly one of path, prefix or match");
  if (e.path !== undefined && (typeof e.path !== "string" || !e.path.startsWith("/"))) throw new Error(at + "path must start with /");
  if (e.prefix !== undefined && (typeof e.prefix !== "string" || !e.prefix.startsWith("/"))) throw new Error(at + "prefix must start with /");
  if (e.match !== undefined && !(e.match instanceof RegExp)) throw new Error(at + "match must be a RegExp");
  if (typeof e.handler !== "function") throw new Error(at + "handler must be a function");
  if (e.methods !== undefined && (!Array.isArray(e.methods) || !e.methods.length || e.methods.some((m) => typeof m !== "string" || m !== m.toUpperCase()))) throw new Error(at + "methods must be a list of upper-case method names");
  if (e.wrongMethod !== undefined && (!WRONG.has(e.wrongMethod) || !e.methods)) throw new Error(at + "wrongMethod needs methods and is json, empty or next");
  if (e.write && (e.methods || e.wrongMethod)) throw new Error(at + "write routes are POST only through needPost; leave methods out");
  if (e.write && !o.needPost) throw new Error(at + "a write route needs the router's needPost");
  if (e.write || (e.methods && !e.methods.includes("GET")) ? e.readOnly !== undefined : e.readOnly !== "same" && e.readOnly !== "by-route" && typeof e.readOnly !== "function") throw new Error(at + "an entry that takes a GET says what a Read only device gets (readOnly: same, by-route or a function), and no other entry does");
  if (typeof e.readOnly === "function" && !o.deviceScope) throw new Error(at + "a readOnly answer of its own needs the router's deviceScope");
}

const hits = (e: RouteEntry, p: string): boolean =>
  e.path !== undefined ? p === e.path : e.prefix !== undefined ? p.startsWith(e.prefix) : (e.match as RegExp).test(p);

export function createRouter(entries: RouteEntry[], o: RouterOptions): Router {
  entries.forEach((e, i) => check(e, i, o));
  const table = Object.freeze(entries.map((e) => Object.freeze({ ...e, methods: e.methods ? [...e.methods] : undefined })));
  const route = (req: IncomingMessage, res: ServerResponse, url: URL): boolean => {
    const p = url.pathname;
    for (const e of table) {
      if (!hits(e, p)) continue;
      if (e.write) { if (!(o.needPost as NonNullable<RouterOptions["needPost"]>)(req, res)) return true; }
      else if (e.methods && !e.methods.includes(String(req.method))) {
        const how = e.wrongMethod || "json";
        if (how === "next") continue;
        if (how === "empty") { res.statusCode = 405; res.end(); return true; }
        o.send(res, 405, { ok: false, error: e.methods.join(" or ") + " only" });
        return true;
      }
      const own = typeof e.readOnly === "function" && req.method === "GET" && (o.deviceScope as NonNullable<RouterOptions["deviceScope"]>)(req) === "read" ? e.readOnly : e.handler;
      own(req, res, url);
      return true;
    }
    return false;
  };
  return Object.assign(route, { entries: table });
}
