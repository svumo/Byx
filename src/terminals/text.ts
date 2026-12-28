// Small text helpers every part of the terminal core shares: what a screen says without its escape codes, what may be typed into a TUI, errors with fields.
export const ANSI = /\x1b\[[0-9;?<>=]*[ -\/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()][A-Za-z0-9]|\x1b[=>MNOP78c]/g;
export const stripAnsi = (s: unknown): string => String(s).replace(ANSI, "");
/** the placeholder Claude Code shows for a big paste, whitespace removed */
export const PASTED = /\[Pastedtext#?\d*\+?\d*lines?\]/i;
export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));
/** forward slashes: hooks run under bash on Windows */
export const fwd = (p: unknown): string => String(p).replace(/\\/g, "/");
/** An Error with extra fields (code, noRetry, pid ...), the shape every caller of the terminals reads. */
export type TermError = Error & { code?: string; noRetry?: boolean; pid?: number };
export const fail = (msg: string, extra?: { code?: string; noRetry?: boolean; pid?: number }): TermError => Object.assign(new Error(msg), extra);
// Text that goes into the TUI as if typed: no escape sequences (they could close the paste early or drive the UI), no NULs.
export const cleanInput = (s: unknown): string => String(s).replace(/\r\n?/g, "\n").replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, "");
/** Written one way: Claude Code joins a letter and its accent into one character and leaves out characters without a width, and the emulator may leave out joiners. */
export const oneWay = (s: string): string => s.normalize("NFC").replace(/[\u200b-\u200d\u2060\ufe0e\ufe0f\ufeff]/g, "");
/** whitespace removed, escape codes too: how a TUI's output is compared with a text (spaces there are cursor moves) */
export const nows = (s: unknown): string => stripAnsi(s).replace(/\s+/g, "");
