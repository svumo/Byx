// Byx Desktop's third-party notices (spec 11, M3; docs/COMPLIANCE.md: bundled parts listed): writes desktop/THIRD_PARTY_NOTICES.md, which the installer
// bundles (tauri.conf.json bundle.resources). desktop/scripts/assemble.js runs it on the build host for every build (it needs cargo metadata and the
// downloaded crates, which a build host has), so the file always matches the lock files it is built from. The output is not committed (desktop/.gitignore):
// it carries every package's copyright lines and licence texts as they ship, and those name third-party authors.
//   node scripts/release/notices.js --cargo-metadata <file> [--npm-root <dir>] [--node-license <file>] [--out <file>]
//     --cargo-metadata  the output of `cargo metadata --format-version 1 --locked` run in desktop/src-tauri; each crate's licence files are read from
//                       the folder its manifest_path names
//     --npm-root        a folder whose node_modules holds the engine's production packages (default: the repo; assemble.js passes desktop/engine-dist)
//     --node-license    Node.js's LICENSE file for the bundled version (default: next to the node running this, as the official tarball has it)
//   node scripts/release/notices.js --check [--out <file>]   checks a generated file against both lock files
// Nothing here reaches the network. The output holds no local path: only package names, versions, licence names, repository links and licence texts.
"use strict";
const fs = require("fs"), path = require("path"), crypto = require("crypto");

const repo = path.resolve(__dirname, "..", "..");
const OUT = path.join(repo, "desktop", "THIRD_PARTY_NOTICES.md");
const LOCK = path.join(repo, "package-lock.json");
const CARGO_LOCK = path.join(repo, "desktop", "src-tauri", "Cargo.lock");
/** Code-point order, the same on every machine (localeCompare depends on the ICU data node was built with). */
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The engine's production npm packages from a v2/v3 package-lock (dev ones left out; optional per-OS builds kept, since each OS bundles its own). */
function npmPackages(lock) {
  const out = [];
  for (const [key, v] of Object.entries((lock && lock.packages) || {})) {
    if (!key || v.dev || v.link) continue;
    const name = key.replace(/^.*node_modules\//, "");
    out.push({ name, version: String(v.version || ""), license: String(v.license || "UNKNOWN"), os: Array.isArray(v.os) ? v.os.slice() : null, dir: key });
  }
  return out.sort((a, b) => cmp(a.name, b.name) || cmp(a.version, b.version));
}

/** Every crate in a Cargo.lock, [{ name, version, source }] (the shell itself has no source and is left out). */
function cratesFromLock(text) {
  const out = [];
  for (const block of String(text).split(/\n(?=\[\[package\]\])/)) {
    const name = /^name = "([^"]+)"/m.exec(block), version = /^version = "([^"]+)"/m.exec(block), source = /^source = "([^"]+)"/m.exec(block);
    if (name && version && source) out.push({ name: name[1], version: version[1], source: source[1] });
  }
  return out.sort((a, b) => cmp(a.name, b.name) || cmp(a.version, b.version));
}

/** Which licence a licence file's text is, by its wording (null: not one of these; its text is then printed as it is). */
function licenceIdOfText(text) {
  const t = String(text).replace(/\s+/g, " ");
  if (/Apache License,? Version 2\.0/i.test(t) && /TERMS AND CONDITIONS FOR USE/i.test(t)) return "Apache-2.0";
  if (/Mozilla Public License,? (Version|v\.?) ?2\.0/i.test(t)) return "MPL-2.0";
  if (/UNICODE LICENSE V3|UNICODE, INC\. LICENSE AGREEMENT/i.test(t)) return "Unicode-3.0";
  if (/Boost Software License - Version 1\.0/i.test(t)) return "BSL-1.0";
  if (/This is free and unencumbered software released into the public domain/i.test(t)) return "Unlicense";
  if (/CC0 1\.0 Universal/i.test(t)) return "CC0-1.0";
  if (/Permission is hereby granted, free of charge, to any person obtaining a copy/i.test(t)) return "MIT";
  if (/Redistribution and use in source and binary forms/i.test(t)) return /Neither the name|names of (its|the) contributors/i.test(t) ? "BSD-3-Clause" : "BSD-2-Clause";
  if (/Permission to use, copy, modify, and\/or distribute this software for any purpose with or without fee/i.test(t)) return /above copyright notice and this permission notice appear/i.test(t) ? "ISC" : "0BSD";
  if (/This software is provided 'as-is', without any express or implied warranty/i.test(t) && /altered source versions must be plainly marked/i.test(t)) return "Zlib";
  return null;
}

