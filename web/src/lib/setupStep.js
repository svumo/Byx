// The "Scan my setup" step, the parts that build no screen (ui/setupStep.js draws them; the Library's map reuses CONSENT_TEXT, or consentNodes() for the lines).
// The step asks once for the consent the scan needs (v2/setup-scan.js: off until pressed, stored on the engine, revocable from the map), then runs the scan and says
// what it found. "Not now" is remembered per browser (LATER), so the step stays away; the Library's map keeps the way in.

import { byxText } from "./brand.js";

/** What the person agrees to, as two short lines: what is read, and that nothing is changed. consentNodes(): each line as what a screen appends (the name in its own font). */
export const CONSENT_LINES = ["Byx will look in each account's folder for skills, MCP servers, instructions, commands, agents and memory, and show them as one map.", "It does not read logins, and it never stores or shows a secret: only the names of the variables a server needs. Nothing changes until you press Adopt."], consentNodes = () => CONSENT_LINES.map((t) => byxText(t));
/** The same words as one text (the map's callout). */
export const CONSENT_TEXT = CONSENT_LINES.join(" ");

export const ROW_TITLE = "Your setup";
export const ROW_TEXT = "Find the skills, servers and memory your accounts already have.";
export const SKIPPED_TEXT = "Skipped. You can scan any time from the Library.";
export const MAP_ROUTE = "#/library/map";

export const LATER = "byx.v2.setup.later";
const pageStore = () => { try { return globalThis.localStorage || null; } catch { return null; } };
/** "Not now" was pressed in this browser. A browser with no storage asks again on the next load. */
export function isLater(store = pageStore()) { try { return !!(store && store.getItem(LATER)); } catch { return false; } }
export function setLater(store = pageStore()) { try { if (store) store.setItem(LATER, "1"); } catch { /* no storage: held for this page only, by the step itself */ } }

/** What the step shows.
 *  consent: the engine's answer ({ granted }), or null while it has not answered (an older engine never does). later: "Not now" from an earlier visit.
 *  scanning: a scan is running. inventory: the result of the scan this step ran. failed: the sentence of a scan that did not finish. skipped: "Not now" pressed just now.
 *  readOnly: a device that may only read (it cannot allow or start a scan).
 *  -> "hidden" | "ask" | "scanning" | "found" | "failed" | "skipped" */
export function stepState({ consent = null, later = false, scanning = false, inventory = null, failed = "", skipped = false, readOnly = false } = {}) {
  if (scanning) return "scanning";
  if (failed) return "failed";
  if (inventory) return "found";
  if (skipped) return "skipped";
  if (!consent || readOnly) return "hidden";
  if (consent.granted || later) return "hidden";
  return "ask";
}

const count = (v) => { const n = Math.floor(Number(v)); return Number.isFinite(n) && n > 0 ? Math.min(n, 99999) : 0; };
const some = (n, one, many) => n + " " + (n === 1 ? one : many);
/** One line for what a scan found: "Found 12 skills, 5 MCP servers and 3 memory folders." Kinds with nothing are left out; project folders are not counted (they are only listed). */
export function foundLine(counts) {
  const c = counts && typeof counts === "object" ? counts : {};
  const files = count(c.instructions) + count(c.command) + count(c.agent);
  const parts = [
    count(c.skill) ? some(count(c.skill), "skill", "skills") : "",
    count(c.mcp) ? some(count(c.mcp), "MCP server", "MCP servers") : "",
    files ? some(files, "instruction or command file", "instruction and command files") : "",
    count(c.memory) ? some(count(c.memory), "memory folder", "memory folders") : "",
  ].filter(Boolean);
  if (!parts.length) return "Found nothing to adopt in your accounts' folders.";
  return "Found " + (parts.length > 1 ? parts.slice(0, -1).join(", ") + " and " + parts[parts.length - 1] : parts[0]) + ".";
}

/** The one sentence for a scan that did not finish, by the engine's code (its own text is never shown: it may name a path). */
export function failLine(code) {
  if (code === "read-only") return "This device can only read, so it cannot start a scan.";
  return "The scan did not finish, and nothing was changed.";
}
