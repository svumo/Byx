"use strict";
// One answer of a numbered menu, pressed the way that never types into a field: a highlighted answer can be a text field (Claude Code's "don't ask again for: node *",
// the plan's "Tell Claude what to change"), where a digit becomes part of the text. So the highlight is moved with the arrow keys, one step at a time, the screen is read
// again after each, and Enter goes in only when the highlight is on the wanted answer of the unchanged menu. When that cannot be confirmed, nothing more is sent.
const UP = "\x1b[A", DOWN = "\x1b[B", ENTER = "\r";

/**
 * io = { look() -> { sig, cursor } | null (the menu on the screen now), ended() -> boolean (the screen clearly shows it is over), write(keys), sleep(ms) }
 * n: the answer's number; sig: the menu the person saw. enter: false stops on the answer (to type into its field).
 * -> "ok" | "changed" (nothing sent) | "stuck" (the highlight could not be confirmed, no Enter) | "unconfirmed" (Enter sent, the menu is still there)
 */
async function pressAnswer(io, { n, sig, enter = true }, opt = {}) {
  const poll = opt.pollMs != null ? opt.pollMs : 40, limit = opt.timeoutMs != null ? opt.timeoutMs : 5000, now = opt.now || Date.now;
  const until = async (read) => { for (const t0 = now(); ;) { const r = read(); if (r) return r; if (now() - t0 > limit) return null; await io.sleep(poll); } };
  let at = io.look();
  if (!at || at.sig !== sig) return "changed";
  while (at.cursor !== n) {
    const from = at.cursor, to = from + (n > from ? 1 : -1);
    if (from == null) return "stuck";
    io.write(n > from ? DOWN : UP);
    at = await until(() => { const d = io.look(); return d && d.cursor !== from ? d : null; });      // a half-drawn screen reads as nothing: wait for the next one
    if (!at || at.sig !== sig || at.cursor !== to) return "stuck";
  }
  if (!enter) return "ok";
  io.write(ENTER);
  return (await until(io.ended)) ? "ok" : "unconfirmed";
}

module.exports = { pressAnswer, UP, DOWN };
