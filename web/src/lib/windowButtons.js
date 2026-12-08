// Which side of Byx Desktop's title bar the three window buttons sit on (ui/titleBar.js; Settings > This app). Kept in this window's storage.
// Default: left on macOS, where the system puts them, right everywhere else (build choice).
const KEY = "byx.v2.windowButtons";
const bus = new EventTarget();      // this window only: the title bar listens, Settings changes it

/** @param {any} [nav] @returns {"left" | "right"} */
export function defaultSide(nav = globalThis.navigator) {
  const p = String((nav && ((nav.userAgentData && nav.userAgentData.platform) || nav.platform || nav.userAgent)) || "");
  return /mac/i.test(p) ? "left" : "right";
}

/** @returns {"left" | "right"} */
export function buttonSide() {
  let v = null;
  try { v = globalThis.localStorage && localStorage.getItem(KEY); } catch { /* storage off */ }
  return v === "left" || v === "right" ? v : defaultSide();
}

/** @param {"left" | "right"} side */
export function setButtonSide(side) {
  if (side !== "left" && side !== "right") return;
  try { localStorage.setItem(KEY, side); } catch { /* storage off: it still changes for this session */ }
  bus.dispatchEvent(new Event("change"));
}

/** @param {(side: "left" | "right") => void} fn @returns {() => void} */
export function onButtonSide(fn) {
  const f = () => fn(buttonSide());
  bus.addEventListener("change", f);
  return () => bus.removeEventListener("change", f);
}
