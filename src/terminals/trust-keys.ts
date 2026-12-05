// The keys for Claude Code's one-time folder-trust dialog, shared by the two things that may press them: BYX_AUTO_TRUST=1 (agents/claude.ts, folders Byx itself passed)
// and the chat card's "Trust this folder" / "No, exit" buttons (bridge/ops.ts, only on a person's click). Nothing else in Byx types into this dialog (SG-11).
// Spaces are cursor moves in the TUI, so the screen is compared with all whitespace removed. Newer versions highlight "No, exit" first, so Enter alone would decline:
// the helper moves the highlight, reads the screen again, and presses Enter only once the row that was asked for is the highlighted one.
import { nows } from "./text.ts";
import type { Term } from "./types.ts";

export type TrustRow = "yes" | "no";
export type TrustResult = { ok: true } | { ok: false; reason: string };

/** The screen since the last Enter this module pressed (the last 6000 characters at most), whitespace removed. */
export const trustScreen = (t: Term): string => nows(t.buf.slice(Math.max(t.trustMark || 0, t.buf.length - 6000)));

/** Which row is highlighted now: the later of the two cursor marks wins (the TUI redraws the dialog further down the buffer). */
export const trustSel = (t: Term): "no" | "yes" | "unknown" => {
  const s = trustScreen(t), no = Math.max(s.lastIndexOf("❯No"), s.lastIndexOf("❯1.No"), s.lastIndexOf("❯2.No")), yes = Math.max(s.lastIndexOf("❯Yes"), s.lastIndexOf("❯1.Yes"), s.lastIndexOf("❯2.Yes"));
  return no > yes ? "no" : yes >= 0 ? "yes" : "unknown";
};

/** The "--add-dir" dialog ("Adding a new directory: ... Yes, add it"): a different question, never answered from the chat. */
export const isAddDirDialog = (t: Term): boolean => /addinganewdirectory/i.test(trustScreen(t));

/** The folder-trust dialog itself is on the screen (and not the add-directory one). */
export const isTrustDialog = (t: Term): boolean => { const s = trustScreen(t); return !/addinganewdirectory/i.test(s) && /trustthefiles|doyoutrust|trustthisfolder|projectyoucreatedoroneyoutrust/i.test(s); };

const DOWN = "\x1b[B", UP = "\x1b[A", ENTER = "\r";

/**
 * Highlight `want`, then press Enter. A key is pressed only while the other row is highlighted, and the screen is read again after each one (`wait` ms for the TUI to redraw).
 * If the highlight is still not on `want` after `tries` presses, nothing more is typed and {ok:false} says why: Enter is never pressed on the wrong row.
 * unknownIsYes (BYX_AUTO_TRUST only): older versions draw no cursor mark and start on "Yes", so an unreadable highlight counts as Yes when `want` is yes.
 */
export async function selectTrustRow(t: Term, want: TrustRow, write: (key: string) => unknown, sleep: (ms: number) => Promise<void>, o: { tries?: number; wait?: number; unknownIsYes?: boolean } = {}): Promise<TrustResult> {
  const tries = o.tries == null ? 3 : o.tries, wait = o.wait == null ? 700 : o.wait;
  for (let i = 0; ; i++) {
    let sel = trustSel(t);
    if (sel === "unknown" && o.unknownIsYes && want === "yes") sel = "yes";
    if (sel === want) { write(ENTER); t.trustMark = t.buf.length; return { ok: true }; }
    if (sel === "unknown") return { ok: false, reason: "the highlighted answer on Claude Code's trust question could not be read (answer it in the terminal)" };
    if (i >= tries) return { ok: false, reason: "Claude Code's trust question did not move to \"" + (want === "yes" ? "Yes, I trust this folder" : "No, exit") + "\" (answer it in the terminal)" };
    write(want === "yes" ? DOWN : UP); await sleep(wait);
  }
}
