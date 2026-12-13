// Made-up Linked Servers for building the Server switching UI before pairing and the Linked Server connection exist (M4). Turned on only by the dev flag
// (lib/machines.js MOCK_KEY) with the setting on, in Byx Desktop. The same three machines as the prototype: Studio (connected, sync on, ssh host gpu-box),
// Build box (offline, sync on without images, 3 records waiting, ssh host ci-runner) and Pi lab (connected, sync off). Chats of one project (app, homelab)
// run on several of them. Nothing here touches the network; no timers run unless an event below is called.
//
// Events for trying the states by hand: the provider's sim object, also on window.__byxMockServers while the mock is on (needs(), drop(), back(), offline(), revoke()).

const MIN = 60 * 1000, HOUR = 60 * MIN;

/** @param {number} now */
function initial(now) {
  return [
    { id: "studio", name: "Studio", baseUrl: "https://studio.example.ts.net", status: "connected", level: 1, minLevel: 1, version: "1.4.0", lastSeen: now,
      sync: { on: true, images: true, waiting: 0, records: 14, lastAt: now - 2 * MIN }, sshHosts: ["gpu-box"],
      chats: [
        { id: "t1", name: "Fix the flaky upload test", cwd: "~/src/app", project: "app", status: "running", lastAt: now, started: now - HOUR, account: "main" },
        { id: "t2", name: "Migrate the backup script", cwd: "~/src/homelab", project: "homelab", status: "needs_you", lastAt: now - 6 * MIN, started: now - 2 * HOUR, account: "main" },
        { id: "t3", name: "Nightly link checker", cwd: "~/src/website", project: "website", status: "idle", lastAt: now - 3 * HOUR, started: now - 5 * HOUR, account: "spare" },
      ] },
    { id: "build", name: "Build box", baseUrl: "https://build.example.ts.net", status: "offline", level: 1, minLevel: 1, version: "1.3.2", lastSeen: now - 2 * HOUR,
      sync: { on: true, images: false, waiting: 3, records: 9, lastAt: now - 2 * HOUR }, sshHosts: ["ci-runner"],
      chats: [
        { id: "t1", name: "Release build 1.4", cwd: "~/src/app", project: "app", status: "running", lastAt: now - 2 * HOUR, started: now - 3 * HOUR, account: "main" },
        { id: "t4", name: "Bench the installer size", cwd: "~/src/app", project: "app", status: "idle", lastAt: now - 24 * HOUR, started: now - 26 * HOUR, account: "main" },
      ] },
    { id: "pi", name: "Pi lab", baseUrl: "https://pi.example.ts.net", status: "connected", level: 1, minLevel: 1, version: "1.4.0", lastSeen: now,
      sync: { on: false, images: true, waiting: 0, records: 0, lastAt: 0 }, sshHosts: [],
      chats: [{ id: "t1", name: "Sensor logger tweaks", cwd: "~/src/homelab", project: "homelab", status: "idle", lastAt: now - 48 * HOUR, started: now - 50 * HOUR, account: "spare" }] },
  ];
}

/**
 * @param {{ now?: () => number, setTimer?: (fn: () => void, ms: number) => unknown, clearTimer?: (t: any) => void }} [o]
 * @returns {import("./machines.js").MachineProvider & { sim: Record<string, () => void> }}
 */
export function createMockProvider({ now = () => Date.now(), setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (t) => clearTimeout(t) } = {}) {
  let ms = initial(now());
  /** @type {((list: unknown[]) => void) | null} */ let push = null;
  /** @type {unknown[]} */ const timers = [];
  const send = () => { if (push) push(JSON.parse(JSON.stringify(ms))); };
  const at = (/** @type {string} */ id) => ms.find((m) => m.id === id);
  const later = (/** @type {() => void} */ fn, /** @type {number} */ wait) => { const t = setTimer(() => { const i = timers.indexOf(t); if (i >= 0) timers.splice(i, 1); fn(); }, wait); timers.push(t); };
  const back = (/** @type {any} */ m) => { m.status = "connected"; m.lastSeen = now(); if (m.sync.on) { m.sync.records += m.sync.waiting; m.sync.waiting = 0; m.sync.lastAt = now(); } };
  const sim = {
    /** Studio's running chat stops to ask something. */
    needs() { const m = at("studio"), c = m && m.chats.find((x) => x.id === "t1"); if (m && c && m.status === "connected") { c.status = "needs_you"; c.lastAt = now(); send(); } },
    /** Studio's connection drops (reconnecting). */
    drop() { const m = at("studio"); if (m) { m.status = "reconnecting"; send(); } },
    /** Studio and Build box come back. */
    back() { for (const id of ["studio", "build"]) { const m = at(id); if (m) back(m); } send(); },
    /** Build box goes offline. */
    offline() { const m = at("build"); if (m) { m.status = "offline"; m.lastSeen = now(); send(); } },
    /** Pi lab revokes this computer. */
    revoke() { const m = at("pi"); if (m) { m.status = "revoked"; send(); } },
  };
  return {
    sim,
    start(p) { push = p; send(); },
    stop() { push = null; for (const t of timers.splice(0)) clearTimer(t); },
    retry(id) {
      const m = at(id); if (!m || m.status === "connected" || m.status === "revoked") return;
      m.status = "reconnecting"; send();
      later(() => { const x = at(id); if (x && x.status === "reconnecting") { back(x); send(); } }, 1600);
    },
    saveTree(/** @type {string} */ id, /** @type {string[]} */ entries) { const m = /** @type {any} */ (at(id)); if (!m) return Promise.resolve(false); m.tree = entries; send(); return Promise.resolve(true); },      // Fleet's tree, kept on the made-up Server for this visit
    setSync(id, on) { const m = at(id); if (!m) return; m.sync.on = on; if (on && m.status === "connected") m.sync.lastAt = now(); send(); },
    setImages(id, on) { const m = at(id); if (!m) return; m.sync.images = on; send(); },
  };
}
