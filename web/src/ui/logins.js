// Settings › Accounts (spec 6.9, concept #prefs setSec=accounts): the logins of Claude Code, GitHub Copilot and OpenAI Codex. An account is a name for the folder one tool keeps its login in; a chat started on it
// runs under that login and stays on it. Adding one makes its folder (~/.claude-<name>) and lists it in New chat; the tool folders already on this computer are offered under
// "Found on this computer" and added as they are. Signing in is done in the tool itself: "Sign in" opens a terminal already running the tool's own sign-in command in that
// account's folder. Each row shows the email (or user name) its folder is signed in to, read from the tool's own settings file on the engine's machine, and warns when two
// profiles hold the same login. No token or password is ever read, copied or sent. Server side: v2/account-store.js. Everything the server sends goes in as text.
import { h, clear, put } from "../lib/dom.js";
import { button, armedButton, segmented, card, item, acct } from "../components.js";
import { getJson, postJson } from "../lib/socket.js";
import { loadAccounts, modelKind } from "../lib/accounts.js";
import { byxText } from "../lib/brand.js";
import { signInWait, deferWhile, TOOLS, toolOf, toolName, SOURCE, signInSteps, addIssue, addBody, signInMessage, signInHash, identityText, notSignedIn, sameAsText, routeText, adoptBody, startsWithText, newFolderHint, splitAccounts, installCommand, notInstalledText, CHROME_URL, CHROME_BUTTON, CHROME_HINT, CHROME_FAILED, CHROME_CHANGED, canFindChrome, chromeLines, CHROME_PROFILE_URL, CHROME_DESKTOP_ONLY, chromeResultText, chromeFailText, CHROME_NOT_SAVED, CHROME_NOT_FORGOTTEN, suggestProfile, chromeProfileText, chromeSignInText, takesChrome } from "../lib/loginsData.js";
import { isReduced, readOnlyLine, moreFoundLine } from "../lib/readOnlyView.js";

const URL_ = "/api/v2/logins";

