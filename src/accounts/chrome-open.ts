// Open Chrome (Settings > Accounts, on a press): asks the Byx Desktop app to open the account's matched profile, then reads that account's browser list until about
// 30 seconds after, to say whether it connected. Only the reads repeat, never the open. The engine never starts this Chrome itself: on Windows its job object would
// close Chrome together with Byx.
import type { ChromeBrowser, ChromeRow } from "./chrome-browsers.ts";
import type { ChromeProfiles } from "./chrome-profiles.ts";

export type Target = "open" | "extension" | "signin";
export interface AppAnswer { ok: boolean; code: string }
export type OpenCode = "connected" | "listed" | "already" | "not_yet" | "signin" | "no_extension" | "unchecked" | "opened"
  | "no_match" | "profile_gone" | "shared" | "unsupported" | "no_chrome" | "unreadable" | "no_app" | "no_answer" | "failed" | "changed" | "stopped";

/** The app's private /ws socket: { type: "desktop_chrome_open", rid, folder, target, expires } out, { type: "desktop_chrome_opened", rid, ok, code } back. The app
 *  starts nothing for a request read after expires, which is earlier than the time-out here: what was given up on never opens late. */
export function createShellChrome({ send, timeoutMs = 10000 }: { send: (m: object) => boolean; timeoutMs?: number }) {
  const waits = new Map<string, (a: AppAnswer) => void>();
  let n = 0;
  return {
    open(folder: string, target: Target): Promise<AppAnswer> {
      const rid = "ch" + (++n) + "-" + Date.now().toString(36);
      return new Promise((resolve) => {
        const done = (a: AppAnswer) => { clearTimeout(timer); waits.delete(rid); resolve(a); };
        const timer = setTimeout(() => done({ ok: false, code: "no_answer" }), timeoutMs);
        waits.set(rid, done);
        if (!send({ type: "desktop_chrome_open", rid, folder, target, expires: Date.now() + Math.floor(timeoutMs * 0.8) })) done({ ok: false, code: "no_app" });
      });
    },
    /** A message from the app's socket (server.js hands over no other): true when it was this answer. */
    onMessage(m: any): boolean {
      if (!m || m.type !== "desktop_chrome_opened" || typeof m.rid !== "string") return false;
      waits.get(m.rid)?.({ ok: m.ok === true, code: typeof m.code === "string" ? m.code.slice(0, 40) : "" });
      return true;
    },
  };
}

export interface OpenOptions {
  profiles: ChromeProfiles;
  browsers: { check(id: string): Promise<ChromeRow[]> };
  app: { open(folder: string, target: Target): Promise<AppAnswer> } | null;
  waitMs?: number;
  /** the wait when a browser was already listed before the press, or the first read failed */
  alreadyMs?: number;
  /** how long the first read may hold up the opening. With Chrome closed claude waits about 10 s for it before it answers "not connected" */
  firstMs?: number;
  pollMs?: number;
}

// One caller of a shared run. refused: its own check failed when the app was about to be asked.
interface Caller { before?: () => boolean; refused: boolean }

// The browsers a row lists; "none" and "not reached" count as an empty list (so the reads go on), any other failure as not known.
const listed = (r: ChromeRow | null): ChromeBrowser[] | null => (!r ? null : r.state === "ok" ? r.browsers : r.state === "none" || r.state === "unreachable" ? [] : null);

