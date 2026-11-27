// Windows with the conpty.dll node-pty ships (useConptyDll; src/platform conptyMode): the DLL starts by asking the terminal what it is (primary device attributes,
// ESC[c) and waits about 3 s for the answer before it runs the program. When the engine starts a PTY no browser is attached, and the headless screen answers nothing,
// so every spawn took about 3.2 s. The engine answers instead (ESC[?61;4c, a VT500-class terminal), which brings the start down to about 0.3 s (.scratch B4).
// The query it answers is cut out of the output, so neither the ring buffer nor a browser's xterm.js ever sees it: a browser attached now, or one that replays the
// buffer later, cannot answer it a second time and type its reply into the program. Only the start-up is watched: the first query, within the first LIMIT characters
// of output and the first WINDOW_MS after the spawn (the DLL asks at once). After that the PTY's output passes through untouched, and any later query (the agent's
// own) is the browser's to answer as before.
export const DA1_REPLY = "\x1b[?61;4c";
const DA1 = /\x1b\[0?c/;
/** how much output is looked at for the start-up query */
export const LIMIT = 8 * 1024;
/** how long after the spawn a query still counts as the DLL's (it waits about 3 s for the answer) */
export const WINDOW_MS = 2000;
// A chunk that ends part way into a query (ESC, ESC[ or ESC[0) is held back for the next one, and let go after HOLD_MS if no next one comes.
const PART = /\x1b(\[0?)?$/;
const HOLD_MS = 300;

/** The output filter for one DLL PTY: feed() each chunk of its output; the rest is passed on to emit(), with the start-up query cut out and answered through write(). */
export function createDaAnswer(o: { write: (d: string) => void; emit: (d: string) => void; limit?: number; holdMs?: number; windowMs?: number; now?: () => number }) {
  const limit = o.limit ?? LIMIT, holdMs = o.holdMs ?? HOLD_MS, now = o.now || Date.now, until = now() + (o.windowMs ?? WINDOW_MS);
  let armed = true, seen = 0, held = "", timer: ReturnType<typeof setTimeout> | null = null;
  const letGo = () => { timer = null; if (held) { const h = held; held = ""; seen += h.length; o.emit(h); } };
  function feed(d: string): void {
    if (armed && now() > until) { armed = false; if (timer) { clearTimeout(timer); timer = null; } if (held) { d = held + d; held = ""; } }
    if (!armed) { o.emit(d); return; }
    if (timer) { clearTimeout(timer); timer = null; }
    const s = held + d; held = "";
    const m = DA1.exec(s);
    if (m && seen + m.index < limit) {
      armed = false;
      try { o.write(DA1_REPLY); } catch {}
      const rest = s.slice(0, m.index) + s.slice(m.index + m[0].length);
      if (rest) o.emit(rest);
      return;
    }
    seen += s.length;
    if (seen >= limit) { armed = false; o.emit(s); return; }
    const p = PART.exec(s);
    if (p) { held = p[0]; seen -= held.length; if (p.index) o.emit(s.slice(0, p.index)); timer = setTimeout(letGo, holdMs); return; }
    o.emit(s);
  }
  /** the PTY ended: stop the hold timer; what was held is let go, or dropped (drop: the terminal runs another process by now, whose stream it must not get) */
  function close(drop = false): void { if (timer) clearTimeout(timer); if (drop) held = ""; letGo(); armed = false; }
  return { feed, close, get armed() { return armed; } };
}
