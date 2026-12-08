// npm run enrol: set up the authenticator from a terminal on the machine Byx runs on, for a box with no browser (a Linux server reached over ssh).
// The QR code is drawn in the terminal, the person scans it and types the 6-digit code it shows; only a matching code saves the secret (~/.byx-totp, BYX_TOTP), owner-only
// through secure-file.js. A running Byx picks the new secret up by itself within a few seconds, and its one-time /setup page closes.
// SG-2 holds: this is not a network path. It needs a terminal (stdin and stdout a TTY), runs no server, opens no port, and Byx's loopback /setup token is not involved (it stays
// in the server's memory). Enrolment over the network stays impossible: nothing here is reachable from it.
// It refuses when an authenticator already exists. --reset replaces one, in the spirit of SG-5: the typed words AND a fresh code from the CURRENT authenticator. (A lost
// authenticator is the lock-out recovery: node server/totp-setup.js disable, then --enrol.)
import fs from "node:fs";
import crypto from "node:crypto";
import stepup from "../server/stepup.js";
import twofa from "../server/twofa-page.js";
import qrcode from "../vendor/qrcode-generator.js";

const { b32encode, b32decode, totpMatch } = stepup;
export const RESET_WORDS = "replace my authenticator";

export interface EnrolDeps {
  /** the active secret file: BYX_TOTP, else ~/.byx-totp */
  file: string;
  /** stdin and stdout are a terminal */
  isTTY: boolean;
  /** asks one question; null when the input has ended */
  ask(q: string): Promise<string | null>;
  out(s: string): void;
  err(s: string): void;
  secure: { writeSecretFile(file: string, data: string, o?: unknown): void };
  secureOpts?: unknown;
  /** the machine's name, for the authenticator entry */
  name: string;
  /** colours for the QR (white on black whatever the terminal's theme); off: light modules are drawn as blocks, for a dark terminal */
  ansi: boolean;
  now?: () => number;
  random?: (n: number) => Buffer;
}

/** The QR code of text as terminal lines: two module rows per line (half blocks), with a quiet zone of 4 modules all round. */
export function qrLines(text: string, o: { ansi: boolean }): string[] {
  const q = qrcode(0, "M"); q.addData(String(text)); q.make();
  const n = q.getModuleCount(), m = 4, size = n + 2 * m;
  const dark = (r: number, c: number): boolean => r >= m && c >= m && r < n + m && c < n + m && q.isDark(r - m, c - m);
  const out: string[] = [];
  for (let r = 0; r < size; r += 2) {
    let line = "";
    for (let c = 0; c < size; c++) {
      // ansi: black on white, so a block is a dark module. plain: a block is a light module (a dark terminal shows the dark ones as its own background).
      const top = o.ansi ? dark(r, c) : !dark(r, c), bottom = r + 1 < size ? (o.ansi ? dark(r + 1, c) : !dark(r + 1, c)) : !o.ansi;
      line += top && bottom ? "\u2588" : top ? "\u2580" : bottom ? "\u2584" : " ";
    }
    out.push(o.ansi ? "\x1b[30;47m" + line + "\x1b[0m" : line);
  }
  return out;
}

type State = { kind: "none" } | { kind: "active"; key: Buffer; text: string } | { kind: "broken" };
function readState(file: string): State {
  let s: string; try { s = fs.readFileSync(file, "utf8"); } catch (e) { return (e as { code?: string }).code === "ENOENT" ? { kind: "none" } : { kind: "broken" }; }
  try { const key = b32decode(s.trim()); return key.length >= 10 ? { kind: "active", key, text: s } : { kind: "broken" }; } catch { return { kind: "broken" }; }
}
const codeOf = (a: string | null): string => String(a || "").replace(/\s+/g, "");

/** Returns the exit code. */
export async function enrol(d: EnrolDeps, o: { reset?: boolean } = {}): Promise<number> {
  const now = d.now || Date.now, random = d.random || ((n: number) => crypto.randomBytes(n));
  if (!d.isTTY) { d.err("--enrol needs a terminal on the machine Byx runs on (a person typing the code). It cannot be piped, scripted or done over the network."); return 1; }
  const before = readState(d.file);
  if (before.kind === "broken") { d.err("The authenticator file " + d.file + " exists but cannot be read, so Byx is locked. If you meant to start again:  node server/totp-setup.js disable  then  npm run enrol"); return 1; }
  if (before.kind === "active" && !o.reset) {
    d.err("An authenticator is already set up, so nothing was changed. To replace it:  node server/start.js --enrol --reset  (asks for a code from the current one). Lost it?  node server/totp-setup.js disable  then  npm run enrol.");
    return 1;
  }
  if (before.kind === "active") {
    const words = String((await d.ask("This replaces your authenticator. Type  " + RESET_WORDS + "  to go on:")) || "").trim().toLowerCase();
    if (words !== RESET_WORDS) { d.err("Not replaced (the words did not match)."); return 1; }
    if (totpMatch(before.key, codeOf(await d.ask("A fresh 6-digit code from your CURRENT authenticator:")), now()) < 0) { d.err("That is not a current code of the authenticator you have now. Nothing was changed."); return 1; }
  }

  const key = random(20), seed = b32encode(key), uri = twofa.otpauthUri(seed, (d.name || "server").toLowerCase());
  d.out("");
  d.out("Scan this with your authenticator app (Google Authenticator, 1Password, Aegis, ...):");
  d.out("");
  for (const l of qrLines(uri, { ansi: d.ansi })) d.out("  " + l);
  d.out("");
  d.out("Or add a time-based key by hand:  " + seed.match(/.{1,4}/g)!.join(" ") + "   (6 digits, 30 s: the defaults)");
  d.out("");
  for (let tries = 1; ; tries++) {
    const a = await d.ask("Type the 6-digit code the app shows now (Enter on its own to stop):");
    if (a === null || !codeOf(a)) { d.err("Stopped. Nothing was saved."); return 1; }
    if (totpMatch(key, codeOf(a), now()) >= 0) break;
    if (tries >= 3) { d.err("Three codes did not match, so nothing was saved. Check that the phone's clock is set automatically, then run this again."); return 1; }
    d.out("  That code does not match. Wait for the next one and try again.");
  }
  // Somebody else may have finished the setup page meanwhile: never write over a secret that appeared (or changed) while this was waiting.
  const after = readState(d.file);
  if (after.kind !== before.kind || (after.kind === "active" && before.kind === "active" && after.text !== before.text)) { d.err("The authenticator file changed while you were scanning (the setup page?). Nothing was saved."); return 1; }
  try { d.secure.writeSecretFile(d.file, seed + "\n", d.secureOpts); }
  catch (e) { d.err("Could not save the secret safely, so nothing was changed: " + String((e as Error).message || e).slice(0, 160)); return 1; }
  try { fs.unlinkSync(d.file + ".pending"); } catch { /* there was none */ }      // a half-made one (setup page, totp-setup.js create) must not stay as a replacement candidate
  d.out("");
  d.out("Second factor " + (before.kind === "active" ? "REPLACED" : "ON") + ". A running Byx sees it within a few seconds (its setup page closes); every browser unlocks with a code from this app.");
  return 0;
}
