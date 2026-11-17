// A questions gate's questions as an email someone else can answer (pure; unit-tested in node).
// Written for a reader who is not a developer: no file names or code reasoning, numbered questions, lettered options,
// and a line saying how to reply ("1a, 2c" or their own words).

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

/**
 * questionsEmail({ questions: [{ text, options?, multi? }], topic?, to?, greeting? }) -> { to, subject, body, mailto }
 * `topic`: what the questions are about (a run or workflow name); `to`: an address, or "" for the person to fill in.
 */
export function questionsEmail({ questions = [], topic = "", to = "", greeting = "Hi," } = {}) {
  const qs = (questions || []).filter((q) => q && String(q.text || "").trim());
  const clean = (s) => String(s || "").replace(/^\s*\d+[.)]\s*/, "").trim();                 // the card numbers them already ("1. Which…")
  const lines = [greeting, "", "Before we make this change, could you answer " + (qs.length === 1 ? "this question" : "these " + qs.length + " questions") + "?",
    "Reply with the number and letter (for example \"1a, 2c\"), or in your own words.", ""];
  qs.forEach((q, i) => {
    lines.push((i + 1) + ". " + clean(q.text) + (q.multi ? " (pick any that apply)" : ""));
    (q.options || []).map((o) => String(typeof o === "string" ? o : (o && o.label) || "").trim()).filter(Boolean).slice(0, LETTERS.length)
      .forEach((o, j) => lines.push("   " + LETTERS[j] + ") " + o));
    lines.push("");
  });
  lines.push("Thanks");
  const subject = "Questions" + (topic ? " about: " + String(topic).trim() : "") + " (" + qs.length + ")";
  const body = lines.join("\n");
  const addr = String(to || "").trim();
  const mailto = "mailto:" + encodeURIComponent(addr) + "?subject=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body.replace(/\n/g, "\r\n"));
  // Gmail's own compose link (opens a new draft in the browser's signed-in Gmail): view=cm, fs=1 full screen, to / su / body.
  const gmail = "https://mail.google.com/mail/?view=cm&fs=1" + (addr ? "&to=" + encodeURIComponent(addr) : "") + "&su=" + encodeURIComponent(subject) + "&body=" + encodeURIComponent(body);
  return { to: addr, subject, body, mailto, gmail };
}
