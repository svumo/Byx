// What is left of a text once the message sent from it is taken out. A sent message stays in the box until the server has answered, so by then the person may have
// written on behind it. Pure, used by ui/composer.js and ui/termView.js.

const WORD = /[\p{L}\p{N}_]/u;
/** -> the text behind `sent` ("" when there is nothing else), or null when the text is not the sent one with something added: other words, or the sent part was edited. */
export function afterSent(text, sent) {
  const all = String(text || "").trimStart(), s = String(sent || "").trim();
  if (!s || !all.startsWith(s)) return null;
  const rest = all.slice(s.length);
  if (WORD.test(s.at(-1) || "") && WORD.test(rest[0] || "")) return null;      // its last word was written on: "test" is now "tests"
  return rest.trimStart();
}
