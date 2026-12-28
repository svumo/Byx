// On a phone the on-screen keyboard covers the bottom of the page, and iOS Safari does not shrink 100dvh for it, so the dock and the terminal's last row end up
// under the keyboard. The visual viewport is the part that is really visible; shell.css places .app exactly on it (899 px and below):
//   --vvh  its height
//   --vvt  how far down the page it starts. iOS slides the page up to show the field that is typed in, before the app has become shorter; the whole app then sat
//          above the screen, with an empty gap over the keyboard. The page is put back to its top, and where iOS keeps it slid, the app moves along.
//   .kb-open on the root while the keyboard is up: the room for the home bar is not needed then (composer.css, chat.css), and a long message takes less of the screen (composer.js).
//          Some iPhones shrink the window itself (innerHeight) for the keyboard, so on a touch screen with a text field focused it is also up when much less shows than
//          the most that has shown at this width. Turning the phone keeps it up.
// Wide windows, and browsers without visualViewport, never get any of these, so 100dvh stays in charge there.
// Pinch zoom shrinks visualViewport.height and moves it too, so while the page is zoomed the last values stay.
const KEYBOARD = 120;      // px: less than any on-screen keyboard, more than a browser's own bars
const AGAIN = [60, 250, 600];      // ms after a field gets or loses the focus: iOS moves the page during the keyboard's animation, and its last move may come without an event

/** Start following the visual viewport; onKeyboard() runs when .kb-open comes or goes, and when the room over an open keyboard changes; returns stop(), which removes the properties and every listener. */
export function startViewportHeight(win, root, onKeyboard = () => {}) {
  const mq = win.matchMedia ? win.matchMedia("(max-width: 899px)") : null;
  const vv = win.visualViewport;
  if (!mq || !vv) return () => {};
  let on = false, timers = [], kb = false, had = 0, wide = 0, turned = 0;
  const most = new Map();      // width -> the most height that has shown at it: each way the phone is held has its own
  const coarse = win.matchMedia("(pointer: coarse)");
  const typing = () => { const a = win.document && win.document.activeElement; return !!(a && (a.isContentEditable || /^(TEXTAREA|INPUT)$/.test(a.tagName || ""))); };
  const covered = () => {      // px of the screen the keyboard has taken
    const w = Math.round(vv.width || 0), own = (win.innerHeight || 0) - vv.height;
    if (w !== wide) { turned = kb && !most.has(w) ? vv.height : 0; wide = w; }      // turned with the keyboard up to a width not seen without it: still up, until much more shows or the field is left
    const top = Math.max(most.get(w) || 0, win.innerHeight || 0, vv.height); most.set(w, top);
    if (!(coarse && coarse.matches && typing())) { turned = 0; return own; }
    if (turned) turned = Math.min(turned, vv.height);      // the first look after a turn may come before the keyboard is back
    if (turned && top - turned > KEYBOARD) turned = 0;
    return turned ? KEYBOARD + 1 : Math.max(own, top - vv.height);
  };
  const keyboard = (v, room = 0) => {      // told again when the room over an open keyboard changes: the message box's limit follows it
    if (v === kb && (!v || room === had)) return;
    had = room; if (v !== kb) root.classList.toggle("kb-open", v);
    kb = v; onKeyboard();
  };
  const top = () => Math.max(0, Math.round(vv.pageTop != null ? vv.pageTop : (win.scrollY || 0) + (vv.offsetTop || 0)));
  const set = () => {
    if (Math.abs((vv.scale || 1) - 1) > 0.02) return;
    root.style.setProperty("--vvh", Math.round(vv.height) + "px");
    keyboard(covered() > KEYBOARD, Math.round(vv.height));
    if (top() > 0 && win.scrollTo) win.scrollTo(0, 0);
    root.style.setProperty("--vvt", top() + "px");
  };
  const later = () => { for (const t of timers) win.clearTimeout(t); timers = AGAIN.map((ms) => win.setTimeout(set, ms)); };
  const clear = () => { root.style.removeProperty("--vvh"); root.style.removeProperty("--vvt"); keyboard(false); };
  const follow = (add) => {
    const f = add ? "addEventListener" : "removeEventListener";
    vv[f]("resize", set); vv[f]("scroll", set);
    if (win[f]) { win[f]("scroll", set); win[f]("focusin", later); win[f]("focusout", later); }
    if (!add) { for (const t of timers) win.clearTimeout(t); timers = []; }
  };
  const sync = () => {
    if (mq.matches !== on) { on = mq.matches; follow(on); }
    if (on) set(); else clear();
  };
  sync();
  if (mq.addEventListener) mq.addEventListener("change", sync);
  return () => {
    if (mq.removeEventListener) mq.removeEventListener("change", sync);
    if (on) { on = false; follow(false); }
    clear();
  };
}
