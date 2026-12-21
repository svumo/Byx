// What the chat page and the push notifications are told about a terminal: its status in the page's words, the summary every list shows, and when a change is worth a
// notification (a question, a failure, a finished turn; never the first look at a terminal after a server start, never the turn that only answered an attachment note).
type Any = any;      // the bridge's records (terminals, watchers) are plain objects shared with JavaScript

export const failBody = (f: { kind?: string }) => ({ rate_limit: "Hit its usage limit", auth: "Needs to sign in again", billing: "Has a billing problem" } as Record<string, string>)[f.kind || ""] || "The last turn failed";

export function statusOf(w: Any, t: Any): string {
  if (!t.p) return "stopped";
  if (t.needsInput) return "needs_you";
  if (t.status === "busy") return "running";
  if (t.status === "starting") return "starting";
  return w.failure ? "failed" : "idle";
}

export interface StatusDeps { terms: Any; told: Any; sn: Any; projectOf: (cwd: string) => string | null; push: Any; now: () => number; log: (s: string) => void }

export function createSummaries(d: StatusDeps) {
  const { terms, told, sn, projectOf, push, now, log } = d;
  function summaryOf(w: Any, t: Any) {
    const i = terms.info(t), status = statusOf(w, t);
    const rec = told.get(t.id);                                               // the project a chat was made in is kept with it: a worktree's folder is not inside the project
    return { id: t.id, name: i.name, cwd: i.cwd, project: rec ? rec.project : projectOf(i.cwd), account: i.account || "", model: i.model || w.model || "", permissionMode: w.permMode || i.permissionMode, source: i.source, status,
      needs: status === "needs_you" ? sn.needsOf(w, t) : null, failure: status === "failed" ? w.failure : null, ...(w.activity ? { activity: w.activity } : {}), live: !!i.live, pid: i.pid || null, turns: i.turns || 0, sid: i.sid || null,
      title: w.title || null, createdAt: i.createdAt, lastActiveAt: i.lastActiveAt || null, exitCode: i.exitCode == null ? null : i.exitCode, outside: i.outside || null, needsLogin: !!i.needsLogin, ...(i.closedIdle ? { closedIdle: i.closedIdle } : {}), ...(i.memWarn ? { memWarn: i.memWarn } : {}), ...(i.signedInAt ? { signedInAt: i.signedInAt } : {}), ...(Array.isArray(i.credentialNotes) && i.credentialNotes.length ? { credentialNotes: i.credentialNotes } : {}) };      // credentialNotes: a credential that was not loaded at its start (names and why, never a value); needsLogin: the tool is showing its own sign-in screen (Byx only reads that off the screen)
  }
  function pushFor(w: Any, prev: Any, s: Any): void {                  // the first look at a terminal (server start) never notifies
    if (w.quiet && (now() > w.quiet.until || s.turns > w.quiet.turn)) w.quiet = null;     // the note's turn did not happen as expected: the silence ends, a real "finished" is never dropped later
    if (s.status === "running" || s.status === "stopped") w.owedFinish = null;
    if (!push) return;
    const name = s.name || s.project || s.id, acct = s.account ? " (" + s.account + ")" : "";
    const url = "/v2/#/sessions/" + encodeURIComponent(s.id);          // a tap on the notification opens this chat, not push.js's default page
    const go = (n: Any) => { try { Promise.resolve(push.notify(n)).catch((e) => log("terminal bridge: push failed: " + e.message)); } catch (e) { log("terminal bridge: push failed: " + (e as Error).message); } };
    if (s.status === "needs_you" && (prev.status !== "needs_you" || (prev.needs && prev.needs.at) !== s.needs.at))
      go({ kind: "needs_you", title: name + acct, body: s.needs.kind === "question" ? "Has a question for you" : "Needs your approval", tag: s.id + ":needs:" + s.needs.at, url });
    else if (s.status === "failed" && (prev.status !== "failed" || (prev.failure && prev.failure.at) !== s.failure.at))
      go({ kind: "failed", title: name + acct, body: failBody(s.failure), tag: s.id + ":failed:" + s.failure.at, url });
    else if (s.status === "idle" && prev.status === "running" && s.activity) w.owedFinish = s.turns;      // background work still runs: "Finished" waits for it (once, when everything is done)
    else if (s.status === "idle" && !s.activity && prev.activity && w.owedFinish != null) {
      const turn = w.owedFinish; w.owedFinish = null;
      go({ kind: "finished", title: name + acct, body: "Finished its turn", tag: s.id + ":finished:" + turn, url });
    }
    else if (s.status === "idle" && prev.status === "running") {
      // The turn that only answered an attachment note: nothing to tell the person. Only when that really was the turn that just ended (its prompt is the note).
      if (w.quiet && s.turns === w.quiet.turn) { const t = terms.get(w.id), mine = !!t && /^\[Byx note\]/.test(String(t.lastPrompt || "")); w.quiet = null; if (mine) return; }
      go({ kind: "finished", title: name + acct, body: "Finished its turn", tag: s.id + ":finished:" + s.turns, url });
    }
  }
  return { summaryOf, pushFor };
}
