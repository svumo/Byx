// "Browse…" next to a folder path. Byx Desktop opens the system's own folder dialog (the shell's pick_folder command). A Server's console in a browser has no
// dialog for the Server's disk, so it opens the folder sheet (ui/folderPicker.js): projects, folders recent chats ran in, and a box for any path.
// onPick(path) is called only with a folder: cancelled does nothing. The server checks the path like a typed one.
import { button } from "../components.js";
import { hasShell, pickFolder } from "../lib/shell.js";
import { openFolderPicker } from "./folderPicker.js";

let asking = false;      // one system dialog at a time

/** known(): { projects, recent } for the sheet, asked when it opens. */
export function browseButton({ onPick, onError = () => {}, known = () => ({}), disabled = false }) {
  return button("Browse…", { disabled, onClick: () => {
    if (!hasShell()) { openFolderPicker({ ...known(), title: "Choose a folder", noDefault: true, onPick }); return; }
    if (asking) return;
    asking = true;
    pickFolder().then((p) => { asking = false; if (p) onPick(p); }, () => { asking = false; onError("Could not open the folder window. Type the path instead."); });
  } });
}
