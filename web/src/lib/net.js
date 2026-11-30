// Where a chat's requests and sockets go: one shape for this computer's engine and for a Linked Server, so a chat on a Server runs through the very same views
// (ui/termView.js and its parts, the Terminal tab, the Files tab, the composer's uploads) as a chat here, only with another net.
//   localNet                 this computer's engine (lib/transport.js and lib/socket.js: the page's own origin on a Server, the engine's base URL in Byx Desktop)
//   lib/linkedServers.js remoteNet(...)   a Linked Server, through the paired device's access token and one-time socket tickets
//   proxyNet(get)            a net that asks get() for the real one on every call (a view that moves between Servers keeps one object)
// A net: { remote, request(path, init), getJson(path), postJson(path, body), upload(path, body, opts), openSocket(path, ready, failed) -> cancel, mediaSrc(path, set, opts),
//          getCsrf(), setCsrf(t), refreshCsrf() }
import { request, openSocket, mediaSrc, upload } from "./transport.js";
import { getJson, postJson, getCsrf, setCsrf, refreshCsrf } from "./socket.js";

/** @typedef {{ remote: boolean, request: typeof request, getJson: (path: string) => Promise<any>, postJson: (path: string, body: unknown) => Promise<any>, upload: typeof upload, openSocket: typeof openSocket, mediaSrc: typeof mediaSrc, getCsrf: () => string, setCsrf: (t: unknown) => void, refreshCsrf: () => Promise<unknown> }} Net */

/** @type {Net} */
export const localNet = Object.freeze({ remote: false, request, getJson, postJson, upload, openSocket, mediaSrc, getCsrf, setCsrf, refreshCsrf });

/** A net that forwards every call to get() (null: refused like a dropped connection). @param {() => Net | null} get @returns {Net} */
export function proxyNet(get) {
  const no = () => Promise.reject(new Error("not connected"));
  return {
    get remote() { const n = get(); return n ? n.remote : true; },
    request: (p, i) => { const n = get(); return n ? n.request(p, i) : no(); },
    getJson: (p) => { const n = get(); return n ? n.getJson(p) : Promise.resolve(null); },
    postJson: (p, b) => { const n = get(); return n ? n.postJson(p, b) : Promise.resolve({ ok: false, error: "not connected" }); },
    upload: (p, b, o) => { const n = get(); return n ? n.upload(p, b, o) : { done: Promise.resolve({ status: 0, json: null }), abort: () => {} }; },
    openSocket: (p, ready, failed) => { const n = get(); if (n) return n.openSocket(p, ready, failed); setTimeout(failed, 0); return () => {}; },
    mediaSrc: (p, set, o) => { const n = get(); if (n) n.mediaSrc(p, set, o); },
    getCsrf: () => { const n = get(); return n ? n.getCsrf() : ""; },
    setCsrf: (t) => { const n = get(); if (n) n.setCsrf(t); },
    refreshCsrf: () => { const n = get(); return n ? n.refreshCsrf() : Promise.resolve(""); },
  };
}
