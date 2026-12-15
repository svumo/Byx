// Settings › Notifications › Sound: an optional chime in this window when a chat finishes (lib/doneSound.js). Kept per device in localStorage, off by default.
// The same on Byx Desktop and in the web console. Turning it on and the test button start audio (primeAudio) inside the click, which browsers keep silent until the page has had one.
import { h } from "../lib/dom.js";
import { switchEl, card, item } from "../components.js";
import { byxText } from "../lib/brand.js";
import { readSoundPrefs, writeSoundPrefs } from "../lib/doneSound.js";
import { playChime, primeAudio } from "../lib/chime.js";

export function createSoundControl() {
  const el = h("div", { class: "grp snd-wrap" });
  function draw() {
    const p = readSoundPrefs();
    const rows = [item("Play a sound when a chat finishes", "Also plays when a chat needs you or fails.", switchEl({ checked: p.on, label: "Play a sound when a chat finishes", onChange: (v) => { writeSoundPrefs(undefined, { ...readSoundPrefs(), on: v }); if (v) primeAudio(); draw(); } }))];
    if (p.on) rows.push(item("Also for the chat I'm viewing", "Normally a chat you are looking at stays quiet.", switchEl({ checked: p.alsoViewed, label: "Also for the chat I'm viewing", onChange: (v) => { writeSoundPrefs(undefined, { ...readSoundPrefs(), alsoViewed: v }); draw(); } })));
    rows.push(h("div", { class: "li snd-test" }, h("button", { class: "btn", type: "button", onClick: () => { primeAudio(); playChime(); } }, "Play test sound")));
    el.replaceChildren(h("h3", null, "Sound"), h("p", { class: "d" }, byxText("Plays on this device only, in the open Byx window.")), card(rows, { list: true }));
  }
  draw();
  return { el };
}
