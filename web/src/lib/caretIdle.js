// Byx Desktop (B14): a text caret blinking in a focused box (New chat's composer) keeps the window repainting about twice a second, about 3.7% CPU
// with nothing happening. After CARET_IDLE_MS with no key, click or focus change, the page gets the class "caret-idle", and shell.css stops the blink
// (caret-animation: manual: the caret stays on screen, it just stops blinking). Any key, click or focus change takes the class off again. Webviews that
// do not know caret-animation ignore it and blink as before.
export const CARET_IDLE_MS = 5000;
export const CARET_IDLE_CLASS = "caret-idle";
const WAKE = ["keydown", "pointerdown", "input", "focusin"];

/** Starts the idle watch on doc; returns the remover. win supplies the timers (tests pass fakes). */
export function caretIdle(doc = globalThis.document, win = globalThis, ms = CARET_IDLE_MS) {
  const root = doc.documentElement;
  let timer = 0;
  const idle = () => { timer = 0; root.classList.add(CARET_IDLE_CLASS); };
  const wake = () => {
    if (root.classList.contains(CARET_IDLE_CLASS)) root.classList.remove(CARET_IDLE_CLASS);
    if (timer) win.clearTimeout(timer);
    timer = win.setTimeout(idle, ms);
  };
  for (const ev of WAKE) doc.addEventListener(ev, wake, true);
  wake();
  return () => {
    for (const ev of WAKE) doc.removeEventListener(ev, wake, true);
    if (timer) win.clearTimeout(timer);
    timer = 0; root.classList.remove(CARET_IDLE_CLASS);
  };
}
