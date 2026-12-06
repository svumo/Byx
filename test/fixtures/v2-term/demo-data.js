"use strict";
// Demo data for the README pictures (BYX_FAKE_DEMO=1 on test/fixtures/v2-term/fake-server.js). Three made-up projects, two accounts and a Copilot and a Codex login, six chats in
// every state worth showing, and a canned terminal screen for each chat. No failures, no usage or limit data, and only placeholder names: you, device-a, you@example.com, example.ts.net.
// test/fake-demo.test.js loads this file and checks all of that. Nothing here is used by the real server.
//   build(now) -> { projects, accounts, accountsApi, logins, clis, terminals, screens }
// "now" is the fake server's clock (BYX_FAKE_NOW), so every run draws the same "2 min ago" labels.

const WIN = "C:\\Users\\you\\projects\\", NIX = "/home/you/projects/";

const tool = (id, name, label, input, status = "done", out = "ok", decision = "once") => ({ type: "tool_use", id, name, label, input, status, result: status === "running" ? null : { text: out, isError: false, decision } });
const text = (t) => ({ type: "text", text: t });

function build(now) {
  const t0 = (m) => now - m * 60000;
  const asst = (id, at, blocks, model = "claude-sonnet-5-5") => ({ type: "message", id, role: "assistant", at, model, sidechain: false, blocks, usage: { input: 2, output: 90, cacheWrite: 800, cacheRead: 38000 } });
  const user = (id, at, t) => ({ type: "message", id, role: "user", at, sidechain: false, blocks: [text(t)] });
  const end = (id, at, ms) => ({ type: "turn_end", id, at, durationMs: ms });
  const base = { permissionMode: "default", source: "ui", failure: null, live: true, needs: null };

  const terminals = {
    // running: reads, edits and a test run in progress
    t1: { ...base, id: "t1", name: "Add a 7-day forecast strip", title: "Add a 7-day forecast strip", cwd: WIN + "tidepool", project: "tidepool", account: "personal", model: "claude-sonnet-5-5", status: "running", pid: 4101, turns: 1, sid: "a1", createdAt: t0(14), lastActiveAt: t0(0),
      items: [
        user("u1", t0(6), "Add a 7-day forecast strip under the hourly chart, and cover it with a vitest test."),
        asst("a1", t0(5), [text("I'll start with how the hourly chart gets its data."),
          tool("k1", "Read", "src/components/HourlyChart.tsx", { file_path: "src/components/HourlyChart.tsx" }, "done", "1  import { useForecast } from '../hooks/useForecast';\n2  import { formatHour } from '../lib/format';\n3  \n4  export function HourlyChart({ city }: { city: string }) {\n5    const { hourly, loading } = useForecast(city);\n6    if (loading) return <Skeleton rows={6} />;\n7    return <Chart points={hourly.map((h) => ({ x: formatHour(h.time), y: h.tempC }))} />;\n8  }"),
          tool("k2", "Grep", "daily", { pattern: "daily" }, "done", "src/hooks/useForecast.ts:18:  daily: DailyPoint[];\nsrc/hooks/useForecast.ts:41:    daily: data.daily.slice(0, 7),")]),
        asst("a2", t0(4), [text("The hook already returns seven days, so the strip only needs a new component and a place in the layout."),
          tool("k3", "Write", "src/components/DailyStrip.tsx", { file_path: "src/components/DailyStrip.tsx", content: "export function DailyStrip({ days }) { /* ... */ }" }, "done", "File created successfully at: src/components/DailyStrip.tsx"),
          tool("k4", "Edit", "src/App.tsx", { file_path: "src/App.tsx", old_string: "<HourlyChart city={city} />", new_string: "<HourlyChart city={city} />\n      <DailyStrip city={city} />" }, "done", "The file src/App.tsx has been updated."),
          tool("k5", "Bash", "npx vitest run src/components/DailyStrip.test.tsx", { command: "npx vitest run src/components/DailyStrip.test.tsx" }, "running")]),
      ] },
    // needs you: a permission card for a real command
    t2: { ...base, id: "t2", name: "Check the production bundle size", title: "Check the production bundle size", cwd: WIN + "tidepool", project: "tidepool", account: "work", model: "claude-sonnet-5-5", status: "needs_you", pid: 4102, turns: 1, sid: "a2", createdAt: t0(30), lastActiveAt: t0(1),
      needs: { kind: "permission", message: "Claude needs your permission", at: t0(1), question: "Do you want to run npm run build?", options: [{ n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "Yes, and don't ask again for npm run build commands in " + WIN + "tidepool", choice: "allow_task" }, { n: 3, label: "No", choice: "deny" }], choices: ["allow_once", "allow_task", "deny"] },
      items: [
        user("u1", t0(3), "Build the app and tell me how big the main bundle is."),
        asst("a1", t0(2), [text("I'll check the build script first, then run it."),
          tool("k1", "Read", "package.json", { file_path: "package.json" }, "done", "12    \"scripts\": {\n13      \"dev\": \"vite\",\n14      \"build\": \"tsc -b && vite build\",\n15      \"test\": \"vitest run\"\n16    },"),
          tool("k2", "Bash", "npm run build", { command: "npm run build" }, "running")]),
      ] },
    // idle: a finished turn, tests pass, a commit lands
    t3: { ...base, id: "t3", name: "Fix the timezone bug in the hourly labels", title: "Fix the timezone bug in the hourly labels", cwd: WIN + "tidepool", project: "tidepool", account: "personal", model: "claude-opus-5-5", status: "idle", pid: 4103, turns: 2, sid: "a3", createdAt: t0(90), lastActiveAt: t0(8),
      stats: { tokens: 71000, window: 200000, pct: 36, model: "claude-opus-5-5", title: "Fix the timezone bug in the hourly labels", partial: false },
      items: [
        user("u1", t0(24), "The hourly labels show my time, not the city's. Fix it and add a test."),
        asst("a1", t0(23), [text("The labels are formatted with the browser's timezone. I'll pass the city's timezone through."),
          tool("k1", "Edit", "src/lib/format.ts", { file_path: "src/lib/format.ts", old_string: "export const formatHour = (iso: string) =>\n  new Date(iso).toLocaleTimeString([], { hour: 'numeric' });", new_string: "export const formatHour = (iso: string, timeZone: string) =>\n  new Date(iso).toLocaleTimeString([], { hour: 'numeric', timeZone });" }, "done", "The file src/lib/format.ts has been updated."),
          tool("k2", "Edit", "src/lib/format.test.ts", { file_path: "src/lib/format.test.ts", old_string: "describe('formatHour', () => {", new_string: "describe('formatHour', () => {\n  it('uses the city timezone', () => {\n    expect(formatHour('2026-03-01T12:00:00Z', 'Asia/Tokyo')).toBe('9 PM');\n  });\n" }, "done", "The file src/lib/format.test.ts has been updated.")]),
        asst("a2", t0(21), [tool("k3", "Bash", "npx vitest run", { command: "npx vitest run" }, "done", " RUN  v2.1.8 C:/Users/you/projects/tidepool\n\n ✓ src/lib/format.test.ts (6 tests) 4ms\n ✓ src/hooks/useForecast.test.ts (9 tests) 11ms\n ✓ src/components/HourlyChart.test.tsx (8 tests) 38ms\n ✓ src/components/CityPicker.test.tsx (4 tests) 22ms\n\n Test Files  4 passed (4)\n      Tests  27 passed (27)\n   Duration  1.62s"),
          tool("k4", "Bash", "git commit -am \"fix(hourly): label hours in the city's timezone\"", { command: "git commit -am \"fix(hourly): label hours in the city's timezone\"" }, "done", "[main 8c41f2e] fix(hourly): label hours in the city's timezone\n 3 files changed, 14 insertions(+), 3 deletions(-)")]),
        asst("a3", t0(20), [text("Fixed. The hourly labels now follow the city's timezone, so Tokyo shows Tokyo hours whatever your laptop says.\n\n- \`formatHour\` takes the timezone as a second argument\n- a new test pins it for Asia/Tokyo\n- all 27 tests pass, and it is committed as \`8c41f2e\`")]),
        end("te1", t0(19), 71000),
      ] },
    // Copilot: a Rust change, built and tested
    t4: { ...base, id: "t4", name: "Add a --month filter to the report", title: "Add a --month filter to the report", cwd: NIX + "ledgerline", project: "ledgerline", account: "copilot", model: "claude-sonnet-5.5", status: "idle", pid: 4104, turns: 1, sid: "a4", createdAt: t0(55), lastActiveAt: t0(12),
      items: [
        user("u1", t0(18), "Add a --month option to the report command so I can see just one month of the budget."),
        asst("a1", t0(17), [text("I'll look at how the report command parses its options."),
          tool("k1", "Read", "src/report.rs", { file_path: "src/report.rs" }, "done", "14  #[derive(Parser)]\n15  pub struct ReportArgs {\n16      /// CSV file with the transactions\n17      pub file: PathBuf,\n18      #[arg(long)]\n19      pub category: Option<String>,\n20  }"),
          tool("k2", "Edit", "src/report.rs", { file_path: "src/report.rs", old_string: "    pub category: Option<String>,\n}", new_string: "    pub category: Option<String>,\n    /// Only this month, as YYYY-MM\n    #[arg(long)]\n    pub month: Option<String>,\n}" }, "done", "The file src/report.rs has been updated.")], "claude-sonnet-5.5"),
        asst("a2", t0(15), [tool("k3", "Bash", "cargo build", { command: "cargo build" }, "done", "   Compiling ledgerline v0.4.0 (" + NIX + "ledgerline)\n    Finished dev [unoptimized + debuginfo] target(s) in 3.82s"),
          tool("k4", "Bash", "cargo test", { command: "cargo test" }, "done", "running 11 tests\ntest report::tests::month_filter_keeps_only_that_month ... ok\ntest report::tests::month_filter_rejects_bad_input ... ok\ntest result: ok. 11 passed; 0 failed; 0 ignored")], "claude-sonnet-5.5"),
        asst("a3", t0(13), [text("\`ledgerline report budget.csv --month 2026-03\` now shows only March. A bad value such as \`2026-13\` is refused with a clear message. The build is clean and all 11 tests pass.")], "claude-sonnet-5.5"),
        end("te1", t0(12), 52000),
      ] },
    // Claude Code on the API project: an edit with a diff, then pytest
    t5: { ...base, id: "t5", name: "Reject a negative quantity on POST /items", title: "Reject a negative quantity on POST /items", cwd: NIX + "pantry-api", project: "pantry-api", account: "work", model: "claude-sonnet-5-5", status: "idle", pid: 4105, turns: 1, sid: "a5", createdAt: t0(70), lastActiveAt: t0(20),
      items: [
        user("u1", t0(28), "POST /items accepts a quantity of -3. Reject it with a 422 and add a test."),
        asst("a1", t0(27), [text("The request model has no bounds on \`quantity\`. I'll constrain it there, so FastAPI answers 422 by itself."),
          tool("k1", "Read", "app/schemas.py", { file_path: "app/schemas.py" }, "done", "8   class ItemIn(BaseModel):\n9       name: str\n10      quantity: int = 1\n11      expires: date | None = None"),
          tool("k2", "Edit", "app/schemas.py", { file_path: "app/schemas.py", old_string: "    quantity: int = 1\n", new_string: "    quantity: int = Field(1, ge=1, le=10_000)\n" }, "done", "The file app/schemas.py has been updated."),
          tool("k3", "Edit", "tests/test_items.py", { file_path: "tests/test_items.py", old_string: "def test_create_item(client):", new_string: "def test_rejects_negative_quantity(client):\n    r = client.post('/items', json={'name': 'rice', 'quantity': -3})\n    assert r.status_code == 422\n\n\ndef test_create_item(client):" }, "done", "The file tests/test_items.py has been updated.")]),
        asst("a2", t0(24), [tool("k4", "Bash", "pytest -q", { command: "pytest -q" }, "done", "........................                                                 [100%]\n24 passed in 0.91s")]),
        asst("a3", t0(22), [text("Done. \`quantity\` must now be between 1 and 10,000, and anything else gets a 422 with the field named in the error.\n\n| check | result |\n|---|---|\n| \`quantity: -3\` | 422 |\n| \`quantity: 0\` | 422 |\n| \`quantity: 5\` | 201 |\n\nThe whole suite passes (24 tests).")]),
        end("te1", t0(20), 63000),
      ] },
    // Codex: running a test
    t6: { ...base, id: "t6", name: "Add an expiry-date field to items", title: "Add an expiry-date field to items", cwd: NIX + "pantry-api", project: "pantry-api", account: "codex", model: "auto", status: "running", pid: 4106, turns: 1, sid: "a6", createdAt: t0(9), lastActiveAt: t0(0),
      items: [
        user("u1", t0(4), "Add an optional expiry date to items and a GET /items/expiring?days=7 route."),
        asst("a1", t0(3), [text("I'll add the field to the model first, then the route, and run the new tests."),
          tool("k1", "Read", "app/models.py", { file_path: "app/models.py" }, "done", "5   class Item(Base):\n6       __tablename__ = 'items'\n7       id = Column(Integer, primary_key=True)\n8       name = Column(String, nullable=False)\n9       quantity = Column(Integer, default=1)"),
          tool("k2", "Bash", "pytest -q tests/test_expiry.py", { command: "pytest -q tests/test_expiry.py" }, "running")], "gpt-5-codex"),
      ] },
  };

  const accounts = [
    { id: "personal", kind: "claude", label: "personal", color: "#8b7bff", default: true, who: "you@example.com" },
    { id: "work", kind: "claude", label: "work", color: "#5db8ff", default: false, signedIn: true },
    { id: "copilot", kind: "copilot", label: "GitHub Copilot", color: "#cb6adc", default: false, signedIn: true },
    { id: "codex", kind: "codex", label: "OpenAI Codex", color: "#e0a458", default: false, signedIn: true },
  ];
  const projects = [
    { name: "tidepool", path: "C:\\Users\\you\\projects\\tidepool", branch: "main" },
    { name: "ledgerline", path: "/home/you/projects/ledgerline", branch: "main" },
    { name: "pantry-api", path: "/home/you/projects/pantry-api", branch: "main" },
  ];
  const logins = accounts.map((a) => ({ id: a.id, kind: a.kind, label: a.label, color: a.color, default: a.default, source: a.kind === "claude" && !a.default ? "file" : "builtin", folder: "~/." + (a.kind === "claude" ? (a.default ? "claude" : "claude-" + a.id) : a.kind), removable: a.kind === "claude" && !a.default, signedIn: true, who: a.who || "", org: "", sameAs: [] }));
  const clis = [{ kind: "claude", found: true, version: "2.4.1" }, { kind: "codex", found: true, version: "0.46.0" }, { kind: "copilot", found: true, version: "0.0.354" }];

  // The Terminal tab: a canned screen per chat. A shell prompt, the command and its output, drawn with plain ANSI colours.
  const E = "\x1b[", R = E + "0m", dim = (s) => E + "2m" + s + R, grn = (s) => E + "32m" + s + R, red = (s) => E + "31m" + s + R, yel = (s) => E + "33m" + s + R, cyn = (s) => E + "36m" + s + R, bold = (s) => E + "1m" + s + R;
  const ps = (dir, cmd) => E + "32mPS " + R + dir + E + "32m>" + R + " " + (cmd || "");
  const nix = (dir, cmd) => grn("you@device-a") + ":" + E + "34m" + dir + R + "$ " + (cmd || "");
  const lines = (...l) => l.join("\r\n") + "\r\n";
  const vitest = lines(
    " " + E + "7m" + bold(" RUN ") + R + " v2.1.8 " + dim("C:/Users/you/projects/tidepool"), "",
    " " + grn("✓") + " src/lib/format.test.ts " + dim("(6 tests)") + " " + dim("4ms"),
    " " + grn("✓") + " src/hooks/useForecast.test.ts " + dim("(9 tests)") + " " + dim("11ms"),
    " " + grn("✓") + " src/components/HourlyChart.test.tsx " + dim("(8 tests)") + " " + dim("38ms"),
    " " + grn("✓") + " src/components/CityPicker.test.tsx " + dim("(4 tests)") + " " + dim("22ms"), "",
    dim(" Test Files  ") + grn(bold("4 passed")) + dim(" (4)"), dim("      Tests  ") + grn(bold("27 passed")) + dim(" (27)"), dim("   Duration  1.62s"), "");
  const gitlog = lines(
    yel("8c41f2e") + " " + cyn("(") + E + "1;36mHEAD -> " + E + "1;32mmain" + R + cyn(")") + " fix(hourly): label hours in the city's timezone",
    yel("d03b9a1") + " feat(picker): remember the last city",
    yel("51e7c4b") + " test: cover the 12-hour clock",
    yel("a9f20d6") + " feat(chart): smooth the temperature line",
    yel("3b8e117") + " chore: update vite to 6");
  const screens = {
    t3: lines(ps("C:\\Users\\you\\projects\\tidepool", "npx vitest run")) + vitest + lines(ps("C:\\Users\\you\\projects\\tidepool", "git log --oneline -5")) + gitlog + ps("C:\\Users\\you\\projects\\tidepool"),
    t1: lines(ps("C:\\Users\\you\\projects\\tidepool", "git status --short"), " " + E + "33mM" + R + " src/App.tsx", E + "31m??" + R + " src/components/DailyStrip.tsx", E + "31m??" + R + " src/components/DailyStrip.test.tsx") + ps("C:\\Users\\you\\projects\\tidepool"),
    t2: lines(ps("C:\\Users\\you\\projects\\tidepool", "git branch --show-current"), "main") + ps("C:\\Users\\you\\projects\\tidepool"),
    t4: lines(nix("~/projects/ledgerline", "cargo build"), E + "1;32m   Compiling" + R + " serde v1.0.215", E + "1;32m   Compiling" + R + " csv v1.3.1", E + "1;32m   Compiling" + R + " clap v4.5.21", E + "1;32m   Compiling" + R + " ledgerline v0.4.0 (~/projects/ledgerline)", E + "1;32m    Finished" + R + " dev [unoptimized + debuginfo] target(s) in 3.82s", "", nix("~/projects/ledgerline", "cargo test"), E + "1;32m   Compiling" + R + " ledgerline v0.4.0 (~/projects/ledgerline)", E + "1;32m    Finished" + R + " test [unoptimized + debuginfo] target(s) in 1.94s", E + "1;32m     Running" + R + " unittests src/main.rs (target/debug/deps/ledgerline-5d2c9e)", "", "running 11 tests",
      "test csv::tests::parses_quoted_fields ... " + grn("ok"), "test csv::tests::skips_blank_lines ... " + grn("ok"), "test budget::tests::sums_by_category ... " + grn("ok"), "test budget::tests::carries_over_unspent ... " + grn("ok"), "test report::tests::month_filter_keeps_only_that_month ... " + grn("ok"), "test report::tests::month_filter_rejects_bad_input ... " + grn("ok"), "", "test result: " + grn("ok") + ". 11 passed; 0 failed; 0 ignored; 0 measured", "") + nix("~/projects/ledgerline"),
    t5: lines(nix("~/projects/pantry-api", "git diff --stat"), " app/schemas.py       |  2 " + grn("+") + red("-"), " tests/test_items.py  |  5 " + grn("+++++"), " 2 files changed, 6 insertions(+), 1 deletion(-)", "", nix("~/projects/pantry-api", "git diff app/schemas.py"), bold("diff --git a/app/schemas.py b/app/schemas.py"), cyn("@@ -8,5 +8,5 @@") + " class ItemIn(BaseModel):", "     name: str", red("-    quantity: int = 1"), grn("+    quantity: int = Field(1, ge=1, le=10_000)"), "     expires: date | None = None", "", nix("~/projects/pantry-api", "pytest -q"), grn("........................") + "                                                 [100%]", grn("24 passed") + " in 0.91s", "") + nix("~/projects/pantry-api"),
    t6: lines(nix("~/projects/pantry-api", "pytest -q tests/test_expiry.py"), grn("...") + E + "33m.." + R + "                                                                 [ 62%]") + "",
  };

  return { projects, accounts, accountsApi: accounts, logins, clis, terminals, screens };
}

module.exports = { build };
