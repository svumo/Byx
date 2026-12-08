// Settings › Notifications (spec 6.9, concept #prefs setSec=notify): turn web push on or off for this browser, send a test, choose what notifies. Uses lib/push.js
// (service worker /v2/sw.js at scope /, + the server's VAPID key) and the /api/v2/push/* routes; the page stays honest about what it
// cannot do (no HTTPS, permission blocked, push library missing on the server).
// Byx Desktop's engine has no Web Push (/api/v2/push/* is a 404 there): the app shows its own notifications. Its first row, "System notifications", is a real on/off
// switch kept in Settings (notify.system; off = the engine sends the app no notification at all, v2/push.js), the choices of what notifies below it. The OS's own
// permission is separate: the app cannot read it, so a note under the switch says where to allow Byx, with a button that opens that page (macOS, Windows).
import { h } from "../lib/dom.js";
import { switchEl, card, item, tag } from "../components.js";
import { postJson } from "../lib/socket.js";
import { request } from "../lib/transport.js";
import { pushSupported, enablePush, disablePush, currentRegistration } from "../lib/push.js";
import { pushView, pushError, notifyPrefsFor, NOTIFY_DEFAULTS, systemOn, systemNote, deskOs } from "../lib/pushView.js";
import { hasShell, openNotifySettings } from "../lib/shell.js";
import { byxText } from "../lib/brand.js";
import { featureOn } from "../lib/features.js";

async function facts() {
  const supported = pushSupported(), secure = typeof window !== "undefined" ? window.isSecureContext !== false : true;
  const permission = typeof Notification !== "undefined" ? Notification.permission : "default";
  let subscribed = false;
  if (supported) { try { const reg = await currentRegistration(); subscribed = !!(reg && (await reg.pushManager.getSubscription())); } catch { /* ignore */ } }
  let server = "unknown", prefs = null, devices = 0;
  try {
    const r = await request("/api/v2/push/status", { cache: "no-store" });
    if (r.status === 503) server = "unavailable";
    else if (r.status === 404) {      // Byx Desktop: the engine tells the app, which shows native notifications; the choices live in this login's settings
      server = "local";
      const s = await request("/api/v2/settings", { cache: "no-store" }).then((x) => (x.ok ? x.json() : null)).catch(() => null);
      prefs = { ...NOTIFY_DEFAULTS, ...((s && s.ok && s.settings && s.settings.notify) || {}) };
    }
    else if (r.ok) { const j = await r.json(); if (j && j.ok) { server = "ok"; prefs = j.prefs || null; devices = j.subscriptions || 0; } }
  } catch { /* leave unknown */ }
  return { supported, secure, permission, subscribed, server, prefs, devices };
}

/** getGate(): the private capability ctx (lib/features.js), for the choices about private-only features. */
export function createNotifyControl({ getGate = () => null } = {}) {
  const el = h("div", { class: "grp ntf-wrap" });
  let busy = false, msg = "", bad = false, f = null;

  async function act(fn) {
    if (busy) return; busy = true; msg = ""; bad = false; draw();
    try { await fn(); } finally { busy = false; await refresh(true); }
  }
  async function enable() { await act(async () => { const r = await enablePush(); if (!r.ok) { msg = pushError(r); bad = true; } else msg = "Notifications are on for this browser."; }); }
  async function disable() { await act(async () => { const r = await disablePush(); if (!r.ok) { msg = "Could not turn them off: " + (r.error || "unknown error"); bad = true; } else msg = "Notifications are off for this browser."; }); }
  async function test() {
    await act(async () => {
      const r = await postJson("/api/v2/push/test", {});
      if (!r || !r.ok) { msg = "The test failed: " + ((r && r.error) || "the server did not answer"); bad = true; }
      else if (!r.sent) { msg = "The server had nothing to send to" + (r.failed ? " (" + r.failed + " failed)" : "") + ". Turn notifications off and on again on this device."; bad = true; }
      else { msg = "Sent to " + r.sent + " device" + (r.sent > 1 ? "s" : "") + (r.failed ? ", " + r.failed + " failed" : "") + ". It should arrive in a moment."; }
    });
  }
  async function setPref(key, v) {
    const r = await postJson("/api/v2/settings", { notify: { [key]: v } });
    if (r && r.ok) { if (f && f.prefs) f.prefs[key] = v; msg = ""; } else { msg = "Could not save that: " + ((r && r.error) || "the server did not answer"); bad = true; }
    draw();
  }
  async function openOsSettings() {
    try { await openNotifySettings(); } catch { msg = "Could not open the system's notification settings. Open them yourself and allow this app there."; bad = true; draw(); }
  }

  function draw() {
    el.replaceChildren(h("h3", null, "Notifications"));
    if (!f) { el.append(h("p", { class: "d" }, "Checking this browser…")); return; }
    const v = pushView(f), local = v.state === "local", sysOn = local && systemOn(f.prefs), on = v.state === "on" || sysOn;
    // The first row: this device. Web console: Web push for this browser, a switch where it can be turned on or off. Byx Desktop: the app's own notifications, a
    // switch of their own (notify.system in Settings), on until the person turns it off; the note under it says the OS has its own say and where to change that.
    const ctl = local ? switchEl({ checked: sysOn, label: "System notifications", onChange: (x) => setPref("system", x) })
      : (v.canEnable || v.canDisable) ? switchEl({ checked: v.state === "on", label: "Push to this browser", onChange: (x) => (x ? enable() : disable()) }) : tag(v.state === "off" ? "Off" : "Not available");
    if (busy && !local && ctl.setAttribute) ctl.setAttribute("disabled", "");
    const rows = [item(local ? "System notifications" : "Push to this browser", v.text, ctl)];
    if (local) {
      const n = systemNote(deskOs());
      const text = byxText((sysOn ? "Byx shows a notification when a chat needs you and its window is not in front." : "Byx shows no notifications on this computer while this is off.") + " Whether they appear is also up to the system: if none arrive, allow Byx in " + n.where + ".");
      rows.push(item("Allowed by the system", text, n.canOpen && hasShell() ? h("button", { class: "btn", type: "button", onClick: openOsSettings }, "Open notification settings") : null));
    }
    if (on && f.prefs) for (const p of notifyPrefsFor((g) => featureOn(g, getGate()))) rows.push(item(p.label, p.hint, switchEl({ checked: !!f.prefs[p.key], label: p.label, onChange: (x) => setPref(p.key, x) })));
    if (v.canTest) rows.push(item("Send a test", "To every browser and phone that has notifications on.", h("button", { class: "btn", type: "button", disabled: busy, onClick: test }, "Send test")));
    el.append(card(rows, { list: true }));
    if (msg) el.append(h("div", { class: "ntf-msg" + (bad ? " err" : ""), role: "status" }, msg));
    el.append(h("p", { class: "d" }, f.server === "local" ? "Notifications never contain what Claude wrote: only that something needs you, and where." : "Notifications never contain what Claude wrote: only that something needs you, and where. Each browser and phone is turned on separately."));
  }
  async function refresh(keepMsg) { if (!keepMsg) { msg = ""; bad = false; } f = await facts(); draw(); }
  draw();
  return { el, refresh };
}
