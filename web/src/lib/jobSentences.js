// The one place a build can add its own sentences to a job in Learning mode. Nothing is registered here: no model is called and nothing is sent.
// The function gets a job ({ title, state }) and its steps (the calls), and may return { title?, steps?: { [call id]: sentence } } or a promise of it.
let source = null;

export function registerJobSentences(fn) { source = typeof fn === "function" ? fn : null; }

/** use(answer) when the source has one. Nothing registered, an empty answer, a throw and a rejection change nothing; whether the job is still the same is the caller's to check. */
export function askJobSentences(job, steps, use) {
  if (!source) return;
  let got; try { got = source(job, steps); } catch { return; }
  Promise.resolve(got).then((v) => { if (v && typeof v === "object") use(v); }, () => {});
}
