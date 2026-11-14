// Claude Code hook for pi-web terminals. Claude runs this on SessionStart / UserPromptSubmit / Stop / Notification ...
// and pipes the event as JSON on stdin; we append it as one line to the events file given as argv[2]. pi-web tails that file.
// No network, no secrets: the only thing it can do is append a line to a file inside pi-web's own data folder.
const fs = require("fs");
let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (d) => { if (buf.length < 4 << 20) buf += d; });
process.stdin.on("end", () => {
  let j; try { j = JSON.parse(buf); } catch { j = { hook_event_name: "Unparsed", raw: buf.slice(0, 2000) }; }
  try { fs.appendFileSync(process.argv[2], JSON.stringify({ t: Date.now(), ...j }) + "\n"); } catch {}
  process.exit(0);
});
setTimeout(() => process.exit(0), 8000).unref();   // never hold Claude up