/** ws, bus: the console's socket and event bus (to open the sign-in chat). nav(hash): go to a screen. onChanged(): the account table was reloaded. */
export function createLogins({ ws = null, bus = null, nav = (hash) => { location.hash = hash; }, onChanged = () => {} } = {}) {
  let data = null, form = null, note = "", noteBad = false, busy = false, loadedAt = 0, fresh = null, renaming = null, renameText = "";
  // one sign-in is waited for at a time; an answer that never comes (a dropped connection) gives the buttons back after 20 s
  const wait = signInWait({ onTimeout: () => say("No answer from the server. Try again.", true) });
  // Find Chrome browsers: the answers live only here, and go when an account is added, removed or signed in again. round: an answer for accounts that changed meanwhile is dropped.
  let chrome = null, checking = false, chromeProblem = "", round = 0;
  const forgetChrome = () => { chrome = null; chromeProblem = ""; round++; };
  async function findChrome() {
    if (checking) return;
    const pressed = document.activeElement === findBtn;
    forgetChrome(); const mine = round; checking = true; showChrome();
    const r = await postJson(CHROME_URL, {}); checking = false;
    if (mine !== round) chromeProblem = CHROME_CHANGED;
    else if (r && r.ok && Array.isArray(r.accounts)) chrome = new Map(r.accounts.map((a) => [a.id, a]));
    else chromeProblem = CHROME_FAILED;
    showChrome();
    // a disabled button loses the focus: it gets it back, unless the focus went somewhere else meanwhile
    const at = document.activeElement;
    if (pressed && (!at || at === document.body || at === findBtn)) findBtn.focus({ preventScroll: true });
  }
  // The button, the answers and the problem line, changed in place at the press and at the answer: a redraw would take the focus and the cursor from a name being typed.
  let findBtn = null, findBox = null;
  const rowTexts = new Map();      // account id -> the text part of its row
  function showChrome() {
    findBtn.textContent = checking ? "Checking..." : CHROME_BUTTON; findBtn.disabled = checking;
    if (checking) findBtn.setAttribute("aria-busy", "true"); else findBtn.removeAttribute("aria-busy");      // a spinner (settings.css): a cold start of claude can take over 10 s
    for (const old of findBox.querySelectorAll(".prov-note")) old.remove();
    if (chromeProblem) findBox.append(h("div", { class: "prov-note prov-note--bad", role: "status" }, ...byxText(chromeProblem)));
    for (const [id, text] of rowTexts) {
      for (const old of text.querySelectorAll(".lg-chrome-line")) old.remove();
      put(text, chromeLines(chrome && chrome.get(id)).map((line) => h("small", { class: "lg-who lg-chrome-line" }, ...byxText(line))));
    }
  }
  // Set up Chrome / Open Chrome, per account: { profiles (the open picker), chosen, note, busy }. Changed in place too, for the same reason.
  const setups = new Map(), setupBoxes = new Map();      // account id -> state; account id -> its box in the row
  const setupOf = (id) => { if (!setups.has(id)) setups.set(id, { profiles: null, chosen: "", note: "", busy: false }); return setups.get(id); };
  // What was found or opened belongs to the accounts as they were: all of it goes when they change, and an answer from before is dropped (setupRound).
  let setupRound = 0;
  function forgetAccounts() { forgetChrome(); setups.clear(); setupRound++; if (findBtn) showChrome(); for (const id of setupBoxes.keys()) paintSetup(id); }
  // A press disables the buttons and builds the box again, so the focus falls to the page body. When the answer is in it goes to the first of `to` that is there
  // ("radio": the checked or first profile), unless the person moved on.
  const inBox = (id) => { const box = setupBoxes.get(id), at = document.activeElement; return !!(box && at && box.contains(at)); };
  function refocus(id, had, ...to) {
    const box = setupBoxes.get(id), at = document.activeElement;
    if (!had || !box || (at && at !== document.body && !box.contains(at))) return;
    const find = (label) => {
      if (label !== "radio") return [...box.querySelectorAll("button")].find((b) => b.textContent === label);
      const radios = [...box.querySelectorAll("input")];
      return radios.find((r) => r.checked) || radios[0];
    };
    const next = to.map(find).find(Boolean); if (next) next.focus({ preventScroll: true });
  }
  async function chromeCall(id, body) {
    const s = setupOf(id), mine = setupRound; s.busy = true; s.note = body.op === "open" && !body.target ? "Opening Chrome and checking..." : ""; paintSetup(id);
    const r = await postJson(CHROME_PROFILE_URL, { ...body, id }); s.busy = false;
    if (mine === setupRound) return r || { ok: false, lost: true };
    loadedAt = 0; if (el.isConnected) reload.ask();      // the call may still have saved something
    return null;
  }
  const rowOf = (id) => ((data && data.accounts) || []).find((a) => a.id === id);
  async function pickProfile(id, from) {
    const had = inBox(id), r = await chromeCall(id, { op: "list" }); if (!r) return refocus(id, had, "Open Chrome", "Set up Chrome");
    const s = setupOf(id), a = rowOf(id);
    if (r.ok && r.code === "ok" && r.profiles.length) { s.profiles = r.profiles; s.chosen = suggestProfile(r.profiles, a && a.who); }
    else s.note = r.ok ? chromeResultText(r.code === "ok" ? "no_chrome" : r.code) : chromeFailText(r, chromeResultText("unreadable"));
    paintSetup(id); refocus(id, had, "radio", from);
  }
  async function saveProfile(id) {
    const had = inBox(id), r = await chromeCall(id, { op: "save", folder: setupOf(id).chosen }); if (!r) return refocus(id, had, "Open Chrome", "Set up Chrome");
    const s = setupOf(id), a = rowOf(id);
    if (r.ok) { s.profiles = null; if (a) a.chromeProfile = r.name; }
    else s.note = chromeFailText(r, CHROME_NOT_SAVED);
    paintSetup(id); refocus(id, had, r.ok ? "Open Chrome" : "radio");
  }
  function cancelPick(id) {
    const had = inBox(id), s = setupOf(id); s.profiles = null; s.note = "";
    paintSetup(id); refocus(id, had, "Change", "Set up Chrome");
  }
  async function forgetProfile(id) {
    const had = inBox(id), r = await chromeCall(id, { op: "forget" }); if (!r) return refocus(id, had, "Open Chrome", "Set up Chrome");
    const s = setupOf(id), a = rowOf(id);
    if (r.ok) { s.profiles = null; if (a) delete a.chromeProfile; } else s.note = chromeFailText(r, CHROME_NOT_FORGOTTEN);
    paintSetup(id); refocus(id, had, r.ok ? "Set up Chrome" : "Forget");
  }
  async function openChrome(id, target, from) {
    const had = inBox(id), r = await chromeCall(id, target ? { op: "open", target } : { op: "open" }); if (!r) return refocus(id, had, from, "Set up Chrome");
    const s = setupOf(id), a = rowOf(id);
    s.note = r.ok ? chromeResultText(r.code) : chromeFailText(r, chromeResultText("failed"));
    // sign-in steps only when the sign-in page did open, or a sign-in is asked for (then that is said first)
    if (a && r.ok && (r.code === "signin" || (target === "signin" && r.code === "opened"))) s.note = (r.code === "signin" ? s.note + " " : "") + chromeSignInText(a);
    paintSetup(id); refocus(id, had, from);
  }
  function paintSetup(id) {
    const box = setupBoxes.get(id), a = rowOf(id); if (!box || !a) return;
    const s = setupOf(id), at = document.activeElement, had = at && box.contains(at) ? at.textContent : "";
    const btn = (label, onClick, extra = {}) => button(label, { variant: "ghost", disabled: s.busy, ...extra, onClick });
    clear(box);
    if (a.chromeProfile) box.append(h("small", { class: "lg-who" }, "Chrome profile: " + a.chromeProfile));
    if (s.profiles) {
      const use = btn("Use this profile", () => saveProfile(id), { variant: "primary", disabled: s.busy || !s.chosen });
      box.append(h("div", { class: "lg-picks", role: "radiogroup", "aria-label": "Chrome profile for " + a.label }, ...s.profiles.map((p) => {
        const radio = h("input", { type: "radio", name: "lg-chrome-" + id, value: p.folder });
        radio.checked = p.folder === s.chosen;
        radio.addEventListener("change", () => { s.chosen = p.folder; use.disabled = false; });
        return h("label", { class: "lg-pick" }, radio, h("span", null, chromeProfileText(p)));
      })), h("div", { class: "lg-cp-btns" }, use, btn("Cancel", () => cancelPick(id))));
    } else if (a.chromeProfile) {
      box.append(h("div", { class: "lg-cp-btns" },
        btn("Open Chrome", () => openChrome(id, "", "Open Chrome"), { variant: "primary" }), btn("Change", () => pickProfile(id, "Change")), btn("Forget", () => forgetProfile(id)),
        btn("Get the extension", () => openChrome(id, "extension", "Get the extension")), btn("Open sign-in page", () => openChrome(id, "signin", "Open sign-in page"))));
    } else box.append(h("div", { class: "lg-cp-btns" }, btn("Set up Chrome", () => pickProfile(id, "Set up Chrome"), { variant: undefined })));
    if (s.note) box.append(h("small", { class: "lg-who lg-cp-note", role: "status" }, ...byxText(s.note)));
    if (had) { const again = [...box.querySelectorAll("button")].find((b) => b.textContent === had); if (again) again.focus({ preventScroll: true }); }
  }
  const names = new Map();      // a found folder -> the name typed for it before Add
  // a reload asked for by another page's change waits while a rename box or the add form is open (it would be rebuilt mid-typing), and runs when they close
  const reload = deferWhile(() => !!renaming || !!form || busy, () => { loadedAt = 0; load(true); });
  const el = h("div", { class: "grp lg" });
  // A double click's second press lands on whatever the first one put there (Open Chrome where Use this profile was, Sign in again once a row got shorter, a profile
  // nobody chose): nothing on this list takes it. Enter and Space count 0, and a text box still selects its word (that is the mouse going down, not the click).
  el.addEventListener("click", (e) => { if (e.detail > 1) { e.stopPropagation(); e.preventDefault(); } }, true);

  async function load(force) {
    if (busy || (!force && data && Date.now() - loadedAt < 15000)) return;
    const r = await getJson(URL_); loadedAt = Date.now();
    // an account signed in as someone else, moved, removed or added since the last look
    const who = (d) => JSON.stringify((d.accounts || []).map((a) => [a.id, a.kind, a.folder, a.who, a.org, a.signedIn]));
    if (r && r.ok) { const changed = !!data && who(data) !== who(r); data = r; if (changed) forgetAccounts(); } else if (!data) data = { accounts: [], tools: {}, failed: true };
    draw();
  }
  const say = (t, bad) => { note = t; noteBad = !!bad; draw(); };
  async function after(r, okText) {
    if (r && r.ok) { data = { ...data, accounts: r.accounts || data.accounts, found: r.found || data.found }; await loadAccounts().catch(() => {}); onChanged(); return true; }
    say((r && r.error) || "That did not work.", true); return false;
  }

  async function add() {
    const issue = addIssue(form, data.accounts); if (issue) { say(issue, true); return; }
    busy = true; say("Adding…"); const r = await postJson(URL_, addBody(form)); busy = false;
    if (await after(r)) { forgetAccounts(); fresh = { ...r.account, shared: r.shared }; form = null; note = ""; draw(); } 
  }
  // A folder found on this computer becomes an account as it is (nothing in it is touched); the list is read again so it leaves "Found".
  async function adopt(f) {
    busy = true; say("Adding " + f.name + "…"); const r = await postJson(URL_, adoptBody(f, names.get(f.folder))); busy = false;
    if (await after(r)) { forgetAccounts(); names.delete(f.folder); loadedAt = 0; await load(true); say("Added " + ((r.account && r.account.label) || f.label) + ". " + (r.account && (r.account.signedIn || r.account.ownAccess) ? identityText(r.account) + "." : "Sign in to use it.")); }
  }
  async function rename(a, text) {
    const label = String(text || "").trim(); renaming = null;
    if (!label || label === a.label) { draw(); return; }
    busy = true; const r = await postJson(URL_, { op: "rename", id: a.id, label }); busy = false; if (await after(r)) say("Renamed."); 
  }
  async function remove(a) {
    busy = true; const r = await postJson(URL_, { op: "remove", id: a.id }); busy = false;
    if (await after(r)) { forgetAccounts(); if (fresh && fresh.id === a.id) fresh = null; say("Removed " + a.label + ". Its folder and the login in it were left alone, so adding the same name again brings the login back."); }
  }

  // Open a sign-in terminal for the account (the tool's own sign-in command in its folder), at its Terminal tab.
  function signIn(a) {
    if (!ws || !bus) { say("Not connected to the server. Try again in a moment.", true); return; }
    const rid = wait.begin(a.id);
    forgetAccounts();
    say("Starting the sign-in for " + a.label + "…");
    if (!ws.send(signInMessage({ id: a.id, kind: modelKind(a.id) || a.kind, label: a.label, rid }))) { wait.cancel(); say("Not connected to the server. Try again in a moment.", true); }
  }
  if (bus) {
    bus.on("v2_term_created", (m) => { if (!m || !wait.take(m.rid)) return; const id = m.terminal && m.terminal.id; loadedAt = 0; if (id) { note = ""; nav(signInHash(id)); } else say("The server did not say which terminal it opened.", true); });
    bus.on("v2_term_error", (m) => { if (!m || !wait.take(m.rid)) return; say(m.error || "Could not start the sign-in.", true); });
    bus.on("v2_accounts_changed", () => { forgetAccounts(); loadedAt = 0; if (el.isConnected) reload.ask(); });      // an account signed in, or the table changed on another page: Sign in / Sign in again follow
  }

  const field = (label, input, hint) => h("label", { class: "prov-f" }, h("span", null, label), input, hint ? h("small", null, hint) : null);
  const badge = (a) => h("span", { class: "abadge", style: { color: a.color, background: "color-mix(in srgb, " + a.color + " 20%, transparent)" } }, (a.label || a.id)[0]);

  function drawForm() {
    const tool = toolOf(form.kind), found = ((data.tools || {})[form.kind] || {}).found !== false;
    const name = h("input", { class: "field", type: "text", name: "lg-name", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false", maxlength: "40", placeholder: "Work", "aria-label": "Account name" });
    name.value = form.label; name.addEventListener("input", () => { form.label = name.value; });
    name.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); add(); } });
    const dir = h("input", { class: "field mono", type: "text", name: "lg-dir", autocomplete: "off", autocorrect: "off", autocapitalize: "off", spellcheck: "false", placeholder: "Leave empty to get a new folder" });
    dir.value = form.dir; dir.addEventListener("input", () => { form.dir = dir.value; });
    const adv = h("details", { class: "lg-adv" }, h("summary", null, "Use a folder I already have"),
      field("Login folder", dir, "The full path, for example D:\\claude-work. Only for a login you already signed in somewhere else."));
    adv.open = !!form.dir;
    return h("div", { class: "acc-card prov-form" },
      h("div", { class: "acc-h" }, h("b", null, "Add an account")),
      field("Which tool is it for?", segmented({ options: TOOLS.map((t) => ({ value: t.kind, label: t.name })), value: form.kind, onChange: (v) => { form.kind = v; draw(); } })),
      found ? null : h("div", { class: "prov-note prov-note--bad", role: "status" }, tool.full + " was not found on this PC. " + tool.install + " You can still add the account now."),
      field("Profile name", name, "Whatever tells it apart: Work, Personal, Max 20x. Shown in New chat and in the sidebar. A new, empty folder is made for it (" + newFolderHint(form.kind, form.label || "work") + "); no other account's folder is touched."),
      adv,
      h("div", { class: "prov-btns" }, h("span", { class: "grow" }), button("Cancel", { variant: "ghost", onClick: () => { form = null; note = ""; draw(); } }), button("Add account", { variant: "primary", onClick: add, disabled: busy })),
      note ? h("div", { class: "prov-note" + (noteBad ? " prov-note--bad" : ""), role: "status" }, note) : null);
  }

  function drawFresh() {
    const a = fresh; if (!a) return null;
    return h("div", { class: "acc-card lg-next", role: "status" },
      h("div", { class: "acc-h" }, badge(a), h("b", null, a.label + " is added. One more step: sign in."), h("span", { class: "grow" }), button("Not now", { variant: "ghost", onClick: () => { fresh = null; draw(); } })),
      h("p", { class: "set-p" }, ...byxText((a.signedIn ? "This folder is already signed in. " : "Byx made an empty folder for this " + toolName(a.kind) + " login (" + (a.folder || "its own folder") + "). ") + "Sign in once, in the tool itself, as the account you want for " + a.label + ", and the login stays in that folder. Byx never sees it.")),
      startsWithText(a.shared) ? h("p", { class: "set-p" }, startsWithText(a.shared)) : null,
      h("ol", { class: "lg-steps" }, ...signInSteps(a.kind, a.label).map((s) => h("li", null, s))),
      h("div", { class: "prov-btns" }, button("Sign in now", { variant: "primary", onClick: () => signIn(a), disabled: wait.busy() })));
  }

  // One row per account (concept: the account chip, the tool and its login folder in mono, Sign in again); Rename and Remove for the ones added here.
  function row(a) {
    const edit = renaming === a.id;
    const name = edit ? (() => { const i = h("input", { class: "field", type: "text", maxlength: "40", "aria-label": "New name" }); i.value = renameText; i.addEventListener("input", () => { renameText = i.value; }); i.addEventListener("keydown", (e) => { if (e.key === "Enter") rename(a, i.value); if (e.key === "Escape") { renaming = null; draw(); } }); setTimeout(() => i.focus(), 0); return i; })() : acct(a.label, a.color);
    // A routed folder (its settings.json sends Claude Code to Z.ai's GLM or another endpoint): named as that provider, with its models, and no Sign in (there is no Claude login to make)
    const who = identityText(a), same = sameAsText(a), via = routeText(a);
    const text = h("div", { class: "li-t" }, name, h("small", null, (via ? via.tool : a.kind === "claude" || !a.kind ? "Claude Code" : toolName(a.kind)) + " · ", h("span", { class: "mono" }, a.folder || "the tool's own folder"), a.source && SOURCE[a.source] ? " · " + SOURCE[a.source] : ""),
        who ? h("small", { class: "lg-who" + (notSignedIn(a) ? " lg-who--off" : "") }, who) : null,
        via && via.models ? h("small", { class: "lg-who" }, via.models) : null,
        same ? h("small", { class: "lg-same", role: "status" }, same) : null,
        a.installed === false ? h("small", { class: "lg-who lg-who--off" }, toolName(a.kind) + " is not installed on this computer: install it (its row below), then sign in.") : null);
    if (data.chromeSetup && takesChrome(a)) { const box = h("div", { class: "lg-cp" }); setupBoxes.set(a.id, box); text.append(box); paintSetup(a.id); }
    rowTexts.set(a.id, text);      // showChrome() adds what Find Chrome browsers found
    return h("div", { class: "li lg-row" + (same ? " lg-row--same" : "") }, text,
      h("div", { class: "lg-acts" },
        via ? null : a.installed === false ? null : button(a.signedIn === false ? "Sign in" : "Sign in again", { variant: notSignedIn(a) || same ? "primary" : undefined, onClick: () => signIn(a), disabled: wait.busy(), title: "Opens a terminal that runs this account's own sign-in, in its own folder" }),
        a.removable ? (edit ? button("Save name", { variant: "primary", onClick: (e) => rename(a, e.currentTarget.closest(".lg-row").querySelector("input").value) }) : button("Rename", { variant: "ghost", onClick: () => { renaming = a.id; renameText = a.label; draw(); } })) : null,
        a.removable ? armedButton({ label: "Remove", confirmLabel: "Remove it", onConfirm: () => remove(a) }) : null));
  }
  const openForm = (kind) => { form = { kind, label: "", dir: "" }; fresh = null; note = ""; draw(); };
  // Copilot and Codex have a row even before an account of theirs is added (concept): "Not added" with Add, which opens the form on that tool.
  const toolRow = (t) => item(t.name, "Not added yet", button("Add", { onClick: () => openForm(t.kind) }));
  // A tool whose CLI is not on this computer (the engine's lookup, tools[kind].found === false): "Not installed", its install command to copy, and Check again (the
  // engine looks again on every load, so no restart is needed once it is installed). No Sign in: it could only fail with "executable not found".
  async function copyCmd(text, btn) {
    try { await navigator.clipboard.writeText(text); btn.textContent = "Copied"; } catch { btn.textContent = "Select and copy it"; }
    setTimeout(() => { btn.textContent = "Copy"; }, 2000);
  }
  async function checkAgain() {
    say("Checking…"); loadedAt = 0; await load(true);
    await loadAccounts().catch(() => {}); onChanged();
    const still = splitAccounts(data.accounts, data.tools).missing;
    say(still.length ? "Still not found: " + still.map(toolName).join(" and ") + "." : "Found. You can sign in now.");
  }
  function missingRow(kind) {
    const cmd = installCommand(kind, data.os), t = toolOf(kind);
    const copy = h("button", { class: "btn sm", type: "button", "aria-label": "Copy the install command for " + t.full }, "Copy");
    copy.addEventListener("click", () => copyCmd(cmd, copy));
    return h("div", { class: "li lg-row lg-row--missing" },
      h("div", { class: "li-t" }, h("b", null, t.name), h("small", null, "Not installed"),
        h("small", null, notInstalledText(kind, data.os)),
        cmd ? h("span", { class: "lg-cmd" }, h("code", { class: "mono" }, cmd), copy) : null),
      h("div", { class: "lg-acts" }, button("Check again", { onClick: checkAgain, disabled: busy, title: "Looks for " + t.full + " on this computer again" })));
  }

  // A tool folder already on this computer that no account uses yet (~/.claude-<name> and the like): its name (editable), the login it holds, and Add.
  function foundRow(f) {
    const nm = h("input", { class: "field", type: "text", maxlength: "40", "aria-label": "Name for " + f.name });
    nm.value = names.has(f.folder) ? names.get(f.folder) : f.label;
    nm.addEventListener("input", () => names.set(f.folder, nm.value));
    nm.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); adopt(f); } });
    const who = identityText(f), via = routeText(f), same = !via && f.sameAs && f.sameAs.length ? "Same login as " + f.sameAs.map((x) => x.label || x.id).join(" and ") + ": adding it gives you that account twice." : "";
    return h("div", { class: "li lg-row" },
      h("div", { class: "li-t" }, nm, h("small", null, (via ? via.tool : toolName(f.kind)) + " · ", h("span", { class: "mono" }, f.folder)),
        who ? h("small", { class: "lg-who" + (notSignedIn(f) ? " lg-who--off" : "") }, who) : null,
        via && via.models ? h("small", { class: "lg-who" }, via.models) : null,
        same ? h("small", { class: "lg-same", role: "status" }, same) : null),
      h("div", { class: "lg-acts" }, button("Add", { variant: "primary", onClick: () => adopt(f), disabled: busy, title: "Adds this folder as an account, as it is: nothing in it is changed" })));
  }

  function draw() {
    clear(el);
    el.append(h("h3", null, "Accounts"),
      h("p", { class: "d" }, ...byxText("Each account is one login of Claude Code, GitHub Copilot or OpenAI Codex, kept in a folder of its own. A chat stays on the account it started on, and Byx never switches it to another. Byx never sees, stores or sends your login" + (isReduced(data) ? "." : ": to tell the accounts apart it shows the email each folder is signed in to, read on this machine from the tool's own settings file and kept nowhere."))));
    if (!data) { el.append(h("p", { class: "d" }, "Loading…")); return; }
    rowTexts.clear(); setupBoxes.clear();
    if (isReduced(data)) {      // names only, and nothing to press: the Server refuses every change from here
      const said = (a) => identityText(a) || (a.installed === false ? "Not installed" : ""), tool = (a) => (routeText(a) || { tool: toolName(a.kind) }).tool;
      el.append(h("p", { class: "d" }, readOnlyLine("login folders and emails are")), card(data.accounts.map((a) => item(acct(a.label, a.color), [tool(a), said(a), sameAsText(a) ? "Same login as another account here" : ""].filter(Boolean).join(" · "))), { list: true }));
      const more = moreFoundLine(data.counts && data.counts.found); if (more) el.append(h("p", { class: "d" }, more));
      return;
    }
    if (data.failed) el.append(h("p", { class: "prov-note prov-note--bad", role: "status" }, "Could not load the accounts from the server."));
    const split = splitAccounts(data.accounts, data.tools), kinds = new Set(data.accounts.map((a) => a.kind));
    const notAdded = TOOLS.filter((t) => t.kind !== "claude" && !kinds.has(t.kind) && !split.missing.includes(t.kind));
    if (split.rows.length || notAdded.length || split.missing.length) el.append(card([...split.rows.map(row), ...split.missing.map(missingRow), ...notAdded.map(toolRow)], { list: true }));
    if (data.chromeSetup === false && data.accounts.some(takesChrome)) el.append(h("p", { class: "d" }, ...byxText(CHROME_DESKTOP_ONLY)));
    findBtn = button(CHROME_BUTTON, { onClick: findChrome });
    findBox = h("div", { class: "lg-chrome" }, findBtn, h("small", null, CHROME_HINT));
    if (canFindChrome(data.accounts, data.tools)) el.append(findBox);
    showChrome();
    const found = Array.isArray(data.found) ? data.found : [];
    if (found.length) el.append(h("h4", { class: "lg-h4" }, "Found on this computer"),
      h("p", { class: "d" }, "Login folders of these tools that are already here and not added yet. Add one to use it as it is: nothing inside it is copied, moved or changed."),
      card(found.map(foundRow), { list: true }));
    const next = drawFresh(); if (next) el.append(next);
    if (form) el.append(drawForm());
    else {
      el.append(h("div", { class: "prov-btns" }, button("Add an account", { icon: "plus", variant: "primary", onClick: () => openForm("claude") })));
      if (note) el.append(h("div", { class: "prov-note" + (noteBad ? " prov-note--bad" : ""), role: "status" }, note));
    }
    reload.closed();
  }
  draw();
  return { el, update() { if (!renaming && !form) load(false); } };
}
