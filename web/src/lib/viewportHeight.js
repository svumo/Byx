// On a phone the on-screen keyboard covers the bottom of the page, and iOS Safari does not shrink 100dvh for it, so the dock and the terminal's last row end up
// under the keyboard. The visual viewport is the part that is really visible: --vvh on the root holds its height, and shell.css sizes .app from it (899 px and below).
// Wide windows, and browsers without visualViewport, never get the property, so 100dvh stays in charge there.

/** Start following the visual viewport; returns stop(), which removes the property and every listener. */
export function startViewportHeight(win, root) {
  const mq = win.matchMedia ? win.matchMedia("(max-width: 899px)") : null;
  const vv = win.visualViewport;
  if (!mq || !vv) return () => {};
  let on = false;
  const set = () => root.style.setProperty("--vvh", Math.round(vv.height) + "px");
  const sync = () => {
    if (mq.matches && !on) { on = true; vv.addEventListener("resize", set); vv.addEventListener("scroll", set); }
    if (!mq.matches && on) { on = false; vv.removeEventListener("resize", set); vv.removeEventListener("scroll", set); }
    if (on) set(); else root.style.removeProperty("--vvh");
  };
  sync();
  if (mq.addEventListener) mq.addEventListener("change", sync);
  return () => {
    if (mq.removeEventListener) mq.removeEventListener("change", sync);
    if (on) { on = false; vv.removeEventListener("resize", set); vv.removeEventListener("scroll", set); }
    root.style.removeProperty("--vvh");
  };
}
