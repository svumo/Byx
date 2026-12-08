// One message, serialised once however many sockets it goes to. A terminal's output frame goes to every browser that has the terminal open, and a bridge update to every
// subscriber, as the same object: the first send stringifies it and the rest reuse the string. The cache lives until the end of the current task (a microtask clears it),
// so an object changed and sent again later is serialised afresh.
//   const { wire } = require("./src/lib/wire.ts");      ws.send(wire(o))
// Every message is masked on the way (Library > Credentials, credential-mask.js): a value Byx loaded for a chat goes out as "[credential <name>]".
import MASK from "../../server/credential-mask.js";
let cache: WeakMap<object, string> | null = null;

export function wire(o: unknown): string {
  if (!o || typeof o !== "object") return MASK.mask(JSON.stringify(o));
  if (!cache) { cache = new WeakMap(); queueMicrotask(() => { cache = null; }); }
  let s = cache.get(o); if (s === undefined) { s = MASK.mask(JSON.stringify(o)); cache.set(o, s); }
  return s;
}
