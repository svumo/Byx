// Spec 6.16, concept #states "Server unreachable": the page lost its socket to the engine. Pure, so the words and the rule are tested in node.
//
//   CONN_LOST                the error banner's words (today's, kept as they are)
//   nextConnLost(lost, conn) the lost flag after a socket state change (lib/socket.js onState)
//   connBannerText(lost)     the banner's text, or "" when nothing shows

export const CONN_LOST = "Not connected to the server. Try again in a moment.";

/**
 * Lost from the first close until the socket opens again. The first "connecting" at start-up is not lost (nothing has failed yet),
 * and the "connecting" of each retry keeps the banner up, so it does not blink while lib/socket.js tries again.
 * @param {boolean | undefined} lost  the flag before
 * @param {"connecting" | "open" | "closed" | string} conn
 */
export function nextConnLost(lost, conn) {
  if (conn === "open") return false;
  if (conn === "closed") return true;
  return !!lost;
}

/** @param {boolean | undefined} lost */
export const connBannerText = (lost) => (lost ? CONN_LOST : "");
