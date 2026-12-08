// The bridge's HTTP side (mounted by v2/index.js under /api/v2/term*, after the gates; the POST needs writeAllowed): the list of chats, one chat's transcript, and a chat
// image the person attached (only a name saveImages could have made, from the one term-images folder).
import fs from "node:fs";
import path from "node:path";
import httpKit from "../../../server/http-kit.js";
import { IMAGE_TYPES } from "./images.ts";
import { imagesDirOf } from "../imagesDir.ts";
import { MAX_FILE_BYTES, CHAT_RE, sizeWords } from "./files.ts";

type Any = any;      // req, res and the helpers arrive from http-kit, which is JavaScript
const HTTP: Record<string, number> = { too_large: 413, no_such_terminal: 404, bad_request: 400, unknown_account: 400, not_git: 400, busy: 409, not_running: 409, no_prompt: 409, not_offered: 409 };

type Files = { save(chat: string, name: unknown, buf: Buffer): { id: string; name: string; size: number; path: string }; remove(id: unknown, chat?: string): boolean };
export function createHttp(d: { dataDir: string; files?: Files; hasChat?: (id: string) => boolean; summaries: () => unknown[]; capacity?: () => unknown; accountRows: () => unknown[]; modeList: () => unknown; snapshot: (id: string, limit: number) => Any; BridgeError: new (...a: Any[]) => Error }) {
  const { dataDir } = d;
  const api = httpKit.createRoutes();                                    // the helpers (sendJson, needPost, readJson) arrive with each call, as ctx
  api.get("/api/v2/term", async (req: Any, res: Any, url: Any, m: Any, { sendJson }: Any) => sendJson(res, 200, { ok: true, terminals: d.summaries(), accounts: d.accountRows(), modes: d.modeList(), ...(d.capacity && d.capacity() ? { capacity: d.capacity() } : {}) }));
  // A chat image the person attached: only a name saveImages could have made (the id, a time, six hex digits, an image extension), read from the one term-images folder.
  api.get(/^\/api\/v2\/term-images\/([A-Za-z0-9]+-\d+-[0-9a-f]{6}\.(png|jpg|webp|gif))$/, (req: Any, res: Any, url: Any, m: Any, { sendJson }: Any) => {
    const f = path.join(imagesDirOf(dataDir), m[1]), type = Object.keys(IMAGE_TYPES).find((k) => IMAGE_TYPES[k] === m[2]);
    let buf; try { buf = fs.readFileSync(f); } catch { return sendJson(res, 404, { ok: false, error: "no such image" }); }
    res.statusCode = 200; res.setHeader("Content-Type", type); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Content-Security-Policy", "sandbox"); res.setHeader("Cache-Control", "private, max-age=3600");
    return res.end(buf);
  });
  api.get(/^\/api\/v2\/term\/(t\d{1,8})\/transcript$/, (req: Any, res: Any, url: Any, m: Any, { sendJson }: Any) => {
    const r = d.snapshot(m[1], parseInt(url.searchParams.get("limit"), 10) || 300);
    return sendJson(res, 200, { ok: true, ...r });
  });
  // The chip's ✕ on a file that was uploaded but not sent: the upload is deleted (only an id of the shape bridge/files.ts makes, inside its own folder).
  api.post("/api/v2/term-files/remove", async (req: Any, res: Any, url: Any, m: Any, { sendJson, readJson }: Any) => {
    const b = await readJson(req, 4096), ok = !!(d.files && d.files.remove(b && b.id));
    return sendJson(res, ok ? 200 : 404, ok ? { ok: true } : { ok: false, error: "no such file" });
  });
  // One file for a message (bridge/files.ts): POST /api/v2/term-files?chat=<t<N> | new>&name=<the file's name>, the bytes as the body (application/octet-stream).
  // Not a JSON body, so its own write check (ctx.needUpload: POST, X-Byx, the CSRF token and that content type). The size is refused from Content-Length before
  // anything is read when it can be, and again while reading. Answers { ok, file: { id, name, size } }; the page sends the id back with the message.
  async function upload(req: Any, res: Any, url: Any, ctx: Any) {
    const { sendJson } = ctx;
    if (!d.files) return sendJson(res, 404, { ok: false, error: "files can't be attached on this server" });
    if (!(ctx.needUpload || ctx.needPost)(req, res)) return;
    const chat = String(url.searchParams.get("chat") || ""), name = String(url.searchParams.get("name") || "");
    if (!CHAT_RE.test(chat)) return sendJson(res, 400, { ok: false, error: "chat must be a terminal id or new" });
    if (chat !== "new" && d.hasChat && !d.hasChat(chat)) return sendJson(res, 404, { ok: false, error: "no such terminal", code: "no_such_terminal" });
    if (name.length > 1000) return sendJson(res, 400, { ok: false, error: "that file name is too long" });
    const too = (n: number) => { res.setHeader("Connection", "close"); return sendJson(res, 413, { ok: false, code: "too_large", error: (n ? "That file is " + sizeWords(n) + ". " : "That file is too big. ") + "The limit is " + sizeWords(MAX_FILE_BYTES) + " a file." }); };
    const declared = Number(req.headers["content-length"]);
    if (Number.isFinite(declared) && declared > MAX_FILE_BYTES) { if (typeof req.resume === "function") req.resume(); return too(declared); }
    let buf: Buffer;
    try { buf = await httpKit.readBody(req, { limit: MAX_FILE_BYTES, as: "raw" }); }
    catch (e) { if ((e as Any).code === "too_large") return too(0); return sendJson(res, 400, { ok: false, error: "the upload did not arrive whole" }); }
    const f = d.files.save(chat, name, buf);
    return sendJson(res, 200, { ok: true, file: { id: f.id, name: f.name, size: f.size } });
  }
  async function handleApi(req: Any, res: Any, url: Any, ctx: Any) {
    try {
      if (url.pathname === "/api/v2/term-files") return await upload(req, res, url, ctx);
      if (await api.handle(req, res, url, ctx)) return;
    } catch (e) {
      if (e instanceof d.BridgeError) return ctx.sendJson(res, HTTP[(e as Any).code] || 500, { ok: false, error: e.message, code: (e as Any).code });
      throw e;
    }
    return ctx.sendJson(res, 404, { ok: false, error: "not found" });
  }
  return { handleApi };
}