export function createChromeOpen(o: OpenOptions) {
  const waitMs = o.waitMs ?? 30000, pollMs = o.pollMs ?? 2000, alreadyMs = Math.min(waitMs, o.alreadyMs ?? 10000), firstMs = o.firstMs ?? 4000;
  const running = new Map<string, { code: Promise<OpenCode>; callers: Caller[] }>();
  const wakes = new Set<() => void>();
  let stopped = false;
  const sleep = (ms: number) => new Promise<void>((res) => { const wake = () => { clearTimeout(t); wakes.delete(wake); res(); }; const t = setTimeout(wake, ms); wakes.add(wake); });
  const read = async (id: string): Promise<ChromeRow | null> => { try { return (await o.browsers.check(id))[0] || null; } catch { return null; } };
  // a read can take 25 s by itself: it is not waited for past the deadline
  const within = (p: Promise<ChromeRow | null>, ms: number) => Promise.race([p, sleep(Math.max(0, ms)).then(() => null)]);

  // The account, its match, the profile's folder and the sharing rule as they are now. key changes when what would be opened, or whose, does.
  function look(id: string) {
    const match = o.profiles.match(id); if (!match) return { code: "no_match" as const };
    const found = o.profiles.list(); if (found.code !== "ok") return { code: found.code };
    const profile = found.profiles.find((p) => p.folder === match.folder); if (!profile) return { code: "profile_gone" as const };
    if (o.profiles.takenBy(id, profile.folder)) return { code: "shared" as const };
    return { code: null, profile, key: JSON.stringify([profile.folder, o.profiles.account(id)]) };
  }

  async function run(id: string, target: Target, callers: Caller[], release: () => void): Promise<OpenCode> {
    const was = look(id); if (was.code !== null) return was.code;
    if (!o.app) return "no_app";
    const watch = target === "open" && was.profile.extension;
    const first = watch ? await within(read(id), firstMs) : null;
    if (stopped) return "stopped";
    // everything is read again: things can change during the first read. Nothing is awaited between here and the request to the app.
    const now = look(id); if (now.code !== null) return now.code;
    if (now.key !== was.key) return "changed";
    for (const c of callers) c.refused = !!c.before && !c.before();
    if (callers.every((c) => c.refused)) { release(); return "changed"; }
    const profile = now.profile, answer = await o.app.open(profile.folder, target);
    if (!answer.ok) return answer.code === "expired" ? "no_answer" : answer.code === "no_chrome" || answer.code === "no_app" || answer.code === "no_answer" || answer.code === "profile_gone" ? answer.code : "failed";
    if (target !== "open") return "opened";
    if (!profile.extension) return "no_extension";
    if (first && (first.state === "signed_out" || first.state === "skipped" || first.state === "not_installed")) return "unchecked";
    if (first?.state === "auth") return "signin";
    // Only a first read that answered says what was connected before. Without one (Chrome was closed, say) a browser seen now is "listed": connected, but not said to be
    // new. Times are compared only with each other (both are Anthropic's), never with this computer's clock. A browser on another computer never counts.
    const base = first?.state === "ok" || first?.state === "none" ? first.browsers : null, seen = new Map((base || []).map((b) => [b.key, b.connectedAt]));
    const here = (base || []).filter((b) => b.local !== false).length, closed = !first || first.state === "unreachable";
    const fresh = (b: ChromeBrowser) => b.local !== false && (!seen.has(b.key) || (!!seen.get(b.key) && b.connectedAt > seen.get(b.key)!));
    let last: ChromeBrowser[] = [], answered = false;      // whether a read after the opening said anything
    for (const end = Date.now() + (closed || (base && !here) ? waitMs : alreadyMs); !stopped;) {
      const row = await within(read(id), end - Date.now());
      if (row?.state === "auth") return "signin";
      const list = listed(row);
      if (list) {
        last = list; answered = true;
        if (list.some(fresh)) return base ? "connected" : "listed";
      }
      if (Date.now() >= end) break;
      await sleep(pollMs);
    }
    if (stopped) return "stopped";
    // a listed browser with no connected-since time may or may not have connected again
    if (!base) return answered ? "not_yet" : "unchecked";
    if ([...base, ...last.filter((b) => seen.has(b.key))].some((b) => b.local !== false && !b.connectedAt)) return "unchecked";
    return here ? "already" : answered ? "not_yet" : "unchecked";
  }

  return {
    /** Callers for one account and target share one run. before: asked just ahead of the request to the app; a caller it says false to gets "changed", and the app is
     *  asked only while some caller is left. */
    async open(id: string, target: Target, before?: () => boolean): Promise<{ code: OpenCode }> {
      const key = target + " " + id, caller: Caller = { before, refused: false };
      let mine = running.get(key);
      if (mine) mine.callers.push(caller);
      else {
        stopped = false;
        const callers = [caller];
        const release = () => { if (running.get(key)?.callers === callers) running.delete(key); };
        // started a tick later, so the run is in the table before it can take itself out
        const code = Promise.resolve().then(() => run(id, target, callers, release)).catch((): OpenCode => "failed").finally(release);
        running.set(key, (mine = { code, callers }));
      }
      const code = await mine.code;
      return { code: caller.refused ? "changed" : code };
    },
    stop(): void { stopped = true; for (const w of [...wakes]) w(); },
  };
}
export type ChromeOpen = ReturnType<typeof createChromeOpen>;
