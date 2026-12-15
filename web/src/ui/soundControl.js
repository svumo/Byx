// Settings › Notifications › Sound: an optional chime in this window when a chat finishes (lib/doneSound.js). Kept per device in localStorage, off by default.
// The same on Byx Desktop and in the web console. Turning it on and the test button start audio (primeAudio) inside the click, which browsers keep silent until the page has had one.
// The rows are made once and only changed afterwards (the sub-switch is added and removed), so the switch that was pressed keeps the keyboard focus.
import { h } from "../lib/dom.js";
import { switchEl, card, item } from "../components.js";
import { byxText } from "../lib/brand.js";
import { sharedSoundPrefs } from "../lib/doneSound.js";
import { playChime, primeAudio, releaseAudio } from "../lib/chime.js";

export function createSoundControl() {
  const prefs = sharedSoundPrefs();
  const el = h("div", { class: "grp snd-wrap" });
  const mainSw = switchEl({ checked: prefs.get().on, label: "Play a sound when a chat finishes", onChange: (v) => { prefs.set({ on: v }); if (v) primeAudio(); } });
  const subSw = switchEl({ checked: prefs.get().alsoViewed, label: "Also for the chat I'm viewing", onChange: (v) => { prefs.set({ alsoViewed: v }); } });
  const rowMain = item("Play a sound when a chat finishes", "Also plays when a chat needs you or fails.", mainSw);
  const rowSub = item("Also for the chat I'm viewing", "Normally a chat you are looking at stays quiet.", subSw);
  const rowTest = h("div", { class: "li snd-test" }, h("button", { class: "btn", type: "button", onClick: async () => {
    primeAudio(); await playChime();
    if (!prefs.get().on) setTimeout(releaseAudio, 600);      // the setting is off: the test left nothing running
  } }, "Play test sound"));
  const list = card([rowMain, rowTest], { list: true });
  /** Shows the stored setting (it may have been changed in another tab): the switches, and the sub-switch only while the first is on. */
  function sync(p) {
    mainSw.setAttribute("aria-checked", String(p.on)); subSw.setAttribute("aria-checked", String(p.alsoViewed));
    if (p.on && !rowSub.parentNode) rowMain.after(rowSub);
    else if (!p.on && rowSub.parentNode) rowSub.remove();
  }
  el.replaceChildren(h("h3", null, "Sound"), h("p", { class: "d" }, byxText("Plays on this device only, in the open Byx window.")), list);
  sync(prefs.get());
  prefs.subscribe(sync);
  return { el };
}
