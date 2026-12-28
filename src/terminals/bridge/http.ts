// The bridge's HTTP side (mounted by v2/index.js under /api/v2/term*, after the gates; the POST needs writeAllowed): the list of chats, one chat's transcript, one call in
// full (Show all), and a chat image the person attached (only a name saveImages could have made, from the one term-images folder).
import fs from "node:fs";
import path from "node:path";
import { IMAGE_TYPES } from "./images.ts";
import { imagesDirOf } from "../imagesDir.ts";
import READ_ONLY from "../../../server/read-only.js";
import { MAX_FILE_BYTES, CHAT_RE, sizeWords } from "./files.ts";

type Any = any;      // the route table and its request context are http-kit's, which is JavaScript
const HTTP: Record<string, number> = { too_large: 413, no_such_terminal: 404, bad_request: 400, unknown_account: 400, not_git: 400, busy: 409, not_running: 409, no_prompt: 409, not_offered: 409, no_such_agent: 404 };

type Files = { save(chat: string, name: unknown, buf: Buffer): { id: string; name: string; size: number; path: string }; remove(id: unknown, chat?: string): boolean };
export function createHttp(d: { dataDir: string; files: Files; hasChat?: (id: string) => boolean; summaries: () => unknown[]; callText?: (id: string, call: string, agent?: string) => Promise<unknown>; agents?: { list(id: string): unknown[]; snapshot(id: string, agent: string, limit?: number): unknown }; capacity?: () => unknown; accountRows: () => unknown[]; modeList: () => unknown; snapshot: (id: string, limit: number) => Any; BridgeError: new (...a: Any[]) => Error }) {
  const { dataDir } = d;
  const routes = (table: Any) => {
    const api = table.with({ onError: (c: Any, e: unknown, otherwise: () => unknown) => (e instanceof d.BridgeError ? c.send(HTTP[(e as Any).code] || 500, { ok: false, error: e.message, code: (e as Any).code }) : otherwise()) });
    const chats = (c: Any, row: (r: Any) => unknown = (r) => r) => c.send(200, { ok: true, terminals: d.summaries().map((r) => row(r)), accounts: d.accountRows(), modes: d.modeList(), ...(d.capacity && d.capacity() ? { capacity: d.capacity() } : {}) });
    api.get("/api/v2/term", { readOnly: (c: Any) => chats(c, READ_ONLY.row) }, (c: Any) => chats(c));      // a Read only device: the same, without which credential was not loaded (server/read-only.js)
    // A chat image the person attached: only a name saveImages could have made (the id, a time, six hex digits, an image extension), read from the one term-images folder.
    api.get(/^\/api\/v2\/term-images\/([A-Za-z0-9]+-\d+-[0-9a-f]{6}\.(png|jpg|webp|gif))$/, { readOnly: "same" }, (c: Any) => {
      const { res, match: m } = c, f = path.join(imagesDirOf(dataDir), m[1]), type = Object.keys(IMAGE_TYPES).find((k) => IMAGE_TYPES[k] === m[2]);
      let buf; try { buf = fs.readFileSync(f); } catch { return c.send(404, { ok: false, error: "no such image" }); }
      res.statusCode = 200; res.setHeader("Content-Type", type); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Content-Security-Policy", "sandbox"); res.setHeader("Cache-Control", "private, max-age=3600");
      return res.end(buf);
    });
    // ?agent=<id>: the same route, reading that sub-agent's file (bridge/agents.ts)
    const transcript = (c: Any, view: (r: Any) => Any = (r) => r) => {
      const limit = parseInt(c.url.searchParams.get("limit"), 10) || 300, agent = c.url.searchParams.get("agent");
      return c.send(200, { ok: true, ...view(agent !== null ? d.agents!.snapshot(c.match[1], agent, limit) : d.snapshot(c.match[1], limit)) });
    };
    // The chat's sub-agents, background jobs and monitors, running and finished.
    api.get(/^\/api\/v2\/term\/(t\d{1,8})\/agents$/, { readOnly: "same" }, (c: Any) => c.send(200, { ok: true, agents: d.agents!.list(c.match[1]) }));
    api.get(/^\/api\/v2\/term\/(t\d{1,8})\/transcript$/, { readOnly: (c: Any) => transcript(c, READ_ONLY.message) }, (c: Any) => transcript(c));
    // Show all: the whole input and output of one call (bridge/call-text.ts). The chat's own record picks the session file: a request names a chat and a call, never a
    // path. A Read only device already gets the transcript this is part of. No-store (server/http-kit.js, as every JSON answer).
    api.get(/^\/api\/v2\/term\/(t\d{1,8})\/call$/, { readOnly: "same" }, async (c: Any) => {
      const call = String(c.url.searchParams.get("call") || "");
      if (!/^[^\x00-\x1f]{1,200}$/.test(call)) return c.send(400, { ok: false, error: "a call id is required", code: "bad_request" });
      const r = await d.callText!(c.match[1], call, c.url.searchParams.get("agent") ?? undefined);
      return r ? c.send(200, { ok: true, ...(r as object) }) : c.send(404, { ok: false, error: "no such call", code: "no_such_call" });
    });
    // The chip's ✕ on a file that was uploaded but not sent: the upload is deleted (only an id of the shape bridge/files.ts makes, inside its own folder).
    api.post("/api/v2/term-files/remove", async (c: Any) => {
      const b = await c.body(4096), ok = d.files.remove(b && b.id);
      return c.send(ok ? 200 : 404, ok ? { ok: true } : { ok: false, error: "no such file" });
    });
    // One file for a message (bridge/files.ts): POST /api/v2/term-files?chat=<t<N> | new>&name=<the file's name>, the bytes as the body (application/octet-stream).
    // Not a JSON body, so its own write check (the route's type: POST, X-Byx, the CSRF token and that content type). The size is refused from Content-Length before
    // anything is read when it can be, and again while reading. Answers { ok, file: { id, name, size } }; the page sends the id back with the message.
    api.post("/api/v2/term-files", { type: /^application\/octet-stream$/i }, async (c: Any) => {
      const { req, res, url } = c;
      const chat = String(url.searchParams.get("chat") || ""), name = String(url.searchParams.get("name") || "");
      if (!CHAT_RE.test(chat)) return c.send(400, { ok: false, error: "chat must be a terminal id or new" });
      if (chat !== "new" && d.hasChat && !d.hasChat(chat)) return c.send(404, { ok: false, error: "no such terminal", code: "no_such_terminal" });
      if (name.length > 1000) return c.send(400, { ok: false, error: "that file name is too long" });
      const too = (n: number) => { res.setHeader("Connection", "close"); return c.send(413, { ok: false, code: "too_large", error: (n ? "That file is " + sizeWords(n) + ". " : "That file is too big. ") + "The limit is " + sizeWords(MAX_FILE_BYTES) + " a file." }); };
      const declared = Number(req.headers["content-length"]);
      if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) { if (typeof req.resume === "function") req.resume(); return too(declared); }
      let buf: Buffer;
      try { buf = await c.body(MAX_FILE_BYTES, "raw"); }
      catch (e) { if ((e as Any).code === "too_large") return too(0); return c.send(400, { ok: false, error: "the upload did not arrive whole" }); }
      const f = d.files.save(chat, name, buf);
      return c.send(200, { ok: true, file: { id: f.id, name: f.name, size: f.size } });
    });
  };
  return { routes };
}
