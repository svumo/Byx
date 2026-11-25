#!/usr/bin/env node
"use strict";
// The console end to end in headless Chromium against a running test instance (scripts/stress/run.js start + login): every destination at each width, with the
// console errors, failed requests, horizontal overflow and a screenshot per step.
//   node scripts/stress/ui.js --out <folder> [--chat <terminal id to open>] [--widths 390,1280] [--new-chat 1] [--root <dir>]
// Writes <out>/<width>-<step>.png and <out>/ui.json.
const fs = require("fs"), path = require("path");
const { launch, sleep } = require("./browser.js");
const argv = process.argv.slice(2), opt = {}; for (let i = 0; i < argv.length; i += 2) opt[argv[i].replace(/^--/, "")] = argv[i + 1];
const ROOT = path.resolve(opt.root || path.join(__dirname, "..", "..", ".."));
const ses = JSON.parse(fs.readFileSync(path.join(ROOT, "inst", "session.json"), "utf8"));
const base = "http://127.0.0.1:" + ses.port, out = path.resolve(opt.out || path.join(ROOT, "out", "ui")); fs.mkdirSync(out, { recursive: true });
const widths = String(opt.widths || "390,1280").split(",").map(Number);

// What each step reads back from the page: counts of the parts that should be there, and what sticks out of the viewport.
const CHECK = String.raw`(() => {
  const vw = innerWidth, q = (s) => document.querySelectorAll(s).length;
  const wide = []; for (const el of document.querySelectorAll("body *")) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.right > vw + 1 && getComputedStyle(el).position !== "fixed") { const s = el.tagName.toLowerCase() + (el.className && typeof el.className === "string" ? "." + el.className.trim().split(/\s+/).join(".") : ""); if (!wide.includes(s)) wide.push(s); if (wide.length > 6) break; } }
  const small = []; if (vw < 500) for (const el of document.querySelectorAll("button, a[href], [role=button], input, select, summary")) { const r = el.getBoundingClientRect(); if (r.width > 0 && r.height > 0 && (r.height < 44 && r.width < 44) && r.bottom > 0 && r.top < innerHeight) { small.push((el.getAttribute("aria-label") || el.textContent || el.tagName).trim().slice(0, 30)); if (small.length > 8) break; } }
  return { hash: location.hash, title: document.title, overflowX: document.documentElement.scrollWidth - vw, wide, smallTaps: small,
    srow: q(".srow"), items: q(".row.u") + q(".row.a") + q("details.tools") + q("details.tthink"), userItems: q(".row.u"), asstItems: q(".row.a"), tools: q("details.tools"),
    mmRows: q(".mm-row"), trows: q(".trow"), empty: [...document.querySelectorAll(".empty-note, .mm-empty, .empty")].map((e) => e.textContent.trim().slice(0, 80)).slice(0, 3),
    text: (document.querySelector("main") || document.body).innerText.replace(/\s+/g, " ").slice(0, 300) };
})()`;

(async () => {
  const B = await launch({ port: Number(opt.cdp || 9334), kind: "stress-ui", base: path.join(ROOT, "chrome") });
  const res = [];
  try {
    for (const w of widths) {
      const pg = await B.page({ base, cookie: ses.cookie, width: w, height: w < 500 ? 844 : 900, mobile: w < 500 });
      await pg.load("#/sessions"); await sleep(1500);
      const steps = [["sessions", "#/sessions"], ["fleet", "#/fleet"]];
      if (opt.chat) steps.push(["chat", "#/sessions/" + opt.chat]);
      steps.push(["earlier", "#/earlier"], ["memory", "#/memory"], ["library", "#/library"], ["settings", "#/settings"], ["security", "#/security"], ["new", "#/new"]);
      for (const [name, hash] of steps) {
        const e0 = pg.errors.length, b0 = pg.bad.length;
        await pg.goto(hash, name === "chat" ? 5000 : 2500);
        if (name === "memory") { await pg.eval("(() => { const r = document.querySelector('.mm-row'); if (r) r.click(); return !!r; })()"); await sleep(1500); }
        if (name === "sessions" && w < 500) { await pg.eval("(() => { const b = document.querySelector('[aria-label*=enu], .tb-menu, button.menu, [aria-label*=idebar]'); if (b) b.click(); return !!b; })()"); await sleep(1200); }
        const c = await pg.eval(CHECK);
        await pg.shot(path.join(out, w + "-" + name + ".png"));
        res.push({ width: w, step: name, ...c, errors: pg.errors.slice(e0), failed: pg.bad.slice(b0) });
      }
      if (opt["new-chat"] === "1") {
        const e0 = pg.errors.length;
        await pg.goto("#/new", 2500);
        const typed = await pg.eval("(() => { const t = document.querySelector('textarea'); if (!t) return false; t.focus(); return true; })()");
        if (typed) { await pg.send("Input.insertText", { text: "stress: a new chat from the browser" }); await sleep(300); for (const type of ["keyDown", "keyUp"]) await pg.send("Input.dispatchKeyEvent", { type, key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, nativeVirtualKeyCode: 13, ...(type === "keyDown" ? { text: "\r" } : {}) }); }
        await sleep(6000);
        const c = await pg.eval(CHECK);
        await pg.shot(path.join(out, w + "-new-sent.png"));
        res.push({ width: w, step: "new-sent", typed, ...c, errors: pg.errors.slice(e0), failed: pg.bad.slice(0) });
        opt["new-chat"] = "0";      // one new chat is enough
      }
      await pg.close();
    }
  } finally { await B.close(); }
  fs.writeFileSync(path.join(out, "ui.json"), JSON.stringify(res, null, 1));
  console.log(JSON.stringify(res.map((r) => ({ w: r.width, step: r.step, hash: r.hash, ox: r.overflowX, wide: r.wide.slice(0, 3), small: r.smallTaps.length, srow: r.srow, items: r.items, mm: r.mmRows, trows: r.trows, empty: r.empty, err: r.errors.length, failed: r.failed.length }))));
})().catch((e) => { console.error(e && e.stack || e); process.exit(1); });
