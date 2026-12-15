// Settings › Notifications › Sound: an optional chime in this window when a chat finishes (lib/doneSound.js). Kept per device in localStorage, off by default.
// The same on Byx Desktop and in the web console. The test button also wakes audio, which browsers keep silent until the page has had a click.
import { h } from "../lib/dom.js";
import { switchEl, card, item } from "../components.js";
import { byxText } from "../lib/brand.js";
import { readSoundPrefs, writeSoundPrefs } from "../lib/doneSound.js";
import { playChime, unlockAudio } from "../lib/chime.js";

export function createSoundControl() {
  const el = h("div", { class: "grp snd-wrap" });
  function draw() {
    const p = readSoundPrefs();
    const rows = [item("Play a sound when a chat finishes", byxText("Plays on this device only, in the open Byx window."), switchEl({ checked: p.on, label: "Play a sound when a chat finishes", onChange: (v) => { writeSoundPrefs(undefined, { ...readSoundPrefs(), on: v }); draw(); } }))];
    if (p.on) rows.push(item("Also for the chat I'm viewing", "Normally a chat you are looking at stays quiet.", switchEl({ checked: p.alsoViewed, label: "Also for the chat I'm viewing", onChange: (v) => { writeSoundPrefs(undefined, { ...readSoundPrefs(), alsoViewed: v }); draw(); } })));
    rows.push(item("Test", null, h("button", { class: "btn", type: "button", onClick: () => { unlockAudio(document); playChime(); } }, "Play test sound")));
    el.replaceChildren(h("h3", null, "Sound"), card(rows, { list: true }));
  }
  draw();
  return { el };
}
