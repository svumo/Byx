// The Accounts section of Settings: every Claude account on this machine (sign-in, login, 5-hour and 7-day usage, re-sign-in), moved here from the Fleet page.
// One persistent element; app.js calls update(st) on every store change.
import { h, clear } from "../lib/dom.js";
import { meter, button, staleBadge } from "../components.js";
import { ago, updatedText, usageStatus } from "../lib/usageView.js";
import { refreshUsage } from "../lib/usageRefresh.js";
import { accountColor } from "../lib/group.js";
import { accountList, accountKind } from "../lib/accounts.js";
import { getJson } from "../lib/socket.js";
import { copilotFacts, glmFacts } from "../lib/providerView.js";
import { accountRows } from "../lib/fleet.js";
import { sharedReauth } from "./reauth.js";
import { untilText } from "./fleet.js";
import { createProviders } from "./providers.js";

const letter = (id) => h("span", { class: "abadge", style: { color: accountColor(id), background: "color-mix(in srgb, " + accountColor(id) + " 20%, transparent)" }, title: id || "account unknown" }, (id || "?")[0]);

export function createAccounts({ getState, refreshTerms, onProvidersChanged = () => {} }) {
  // The cards are redrawn on every store change (cardsEl); the providers form below them is one persistent element, so what is being typed in it is never thrown away.
  const content = h("div", { class: "acc-wrap" }), cardsEl = h("div"), providers = createProviders({ onChanged: onProvidersChanged });
  content.append(cardsEl, providers.el);
  let last = null, prov = null, provAt = 0, provBusy = false;
  const render = () => { if (last) drawAccounts(last); };
  // GitHub Copilot and Z.ai (glm) have no usage poller: the server asks each provider (v2/provider-usage.js, cached a minute). Asked when this section is shown, then at most once a minute.
  async function loadProv(force) {
    if (provBusy || (!force && Date.now() - provAt < 60000)) return;
    provBusy = true; provAt = Date.now();
    const r = await getJson("/api/v2/providers" + (force ? "?refresh=1" : ""));
    provBusy = false; if (r && r.ok) prov = r.accounts || {}; render();
  }
  // ---- re-auth: one implementation (ui/reauth.js) shared with the terminal chat.
  const reauth = sharedReauth({ getState, refreshTerms, render });
  const reauthBlock = (st, acct) => reauth.block(st, acct);


  function drawAccounts(st) {
    clear(cardsEl);
    const rows = accountRows(st.terms, st);
    const bar = h("div", { class: "acc-bar" },
      button(st.usageBusy ? "Refreshing" : "Refresh", { icon: "refresh", disabled: !!st.usageBusy, title: "Ask every account for its usage now (at most once every 15 seconds)", onClick: () => { refreshUsage(); loadProv(true); } }),
      h("span", { class: "acc-bar-t", role: "status" }, st.usageNote || (st.usageAt ? "Last polled " + ago(st.usageAt) + ". The numbers also refresh by themselves about once a minute." : "Waiting for the first poll.")));
    if (!rows.length) { cardsEl.append(bar, h("div", { class: "empty" }, h("b", null, "No account information yet"), h("p", null, "Sign-in status comes from the Claude Code terminal support; usage comes from the usage poller."))); return; }
    // Every card has the same rows in the same order (header, Login, Login expires, 5-hour, 7-day, footer), with a dash where a number is missing, so a row of cards lines up.
    const na = (t) => h("span", { class: "acc-na" }, t || "no data");
    const limit = (label, d) => h("div", { class: "acc-u" }, h("span", null, label), d ? meter(d.pct) : na(), h("b", null, d ? d.pct + "%" : ""), h("small", null, d && d.reset ? untilText(d.reset) : ""));
    const kv = (k, v) => h("div", { class: "kv" }, h("span", null, k), v ? h("b", null, v) : h("b", { class: "acc-dash" }, "—"));
    const cards = rows.map((r) => {
      if (accountKind(r.id) === "glm") return glmCard(r);
      // The server's usage row decides when it has one (working numbers from the API prove the login is fine); the terminal's `claude auth status` decides when there is no row.
      const u = r.usage, row = u && u.row, stat = usageStatus(row), signedOut = row ? stat.level === "signedout" : r.loggedIn === false;
      const signed = r.loggedIn === true || (row && !signedOut) ? "Signed in" : "Sign-in status unknown";
      const five = u && u.pct != null && u.win !== "7d" ? { pct: u.pct, reset: u.resetAt } : null;
      const seven = u && u.pct != null && u.win === "7d" ? { pct: u.pct, reset: u.resetAt } : u && u.pct7d != null ? { pct: u.pct7d, reset: u.resetAt7d } : null;
      const foot = stat.level === "stale" ? "Stale: " + (stat.reason || "these numbers may be out of date") : row ? updatedText(row) : "No usage numbers yet";
      return h("div", { class: "acc-card" + (signedOut ? " acc-card--signedout" : stat.level !== "ok" ? " acc-card--" + stat.level : "") },
        h("div", { class: "acc-h" }, letter(r.id), h("b", null, r.id), h("span", { class: "grow" }), signedOut ? (staleBadge(row) || h("span", { class: "ubadge ubadge--signedout" }, "Signed out")) : staleBadge(row), signedOut ? null : h("span", { class: "st " + (r.loggedIn === true || row ? "st--running" : "st--idle") }, signed)),
        signedOut ? h("div", { class: "fd-note fd-note--err" }, h("b", null, "Signed out"), h("span", null, String((row && row.error) || "Not signed in on this machine.").replace(/^Signed out:?\s*/i, "")), reauthBlock(st, r.id)) : null,
        kv("Login", r.email), kv("Login expires", r.expiresAt ? new Date(r.expiresAt).toLocaleDateString() : ""),
        limit("5-hour limit", five), limit("7-day limit", seven),
        r.error ? h("div", { class: "fd-note fd-note--err" }, h("span", null, String(r.error).slice(0, 200))) : null,
        h("div", { class: "acc-foot" + (stat.level !== "ok" ? " acc-foot--warn" : "") }, foot));
    });
    // Z.ai (glm): an API key, so no email and no expiry; the plan and the limits come from Z.ai itself.
    function glmCard(r) {
      const f = glmFacts(prov && prov[r.id]), keyOk = prov && prov[r.id] && prov[r.id].ok;
      return h("div", { class: "acc-card" + (f.error ? " acc-card--stale" : "") },
        h("div", { class: "acc-h" }, letter(r.id), h("b", null, r.id), h("span", { class: "grow" }), h("span", { class: "st " + (keyOk ? "st--running" : "st--idle") }, keyOk ? "Key works" : f.error ? "Key problem" : "Checking")),
        f.error ? h("div", { class: "fd-note fd-note--err" }, h("span", null, f.error)) : null,
        kv("Login", f.login), kv("Login expires", "Never (API key)"), kv("Plan", f.plan),
        ...(f.limits.length ? f.limits.map((l) => limit(l.label, { pct: l.pct, reset: l.reset })) : [limit("5-hour limit", null), limit("Weekly limit", null)]),
        kv("Search and reader calls", f.tools),
        h("div", { class: "acc-foot" }, "Z.ai reports these limits for the key this server uses; a key has no email behind it."));
    }
    // GitHub Copilot CLI (only when the server's account table has one): no login query exists for it, so the status comes from its chats; the plan and credits come from GitHub (v2/provider-usage.js).
    for (const acct of accountList().filter((x) => x.kind === "copilot")) {
      const chats = ((st.terms && st.terms.terminals) || []).filter((t) => t.account === acct.id), live = chats.filter((t) => t.live).length;
      const out = chats.some((t) => t.needsLogin), worked = chats.some((t) => (t.turns || 0) > 0), cf = copilotFacts(prov && prov[acct.id]);
      cards.push(h("div", { class: "acc-card" + (out ? " acc-card--signedout" : "") },
        h("div", { class: "acc-h" }, letter(acct.id), h("b", null, acct.id), h("span", { class: "grow" }), out ? h("span", { class: "ubadge ubadge--signedout" }, "Signed out") : h("span", { class: "st " + (worked || cf.login ? "st--running" : "st--idle") }, worked || cf.login ? "Signed in" : "Sign-in status unknown")),
        out ? h("div", { class: "fd-note fd-note--err" }, h("b", null, "Signed out"), h("span", null, "Run copilot login in a terminal on this machine (or /login in a Copilot chat).")) : null,
        cf.error ? h("div", { class: "fd-note fd-note--err" }, h("span", null, cf.error)) : null,
        kv("Login", cf.login || "GitHub Copilot CLI"), kv("Plan", cf.plan), kv("Chats", chats.length ? chats.length + " · " + live + " live" : "none yet"),
        kv("Models", "Auto, Sonnet 5.5, Opus 5.5"),
        cf.credits ? limit("Credits used", cf.credits) : cf.unlimited ? kv("Premium credits", "Unlimited") : kv("Premium credits", ""),
        cf.credits && cf.credits.text ? kv("Credits left", cf.credits.text) : null,
        h("div", { class: "acc-foot" }, "Uses the login on this machine. The credits are GitHub's, for its signed-in account.")));
    }
    cardsEl.append(bar, h("div", { class: "acc-grid" }, ...cards));
  }


  // While you type the sign-in code a redraw would throw the cursor away: keep the section as it is until the field loses focus.
  const typing = () => { const el = document.activeElement; return !!el && el.tagName === "INPUT" && content.contains(el); };
  return { el: content, update(st) { last = st; loadProv(false); providers.update(); if (typing()) return; render(); } };
}
