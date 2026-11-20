// /btw in the chat composer (pure, unit-tested in node). The server (v2/btw.js) has the same parser and is what decides; this one only keeps the page from
// treating "/btw ..." as a normal message (it must never be queued or typed into the terminal).
export const MAX_QUESTION = 4000;

/** "/btw what is the plan?" -> { question }. Only a message that STARTS with /btw (then a space or the end) counts. */
export function parseBtw(text) {
  if (typeof text !== "string") return null;
  const m = /^\s*\/btw(?:\s+([\s\S]*))?$/i.exec(text);
  return m ? { question: (m[1] || "").trim() } : null;
}

/** Why this /btw cannot be asked right now, or "" when it can. */
export function btwProblem({ question, images, status }) {
  if (!question) return "Type your question after /btw.";
  if (question.length > MAX_QUESTION) return "That question is too long for a side question.";
  if (images && images.length) return "A side question cannot take pictures.";
  if (status === "stopped") return "Resume the terminal first: a side question reads the session it is running.";
  return "";
}

/** A short cost label for an answered exchange ("$0.004"), or "" when unknown. */
export function costText(c) {
  if (typeof c !== "number" || !isFinite(c) || c <= 0) return "";
  return "$" + (c < 0.01 ? c.toFixed(4).replace(/0+$/, "").replace(/\.$/, ".0") : c.toFixed(2));
}

/** Merge a server exchange into the local list (by id); the list keeps the last 20, oldest first. */
export function upsertExchange(list, ex) {
  if (!ex || !ex.id) return list;
  const i = list.findIndex((x) => x.id === ex.id), out = i >= 0 ? list.map((x, j) => (j === i ? { ...x, ...ex } : x)) : [...list, ex];
  return out.slice(-20);
}

/** What the terminal's error codes say to a person. */
export function btwErrorText(r) {
  const c = r && r.code;
  if (c === "busy") return "A side question is already running here. Wait for it or cancel it.";
  if (c === "no_session") return "This chat has no session to ask about yet. Send a message first.";
  if (c === "no_such_terminal") return "That terminal is gone.";
  if (c === "bad_account") return "Side questions are not available on this account.";
  return (r && (r.error || "")) || (r && r.timeout ? "The server did not answer in time." : "The side question failed.");
}