/** The copyright lines of a licence file (what differs between two MIT or BSD texts), placeholders such as "[yyyy] [name of copyright owner]" left out. */
function copyrightLines(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const l = raw.trim().replace(/^[#*/\s-]+/, "").trim();
    if (!/^(\(c\)|©|copyright\b)/i.test(l) || l.length > 200) continue;
    if (/^\(c\)\s+(you|any|the|if|in|to|a|an)\b/i.test(l)) continue;      // a list item "(c) You must retain ..." in the Apache text, not a copyright line
    if (/\[yyyy\]|\[name of copyright owner\]|<year>|<copyright holders>|\{yyyy\}|copyright notice|copyright (license|statement|owner|holder)s?\b/i.test(l)) continue;
    if (!out.includes(l)) out.push(l);
  }
  return out;
}

/** A licence file's name means a licence or notice file. */
const isLicenceFile = (f) => /^(licen[cs]e|copying|notice|copyright|unlicense)([-._].*)?$/i.test(f) && !/\.(rs|toml|json|js|ts|html|svg|png)$/i.test(f);

/** The licence and notice files in a package folder: [{ file, text }], sorted. */
function licenceFiles(dir) {
  let names = [];
  try { names = fs.readdirSync(dir).filter(isLicenceFile).sort(); } catch { return []; }
  const out = [];
  for (const f of names) { try { const st = fs.statSync(path.join(dir, f)); if (st.isFile() && st.size < 200_000) out.push({ file: f, text: fs.readFileSync(path.join(dir, f), "utf8").replace(/\r\n/g, "\n") }); } catch { /* unreadable: skipped */ } }
  return out;
}

const sha = (s) => crypto.createHash("sha256").update(String(s).replace(/\s+/g, " ").trim()).digest("hex").slice(0, 12);
const cleanRepo = (u) => (typeof u === "string" && /^https?:\/\/[^\s]+$/.test(u) ? u.replace(/\.git$/, "") : "");
const mdCell = (s) => String(s).replace(/\|/g, "\\|").replace(/\n/g, " ");

/** The model the file is written from. pkgs/crates: [{ name, version, license, repo, files: [{ file, text }] }]; nodeLicense: Node's LICENSE text or "". */
function buildModel({ pkgs, crates, nodeLicense }) {
  const canonical = new Map();          // licence id -> { text, from }: one full text per standard licence (the first package, by name, that ships it)
  const verbatim = new Map();           // hash -> { text, users }: licence and notice texts that are not a standard one (printed once each)
  const rows = (list) => list.map((p) => {
    const copyright = [], own = [];
    for (const f of p.files || []) {
      const id = /^notice/i.test(f.file) ? null : licenceIdOfText(f.text);
      for (const c of copyrightLines(f.text)) if (!copyright.includes(c)) copyright.push(c);
      if (id) { if (!canonical.has(id)) canonical.set(id, { text: f.text.trim(), from: p.name + " " + p.version + " (" + f.file + ")" }); }
      else { const h = sha(f.text); if (!verbatim.has(h)) verbatim.set(h, { text: f.text.trim(), users: [] }); verbatim.get(h).users.push(p.name + " " + p.version + " (" + f.file + ")"); own.push(h); }
    }
    return { ...p, copyright, own };
  });
  const npm = rows(pkgs), rust = rows(crates);
  return { npm, rust, canonical: [...canonical.entries()].sort((a, b) => cmp(a[0], b[0])), verbatim: [...verbatim.entries()].sort((a, b) => cmp(a[0], b[0])), nodeLicense: String(nodeLicense || "").trim() };
}

function table(list) {
  const L = ["| Package | Version | Licence | Copyright | Source |", "|---|---|---|---|---|"];
  for (const p of list) L.push("| " + [p.name, p.version, p.license || "UNKNOWN", p.copyright.length ? p.copyright.join("; ") : (p.files && p.files.length ? "see its licence text" : "no licence file found here; see its source"), p.repo || ""].map(mdCell).join(" | ") + (p.own.length ? " (text " + p.own.map((h) => "T-" + h).join(", ") + ")" : "") + " |");
  return L;
}

/** The markdown, from the model: deterministic (sorted, no dates, no paths). */
function render(m) {
  const L = [
    "# Byx Desktop: third-party notices",
    "",
    "Generated by `scripts/release/notices.js` at build time (`desktop/scripts/assemble.js`) from `package-lock.json`, `desktop/src-tauri/Cargo.lock` (with",
    "`cargo metadata`), the licence files the packages ship and the bundled Node.js's own licence file.",
    "",
    "Byx Desktop is released under the MIT licence (`LICENSE` in `engine/`). The installer bundles the parts below; each keeps its own licence. The engine's",
    "own notices (its npm packages, the vendored xterm.js and QR code files, the fonts) are also in `engine/THIRD_PARTY_NOTICES.md`.",
    "",
    "## What is bundled",
    "",
    "| Part | Licence | Where in the install |",
    "|---|---|---|",
    "| Node.js (the official build, unchanged) | MIT, with the licences of the parts Node.js itself bundles (full text at the end) | `node/` |",
    "| The Byx engine and its npm packages, including node-pty (`@lydell/node-pty`, Microsoft and contributors) and `@xterm/headless` | see 'npm packages' below | `engine/` |",
    "| xterm.js (vendored into the Web console) | MIT, Copyright the xterm.js authors | inside the app (`public/vendor/xterm`) |",
    "| Tauri and its plugins (dialog, notification, single-instance, autostart, updater) and the Rust crates they use | MIT or Apache-2.0 (each crate below) | the app (`byx-desktop`) |",
    "",
    "**Web view.** Byx Desktop draws its window with the operating system's web view, which it does not bundle: Microsoft Edge WebView2 Runtime on Windows",
    "(part of Windows 11, under Microsoft's own licence terms), WKWebView on macOS, WebKitGTK on Linux (installed by the package manager, LGPL-2.1).",
    "",
    "**Not bundled.** Claude Code, Codex and GitHub Copilot CLI are never bundled or installed by Byx; each is installed by the person under its own terms.",
    "",
    "## npm packages (the engine's production dependencies)",
    "",
    "Each OS installs only its own build of node-pty (the `@lydell/node-pty-<os>-<arch>` rows).",
    "",
    ...table(m.npm),
    "",
    "## Rust crates (the app)",
    "",
    "Every crate in `desktop/src-tauri/Cargo.lock`, for every OS (each OS builds with its own subset). 'MIT OR Apache-2.0' means either licence may be chosen.",
    "",
    ...table(m.rust),
    "",
    "## Licence texts",
    "",
    "One full text of each standard licence named above. For MIT, BSD and ISC the copyright lines of each package are in the tables; this is the text that",
    "goes with them.",
    "",
  ];
  for (const [id, c] of m.canonical) L.push("### " + id, "", "(Text as shipped by " + c.from + ".)", "", "```text", c.text.replace(/```/g, "'''"), "```", "");
  if (m.verbatim.length) {
    L.push("## Other licence and notice texts", "", "Texts that are not one of the standard licences above, or that a package asks to be passed on (NOTICE files), as the packages ship them.", "");
    for (const [h, v] of m.verbatim) L.push("### T-" + h, "", "Used by: " + v.users.join(", ") + ".", "", "```text", v.text.replace(/```/g, "'''"), "```", "");
  }
  L.push("## Node.js licence", "");
  if (m.nodeLicense) L.push("```text", m.nodeLicense.replace(/```/g, "'''"), "```", "");
  else L.push("(Not found when this file was generated: see https://github.com/nodejs/node/blob/main/LICENSE for the bundled version.)", "");
  return L.join("\n").replace(/[ \t]+\n/g, "\n");
}

/** What a committed notices file is missing against the lock files: ["npm name@version", "crate name version", ...] (empty: complete). */
function missing(md, lock, cargoLockText) {
  const rows = new Set(String(md).split("\n").filter((l) => l.startsWith("| ")).map((l) => l.split("|").slice(1, 3).map((s) => s.trim().replace(/\\\|/g, "|")).join(" ")));
  const out = [];
  for (const p of npmPackages(lock)) if (!rows.has(p.name + " " + p.version)) out.push("npm " + p.name + "@" + p.version);
  for (const c of cratesFromLock(cargoLockText)) if (!rows.has(c.name + " " + c.version)) out.push("crate " + c.name + " " + c.version);
  return out;
}

function parseArgs(argv) {
  const o = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--check") o.check = true;
    else if (["--cargo-metadata", "--npm-root", "--node-license", "--out"].includes(a)) { const v = argv[++i]; if (!v || v.startsWith("--")) throw new Error(a + " needs a value"); o[a.slice(2)] = v; }
    else throw new Error("unknown argument " + a);
  }
  return o;
}

function main(argv) {
  const o = parseArgs(argv);
  const out = path.resolve(o.out || OUT);
  const lock = JSON.parse(fs.readFileSync(LOCK, "utf8")), cargoLock = fs.readFileSync(CARGO_LOCK, "utf8");
  if (o.check) {
    const gone = missing(fs.readFileSync(out, "utf8"), lock, cargoLock);
    if (gone.length) { console.error("THIRD_PARTY_NOTICES.md is out of date (run scripts/release/notices.js): missing " + gone.join(", ")); return 1; }
    console.log("notices complete: every package in package-lock.json and Cargo.lock is listed"); return 0;
  }
  if (!o["cargo-metadata"]) throw new Error("--cargo-metadata <file> is needed (cargo metadata --format-version 1 --locked, in desktop/src-tauri)");
  const meta = JSON.parse(fs.readFileSync(o["cargo-metadata"], "utf8").replace(/^\uFEFF/, ""));
  console.log(generate({ meta, npmRoot: o["npm-root"], nodeLicenseFile: o["node-license"], out }));
  return 0;
}

/** Writes the notices file from cargo metadata (an object) and the installed npm packages; returns a one-line summary. Throws on a crate the metadata
 *  lacks (it was made from another Cargo.lock) and on a local path in the output. */
function generate({ meta, npmRoot: npmRootIn, nodeLicenseFile: nodeIn, out = OUT, lock = JSON.parse(fs.readFileSync(LOCK, "utf8")), cargoLock = fs.readFileSync(CARGO_LOCK, "utf8") }) {
  const byKey = new Map(meta.packages.map((p) => [p.name + " " + p.version, p]));
  const npmRoot = path.resolve(npmRootIn || repo);
  const pkgs = npmPackages(lock).map((p) => {
    const dir = path.join(npmRoot, p.dir);
    let repoUrl = "";
    try { const j = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")); const r = typeof j.repository === "string" ? j.repository : j.repository && j.repository.url; repoUrl = cleanRepo(String(r || "").replace(/^git\+/, "").replace(/^github:/, "https://github.com/")); } catch { /* not installed here (another OS's build) */ }
    return { name: p.name, version: p.version, license: p.license, repo: repoUrl || "https://www.npmjs.com/package/" + p.name, files: licenceFiles(dir) };
  });
  const crates = cratesFromLock(cargoLock).map((c) => {
    const m = byKey.get(c.name + " " + c.version);
    if (!m) throw new Error("cargo metadata has no " + c.name + " " + c.version + ": run it with --locked on this Cargo.lock");
    const dir = path.dirname(m.manifest_path);
    const files = licenceFiles(dir);
    if (m.license_file) { const f = path.join(dir, m.license_file); if (!files.some((x) => path.join(dir, x.file) === f)) try { files.push({ file: path.basename(f), text: fs.readFileSync(f, "utf8").replace(/\r\n/g, "\n") }); } catch { /* listed but missing */ } }
    return { name: c.name, version: c.version, license: m.license || (m.license_file ? "see its licence file" : "UNKNOWN"), repo: cleanRepo(m.repository) || "https://crates.io/crates/" + c.name, files };
  });
  const nodeLicenseFile = nodeIn || [path.join(path.dirname(process.execPath), "LICENSE"), path.join(path.dirname(process.execPath), "..", "LICENSE")].find((f) => fs.existsSync(f));
  const nodeLicense = nodeLicenseFile ? fs.readFileSync(nodeLicenseFile, "utf8").replace(/\r\n/g, "\n") : "";
  const md = render(buildModel({ pkgs, crates, nodeLicense })) ;
  if (/[A-Za-z]:\\(Users|wt)\\|\/home\/|\/Users\//.test(md)) throw new Error("a local path got into the notices; refusing to write them");
  fs.writeFileSync(out, md.endsWith("\n") ? md : md + "\n");
  const unknown = crates.filter((c) => !c.files.length).length + pkgs.filter((p) => !p.files.length).length;
  return "wrote " + path.basename(out) + ": " + pkgs.length + " npm packages, " + crates.length + " crates, " + (fs.statSync(out).size / 1024).toFixed(0) + " KiB" + (unknown ? "; " + unknown + " without a licence file here" : "") + (nodeLicense ? "" : "; Node.js LICENSE not found");
}

module.exports = { generate, npmPackages, cratesFromLock, licenceIdOfText, copyrightLines, isLicenceFile, buildModel, render, missing, parseArgs };
if (require.main === module) {
  try { process.exitCode = main(process.argv.slice(2)); } catch (e) { console.error("notices: " + e.message); process.exitCode = 1; }
}
