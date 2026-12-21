// Light / dark / system theme. Pure, so it is tested without a browser (test/v2-theme.test.js).
// The choice is kept in localStorage (first paint, before the server answers) and on the server (POST /api/v2/settings {theme}, so a phone and a
// desktop match): the same two-step as the accent colour.
export const THEMES = ["dark", "light", "system"];
export const LABELS = { dark: "Dark", light: "Light", system: "System" };
// The browser chrome (address bar, status bar under an iPhone's notch, PWA title bar) colour: --bg1 of each palette in tokens.css, the colour of the bars at the
// top of every screen (the phone tabs, the chat header). With --bg0 the iPhone blended two colours under the notch and the top of the page looked blurred.
export const CHROME = { dark: "#121317", light: "#fbfaf7" };
const KEY = "byx.v2.theme";

export const normalize = (v) => (typeof v === "string" && THEMES.includes(v) ? v : "dark");
/** "system" follows the OS; an explicit choice never does. -> "dark" | "light" */
export const resolve = (pref, prefersDark) => { const p = normalize(pref); return p === "system" ? (prefersDark ? "dark" : "light") : p; };

export function load(storage) { try { return normalize(storage.getItem(KEY)); } catch { return "dark"; } }
export function save(storage, pref) { try { storage.setItem(KEY, normalize(pref)); } catch { /* private mode: the choice just won't persist */ } }

/** Sets data-theme (always the resolved theme: the stylesheet needs no "system" case in script) and the theme-color meta. -> the resolved theme */
export function apply(root, pref, prefersDark, meta) {
  const t = resolve(pref, prefersDark);
  root.setAttribute("data-theme", t);
  if (meta) meta.content = CHROME[t];
  return t;
}

/** First paint: apply the stored theme to the document. Called at the top of main.js, before anything renders. -> the preference */
export function applyStoredTheme(doc = document, win = window, storage = win.localStorage) {
  const pref = load(storage), mq = win.matchMedia ? win.matchMedia("(prefers-color-scheme: dark)") : null;
  apply(doc.documentElement, pref, mq ? mq.matches : true, doc.querySelector('meta[name="theme-color"]'));
  return pref;
}
/** Re-applies whenever the OS theme flips, for people on "system". `get` returns the current preference. Returns an unsubscribe. */
export function followSystem(get, onChange, win = window, doc = document) {
  if (!win.matchMedia) return () => {};
  const mq = win.matchMedia("(prefers-color-scheme: dark)"), fn = () => { if (get() === "system") onChange(apply(doc.documentElement, "system", mq.matches, doc.querySelector('meta[name="theme-color"]'))); };
  mq.addEventListener("change", fn);
  return () => mq.removeEventListener("change", fn);
}
