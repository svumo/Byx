// The bridge's HTTP side (mounted by v2/index.js under /api/v2/term*, after the gates; the POST needs writeAllowed): the list of chats, one chat's transcript, and a chat
// image the person attached (only a name saveImages could have made, from the one term-images folder).
import fs from "node:fs";
import path from "node:path";
import httpKit from "../../../http-kit.js";
import { IMAGE_TYPES } from "./images.ts";

type Any = any;      // req, res and the helpers arrive from http-kit, which is JavaScript
const HTTP: Record<string, number> = { no_such_terminal: 404, bad_request: 400, unknown_account: 400, not_git: 400, busy: 409, not_running: 409, no_prompt: 409, not_offered: 409 };

export function createHttp(d: { dataDir: string; summaries: () => unknown[]; capacity?: () => unknown; accountRows: () => unknown[]; modeList: () => unknown; snapshot: (id: string, limit: number) => Any; BridgeError: new (...a: Any[]) => Error }) {
  const { dataDir } = d;
  const api = httpKit.createRoutes();                                    // the helpers (sendJson, needPost, readJson) arrive with each call, as ctx
  api.get("/api/v2/term", async (req: Any, res: Any, url: Any, m: Any, { sendJson }: Any) => sendJson(res, 200, { ok: true, terminals: d.summaries(), accounts: d.accountRows(), modes: d.modeList(), ...(d.capacity && d.capacity() ? { capacity: d.capacity() } : {}) }));
  // A chat image the person attached: only a name saveImages could have made (the id, a time, six hex digits, an image extension), read from the one term-images folder.
  api.get(/^\/api\/v2\/term-images\/([A-Za-z0-9]+-\d+-[0-9a-f]{6}\.(png|jpg|webp|gif))$/, (req: Any, res: Any, url: Any, m: Any, { sendJson }: Any) => {
    const f = path.join(dataDir, "term-images", m[1]), type = Object.keys(IMAGE_TYPES).find((k) => IMAGE_TYPES[k] === m[2]);
    let buf; try { buf = fs.readFileSync(f); } catch { return sendJson(res, 404, { ok: false, error: "no such image" }); }
    res.statusCode = 200; res.setHeader("Content-Type", type); res.setHeader("X-Content-Type-Options", "nosniff"); res.setHeader("Content-Security-Policy", "sandbox"); res.setHeader("Cache-Control", "private, max-age=3600");
    return res.end(buf);
  });
  api.get(/^\/api\/v2\/term\/(t\d{1,8})\/transcript$/, (req: Any, res: Any, url: Any, m: Any, { sendJson }: Any) => {
    const r = d.snapshot(m[1], parseInt(url.searchParams.get("limit"), 10) || 300);
    return sendJson(res, 200, { ok: true, ...r });
  });
  async function handleApi(req: Any, res: Any, url: Any, ctx: Any) {
    try {
      if (await api.handle(req, res, url, ctx)) return;
    } catch (e) {
      if (e instanceof d.BridgeError) return ctx.sendJson(res, HTTP[(e as Any).code] || 500, { ok: false, error: e.message, code: (e as Any).code });
      throw e;
    }
    return ctx.sendJson(res, 404, { ok: false, error: "not found" });
  }
  return { handleApi };
}
