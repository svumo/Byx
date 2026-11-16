// "Continue in Claude Code" requests that are still waiting for the server (ui/piChat.js). Pure and DOM-free (unit-tested in node).
// One request per earlier chat at a time: while one is out the button stays off, even after the "slow" point, because the server may well have started the
// terminal and only the answer is late. A request ends when its answer arrives (matched by request id, however late), or, once it is slow, when a terminal
// with the old chat's name that was not there before shows up in the terminal list.
export function createContinueTracker({ slowMs = 20500, setT = setTimeout, clearT = clearTimeout } = {}) {
  const flights = new Map();                                      // earlier chat id -> { piId, rid, known, name, slow, timer }
  const settle = (f) => { clearT(f.timer); if (flights.get(f.piId) === f) flights.delete(f.piId); return f; };
  return {
    busy: (piId) => flights.has(piId),
    slow: (piId) => !!(flights.get(piId) && flights.get(piId).slow),
    /** Starts a request, or returns null when this chat already has one out (a second click must not start a second terminal). */
    begin({ piId, rid, knownIds = [], name = "", onSlow = () => {} }) {
      if (!piId || flights.has(piId)) return null;
      const f = { piId, rid, known: new Set(knownIds), name: String(name), slow: false, timer: 0 };
      f.timer = setT(() => { if (flights.get(piId) === f) { f.slow = true; onSlow(f); } }, slowMs);
      flights.set(piId, f); return f;
    },
    /** The server's answer (created or error) for a request id, early or late. Returns the request it belonged to, or null. */
    reply(rid) { for (const f of flights.values()) if (f.rid === rid) return settle(f); return null; },
    /** Ends a request without an answer (the socket was not open). */
    cancel(f) { settle(f); },
    /** Slow requests whose terminal can now be seen in the list (a new id with the chat's name). Returns [{ flight, terminal }] and ends them. */
    appeared(terminals) {
      const out = [];
      for (const f of [...flights.values()]) {
        if (!f.slow) continue;
        const t = (terminals || []).find((x) => x && x.id && !f.known.has(x.id) && String(x.name || "") === f.name);
        if (t) out.push({ flight: settle(f), terminal: t });
      }
      return out;
    },
    size: () => flights.size,
    clear() { for (const f of [...flights.values()]) settle(f); },
  };
}
