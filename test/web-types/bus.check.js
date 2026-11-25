// Type checks for the page's message bus (web/src/lib/bus.js), run by npm run typecheck (tsconfig.web.json). Never executed or bundled.
// Each @ts-expect-error line must stay an error: if the bus stopped taking its types from src/protocol.ts, tsc would report the unused directive.
import { createBus } from "../../web/src/lib/bus.js";
const bus = createBus();

// A protocol message type: the handler and emit both get ServerMessageOf<K>.
bus.on("v2_term_status", /** @param {import("../../src/protocol.ts").ServerMessageOf<"v2_term_status">} m */ (m) => { void m.summary; });
bus.emit("v2_term_items", { type: "v2_term_items", id: "t1", upserts: [], stats: { title: null } });
bus.on("v2_term_snapshot", (m) => {
  void m.items.length;
  // @ts-expect-error an unannotated handler is typed too: a field the message does not have is an error
  void m.nope;
});
// @ts-expect-error a handler that wants something else is refused
bus.on("v2_term_status", /** @param {number} m */ (m) => { void m; });
// @ts-expect-error emit checks the message against its type
bus.emit("v2_term_status", { type: "v2_term_status", id: 1 });
// @ts-expect-error the message's own type must match the one it is emitted under
bus.emit("v2_term_status", { type: "v2_term_items", id: "t1", upserts: [], stats: { title: null } });

// A type the protocol does not name is untyped, so the page can use the bus for its own events.
bus.on("page_only_event", (m) => { void m; });
bus.emit("page_only_event", 42);
