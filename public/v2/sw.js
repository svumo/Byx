// Byx v2 service worker: web push and notification clicks only. No caching, no fetch handler (the server sends no-store on purpose).
// Served at /v2/sw.js but registered with scope / (server.js sends Service-Worker-Allowed: / for this one file), because the console lives at /.
// The payload is { title, body, url, tag, kind } and never holds transcript text.
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));

self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { title: "Byx", body: e.data ? String(e.data.text()).slice(0, 200) : "" }; }
  const title = String(d.title || "Byx").slice(0, 100);
  e.waitUntil(self.registration.showNotification(title, {
    body: String(d.body || "").slice(0, 200),
    tag: d.tag ? String(d.tag) : undefined,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    data: { url: typeof d.url === "string" && d.url.startsWith("/v2/") ? d.url : "/v2/", kind: d.kind || "" },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = (e.notification.data && e.notification.data.url) || "/v2/";
  e.waitUntil((async () => {
    const all = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of all) {
      const p = new URL(c.url).pathname;
      if (p === "/" || p.startsWith("/v2/")) {   // the console lives at / ; /v2/ redirects there, but a window opened before that is still ours
        // navigate() can fail (the window is not controlled by this worker, or is mid-load). Then ask the page to move itself; app.js
        // listens for this message and follows only same-origin links that carry a #/ route.
        let moved = false;
        try { if ("navigate" in c) { await c.navigate(url); moved = true; } } catch { /* fall through to the message */ }
        if (!moved) { try { c.postMessage({ type: "byx:navigate", url }); } catch { /* the window is gone */ } }
        try { return await c.focus(); } catch { break; }   // focus() is refused for a window that closed meanwhile: open a new one below
      }
    }
    return self.clients.openWindow(url);
  })());
});
