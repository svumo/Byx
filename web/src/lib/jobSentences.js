// The one place a build can add its own sentences to a job in Learning mode. Nothing is registered here: no model is called and nothing is sent.
// The function gets a job ({ title, state, earlier: the titles of the jobs above it in the chat, oldest first }) and its steps (the calls, with their input and
// result), and may return { title?, steps?: { [call id]: sentence } } or a promise of it. What it returns is shown before Claude's description and the built-in words.
// The calls are the ones the page holds, which the Server has already masked (server/credential-mask.js): a value Byx loaded reads "[credential <name>]".
let source = null;

export const MAX_SENTENCE = 300;
/** A returned sentence as it is shown: at most 300 characters, cut between words with "…" for the rest. "" (the built-in words stay) when it is no text, or one word that is too long. */
export function clipSentence(v) {
  const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (s.length <= MAX_SENTENCE) return s;
  const at = s.lastIndexOf(" ", MAX_SENTENCE - 1);
  return at > 0 ? s.slice(0, at) + "…" : "";
}

export const hasJobSentences = () => !!source;
export function registerJobSentences(fn) { source = typeof fn === "function" ? fn : null; }

/** use(answer) when the source has one. Nothing registered, an empty answer, a throw and a rejection change nothing; whether the job is still the same is the caller's to check. */
export function askJobSentences(job, steps, use) {
  if (!source) return;
  let got; try { got = source(job, steps); } catch { return; }
  Promise.resolve(got).then((v) => { if (v && typeof v === "object") use(v); }, () => {});
}
