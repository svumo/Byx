"use strict";
// Demo data for the README pictures (BYX_FAKE_DEMO=1 on test/fixtures/v2-term/fake-server.js). Four made-up projects, two Claude accounts, two Copilot logins, a Codex login and a custom provider, six chats in
// every state worth showing (several turns each, 4-8 tool steps in a turn), and a canned terminal screen for each chat that looks like the tool it belongs to mid-task. No failures,
// no usage or limit data, and only placeholder names: you, device-a, you@example.com, example.ts.net. test/fake-demo.test.js loads this file and checks all of that.
// The rest of the chats are in demo-chats.js, the answers of the other pages (Workflows, Library, Memory, providers) in demo-pages.js. Nothing here is used by the real server.
//   build(now) -> { projects, accounts, accountsApi, logins, clis, terminals, screens, outside }
// "now" is the fake server's clock (BYX_FAKE_NOW), so every run draws the same "2 min ago" labels.

const moreChats = require("./demo-chats.js");
const NIX = "/home/you/projects/";

const tool = (id, name, label, input, status = "done", out = "ok", decision = "once") => ({ type: "tool_use", id, name, label, input, status, result: status === "running" ? null : { text: out, isError: false, decision } });
const text = (t) => ({ type: "text", text: t });
const seq = () => { let n = 0; return (p) => p + (++n); };
// one tool call each; "n" is the chat's own id counter
const rd = (n, f, out) => tool(n("k"), "Read", f, { file_path: f }, "done", out);
const gp = (n, pat, out) => tool(n("k"), "Grep", pat, { pattern: pat }, "done", out);
const ed = (n, f, o, nw) => tool(n("k"), "Edit", f, { file_path: f, old_string: o, new_string: nw }, "done", "The file " + f + " has been updated.");
const wr = (n, f, c) => tool(n("k"), "Write", f, { file_path: f, content: c }, "done", "File created successfully at: " + f);
const sh = (n, c, out, status = "done") => tool(n("k"), "Bash", c, { command: c }, status, out);

function build(now) {
  const t0 = (m) => now - m * 60000;
  const asst = (id, at, blocks, model = "claude-sonnet-5-5") => ({ type: "message", id, role: "assistant", at, model, sidechain: false, blocks, usage: { input: 2, output: 90, cacheWrite: 800, cacheRead: 38000 } });
  const user = (id, at, t) => ({ type: "message", id, role: "user", at, sidechain: false, blocks: [text(t)] });
  const end = (id, at, ms) => ({ type: "turn_end", id, at, durationMs: ms });
  const base = { permissionMode: "default", source: "ui", failure: null, live: true, needs: null };

  const VITEST_RUN = " RUN  v2.1.8 /home/you/projects/tidepool\n\n";

  // t1: running. Turn 1 is finished (the page title); turn 2 is the forecast strip, stopped on a test run in progress.
  const n1 = seq();
  const t1Items = [
    user(n1("u"), t0(13), "Show the city name in the browser tab title."),
    asst(n1("a"), t0(12.5), [text("The title is set once in index.html and never changes. I'll set it from the selected city instead."),
      rd(n1, "src/App.tsx", "1   import { useState } from 'react';\n2   import { HourlyChart } from './components/HourlyChart';\n3   import { CityPicker } from './components/CityPicker';\n4   \n5   export default function App() {\n6     const [city, setCity] = useState('Tokyo');\n7     return (\n8       <main>\n9         <CityPicker value={city} onChange={setCity} />\n10        <HourlyChart city={city} />\n11      </main>\n12    );\n13  }"),
      ed(n1, "src/App.tsx", "  const [city, setCity] = useState('Tokyo');\n", "  const [city, setCity] = useState('Tokyo');\n  useEffect(() => { document.title = city + ' · tidepool'; }, [city]);\n"),
      ed(n1, "src/App.tsx", "import { useState } from 'react';", "import { useEffect, useState } from 'react';")]),
    asst(n1("a"), t0(11.5), [sh(n1, "npx vitest run src/App.test.tsx", VITEST_RUN + " ✓ src/App.test.tsx (5 tests) 31ms\n\n Test Files  1 passed (1)\n      Tests  5 passed (5)\n   Duration  0.94s")]),
    asst(n1("a"), t0(11), [text("Done. The tab now reads \`Tokyo · tidepool\` and follows the city picker. The App tests pass (5).")]),
    end(n1("te"), t0(10.5), 96000),
    user(n1("u"), t0(6), "Add a 7-day forecast strip under the hourly chart, and cover it with a vitest test."),
    asst(n1("a"), t0(5.5), [text("I'll start with how the hourly chart gets its data."),
      rd(n1, "src/components/HourlyChart.tsx", "1  import { useForecast } from '../hooks/useForecast';\n2  import { formatHour } from '../lib/format';\n3  \n4  export function HourlyChart({ city }: { city: string }) {\n5    const { hourly, loading } = useForecast(city);\n6    if (loading) return <Skeleton rows={6} />;\n7    return <Chart points={hourly.map((h) => ({ x: formatHour(h.time), y: h.tempC }))} />;\n8  }"),
      rd(n1, "src/hooks/useForecast.ts", "14  export interface DailyPoint { date: string; minC: number; maxC: number; code: number }\n15  \n16  export function useForecast(city: string) {\n17    const [data, setData] = useState<Forecast | null>(null);\n18    // ...\n41    return { hourly: data.hourly, daily: data.daily.slice(0, 7), loading: !data };\n42  }"),
      gp(n1, "daily", "src/hooks/useForecast.ts:14:export interface DailyPoint\nsrc/hooks/useForecast.ts:41:    daily: data.daily.slice(0, 7),\nsrc/hooks/useForecast.test.ts:22:  expect(result.current.daily).toHaveLength(7);")]),
    asst(n1("a"), t0(4.5), [text("The hook already returns seven days, so the strip only needs a component, a test and a place in the layout."),
      wr(n1, "src/components/DailyStrip.tsx", "import { useForecast } from '../hooks/useForecast';\n\nconst weekday = (iso: string) => new Date(iso).toLocaleDateString([], { weekday: 'short' });\n\nexport function DailyStrip({ city }: { city: string }) {\n  const { daily, loading } = useForecast(city);\n  if (loading) return <Skeleton rows={1} />;\n  return (\n    <ol className=\"daily-strip\">\n      {daily.map((d) => (\n        <li key={d.date}><b>{weekday(d.date)}</b> {Math.round(d.maxC)}° / {Math.round(d.minC)}°</li>\n      ))}\n    </ol>\n  );\n}"),
      wr(n1, "src/components/DailyStrip.test.tsx", "import { render, screen } from '@testing-library/react';\nimport { DailyStrip } from './DailyStrip';\n\nit('shows seven days with a high and a low', async () => {\n  render(<DailyStrip city=\"Tokyo\" />);\n  expect(await screen.findAllByRole('listitem')).toHaveLength(7);\n});"),
      ed(n1, "src/App.tsx", "        <HourlyChart city={city} />\n", "        <HourlyChart city={city} />\n        <DailyStrip city={city} />\n")]),
    asst(n1("a"), t0(2), [sh(n1, "npx tsc --noEmit", "(No output)"), sh(n1, "npx vitest run src/components/DailyStrip.test.tsx", null, "running")]),
  ];

  // t2: needs you. Turn 1 is finished (lazy-load the map); turn 2 stopped on the permission card for npm run build.
  const n2 = seq();
  const t2Items = [
    user(n2("u"), t0(28), "Lazy-load the radar map so it isn't in the first paint."),
    asst(n2("a"), t0(27.5), [text("I'll find where the map is imported."),
      gp(n2, "RadarMap", "src/App.tsx:4:import { RadarMap } from './components/RadarMap';\nsrc/App.tsx:15:        <RadarMap city={city} />\nsrc/components/RadarMap.tsx:6:export function RadarMap({ city }: { city: string }) {"),
      rd(n2, "src/App.tsx", "1   import { useState } from 'react';\n2   import { HourlyChart } from './components/HourlyChart';\n3   import { CityPicker } from './components/CityPicker';\n4   import { RadarMap } from './components/RadarMap';\n5   \n6   export default function App() {\n7     const [city, setCity] = useState('Tokyo');\n8     return (\n9       <main>\n10        <CityPicker value={city} onChange={setCity} />\n11        <HourlyChart city={city} />\n12        <RadarMap city={city} />\n13      </main>\n14    );\n15  }"),
      ed(n2, "src/App.tsx", "import { RadarMap } from './components/RadarMap';", "const RadarMap = lazy(() => import('./components/RadarMap').then((m) => ({ default: m.RadarMap })));"),
      ed(n2, "src/App.tsx", "        <RadarMap city={city} />", "        <Suspense fallback={<Skeleton rows={4} />}>\n          <RadarMap city={city} />\n        </Suspense>"),
      ed(n2, "src/App.tsx", "import { useState } from 'react';", "import { lazy, Suspense, useState } from 'react';")]),
    asst(n2("a"), t0(26), [sh(n2, "npx tsc --noEmit", "(No output)"), sh(n2, "npx vitest run", " RUN  v2.1.8 /home/you/projects/tidepool\n\n ✓ src/App.test.tsx (5 tests) 33ms\n ✓ src/components/HourlyChart.test.tsx (8 tests) 38ms\n ✓ src/components/CityPicker.test.tsx (4 tests) 22ms\n ✓ src/components/RadarMap.test.tsx (7 tests) 41ms\n\n Test Files  4 passed (4)\n      Tests  24 passed (24)\n   Duration  1.48s")]),
    asst(n2("a"), t0(25), [text("The radar map is now loaded on demand behind a skeleton, and it stays out of the first paint. Types are clean and all 24 tests pass.")]),
    end(n2("te"), t0(24.5), 118000),
    user(n2("u"), t0(3), "Build the app and tell me how big the main bundle is now."),
    asst(n2("a"), t0(2), [text("I'll check the build script and the Vite config first, then run the build."),
      rd(n2, "package.json", "12    \"scripts\": {\n13      \"dev\": \"vite\",\n14      \"build\": \"tsc -b && vite build\",\n15      \"test\": \"vitest run\"\n16    },"),
      rd(n2, "vite.config.ts", "1   import { defineConfig } from 'vite';\n2   import react from '@vitejs/plugin-react';\n3   \n4   export default defineConfig({\n5     plugins: [react()],\n6     build: { chunkSizeWarningLimit: 500 },\n7   });"),
      sh(n2, "npm run build", null, "running")]),
  ];

  // t3: idle. Two finished turns: the timezone fix, then a test for the clock change and the commit.
  const n3 = seq();
  const t3Items = [
    user(n3("u"), t0(70), "The hourly labels show my time, not the city's. Fix it and add a test."),
    asst(n3("a"), t0(69), [text("The labels are formatted with the browser's timezone. Let me see who calls \`formatHour\`."),
      gp(n3, "formatHour", "src/lib/format.ts:3:export const formatHour = (iso: string) =>\nsrc/components/HourlyChart.tsx:7:    return <Chart points={hourly.map((h) => ({ x: formatHour(h.time), y: h.tempC }))} />;\nsrc/lib/format.test.ts:4:describe('formatHour', () => {"),
      rd(n3, "src/lib/format.ts", "1   // Small date and number helpers shared by the charts.\n2   \n3   export const formatHour = (iso: string) =>\n4     new Date(iso).toLocaleTimeString([], { hour: 'numeric' });\n5   \n6   export const formatTemp = (c: number) => Math.round(c) + '°';")]),
    asst(n3("a"), t0(66), [text("It only needs the city's timezone as a second argument. The forecast already carries one."),
      ed(n3, "src/lib/format.ts", "export const formatHour = (iso: string) =>\n  new Date(iso).toLocaleTimeString([], { hour: 'numeric' });", "export const formatHour = (iso: string, timeZone: string) =>\n  new Date(iso).toLocaleTimeString([], { hour: 'numeric', timeZone });"),
      ed(n3, "src/components/HourlyChart.tsx", "const { hourly, loading } = useForecast(city);", "const { hourly, timezone, loading } = useForecast(city);"),
      ed(n3, "src/components/HourlyChart.tsx", "formatHour(h.time)", "formatHour(h.time, timezone)"),
      ed(n3, "src/lib/format.test.ts", "describe('formatHour', () => {", "describe('formatHour', () => {\n  it('uses the city timezone', () => {\n    expect(formatHour('2026-03-01T12:00:00Z', 'Asia/Tokyo')).toBe('9 PM');\n  });\n")]),
    asst(n3("a"), t0(64), [sh(n3, "npx vitest run", " RUN  v2.1.8 /home/you/projects/tidepool\n\n ✓ src/lib/format.test.ts (6 tests) 4ms\n ✓ src/hooks/useForecast.test.ts (9 tests) 11ms\n ✓ src/components/HourlyChart.test.tsx (8 tests) 38ms\n ✓ src/components/CityPicker.test.tsx (3 tests) 20ms\n\n Test Files  4 passed (4)\n      Tests  26 passed (26)\n   Duration  1.58s")]),
    asst(n3("a"), t0(63), [text("Fixed. Tokyo now shows Tokyo hours whatever your laptop's clock says, and a new test pins it. All 26 tests pass.")]),
    end(n3("te"), t0(62), 71000),
    user(n3("u"), t0(32), "Good. Cover the clock change in March too, then commit it."),
    asst(n3("a"), t0(31), [text("I'll add a test for the day the clocks change in New York."),
      ed(n3, "src/lib/format.test.ts", "  it('uses the city timezone', () => {", "  it('keeps the hour right across the March clock change', () => {\n    expect(formatHour('2026-03-08T06:30:00Z', 'America/New_York')).toBe('1 AM');\n    expect(formatHour('2026-03-08T07:30:00Z', 'America/New_York')).toBe('3 AM');\n  });\n\n  it('uses the city timezone', () => {"),
      sh(n3, "npx vitest run", " RUN  v2.1.8 /home/you/projects/tidepool\n\n ✓ src/lib/format.test.ts (7 tests) 4ms\n ✓ src/hooks/useForecast.test.ts (9 tests) 11ms\n ✓ src/components/HourlyChart.test.tsx (8 tests) 38ms\n ✓ src/components/CityPicker.test.tsx (4 tests) 22ms\n\n Test Files  4 passed (4)\n      Tests  27 passed (27)\n   Duration  1.62s"),
      sh(n3, "git commit -am \"fix(hourly): label hours in the city's timezone\"", "[main 8c41f2e] fix(hourly): label hours in the city's timezone\n 4 files changed, 21 insertions(+), 3 deletions(-)"),
      sh(n3, "git log --oneline -5", "8c41f2e fix(hourly): label hours in the city's timezone\nd03b9a1 feat(picker): remember the last city\n51e7c4b test: cover the 12-hour clock\na9f20d6 feat(chart): smooth the temperature line\n3b8e117 chore: update vite to 6")]),
    asst(n3("a"), t0(30), [text("All set. The clock-change test passes and the work is committed as \`8c41f2e\`.\n\n- \`formatHour\` takes the timezone as a second argument\n- two tests: Tokyo hours, and the New York clock change on 8 March\n- 27 tests pass")]),
    end(n3("te"), t0(29.5), 84000),
  ];

  // t4: Copilot on the Rust project. Two finished turns: the --month option, then the commit.
  const n4 = seq(), M = "claude-sonnet-5.5";
  const t4Items = [
    user(n4("u"), t0(52), "Add a --month option to the report command so I can see just one month of the budget."),
    asst(n4("a"), t0(51), [text("I'll look at how the report command parses its options and where it reads the rows."),
      rd(n4, "src/report.rs", "14  #[derive(Parser)]\n15  pub struct ReportArgs {\n16      /// CSV file with the transactions\n17      pub file: PathBuf,\n18      #[arg(long)]\n19      pub category: Option<String>,\n20  }\n21  \n22  pub fn run(args: ReportArgs) -> Result<()> {\n23      let rows = csv::read(&args.file)?;\n24      let rows = filter_category(rows, args.category.as_deref());\n25      print_table(&budget::sum_by_category(&rows));\n26      Ok(())\n27  }"),
      rd(n4, "src/csv.rs", "8   pub struct Row { pub date: NaiveDate, pub category: String, pub cents: i64 }")], M),
    asst(n4("a"), t0(49), [text("Dates are already parsed, so the filter can compare year and month directly."),
      ed(n4, "src/report.rs", "    pub category: Option<String>,\n}", "    pub category: Option<String>,\n    /// Only this month, as YYYY-MM\n    #[arg(long)]\n    pub month: Option<String>,\n}"),
      ed(n4, "src/report.rs", "    let rows = filter_category(rows, args.category.as_deref());\n", "    let rows = filter_category(rows, args.category.as_deref());\n    let rows = filter_month(rows, args.month.as_deref())?;\n"),
      ed(n4, "src/report.rs", "pub fn run(args: ReportArgs)", "fn filter_month(rows: Vec<Row>, month: Option<&str>) -> Result<Vec<Row>> {\n    let Some(m) = month else { return Ok(rows) };\n    let (y, mo) = parse_month(m)?;\n    Ok(rows.into_iter().filter(|r| r.date.year() == y && r.date.month() == mo).collect())\n}\n\npub fn run(args: ReportArgs)")], M),
    asst(n4("a"), t0(47), [sh(n4, "cargo build", "   Compiling ledgerline v0.4.0 (" + NIX + "ledgerline)\n    Finished dev [unoptimized + debuginfo] target(s) in 3.82s"),
      sh(n4, "cargo test", "   Compiling ledgerline v0.4.0 (" + NIX + "ledgerline)\n    Finished test [unoptimized + debuginfo] target(s) in 1.94s\n     Running unittests src/main.rs\n\nrunning 11 tests\ntest csv::tests::parses_quoted_fields ... ok\ntest budget::tests::sums_by_category ... ok\ntest report::tests::month_filter_keeps_only_that_month ... ok\ntest report::tests::month_filter_rejects_bad_input ... ok\n\ntest result: ok. 11 passed; 0 failed; 0 ignored")], M),
    asst(n4("a"), t0(45), [text("\`ledgerline report budget.csv --month 2026-03\` now shows only March. A bad value such as \`2026-13\` is refused with a clear message. The build is clean and all 11 tests pass.")], M),
    end(n4("te"), t0(44), 52000),
    user(n4("u"), t0(20), "Commit that, and show me the last few commits."),
    asst(n4("a"), t0(19), [sh(n4, "git add -A", "(No output)"),
      sh(n4, "git commit -m \"feat(report): add a --month filter\"", "[main 4be90d2] feat(report): add a --month filter\n 2 files changed, 38 insertions(+), 1 deletion(-)"),
      sh(n4, "git log --oneline -4", "4be90d2 feat(report): add a --month filter\n9a31c07 fix(csv): skip blank lines\n6d0e5b8 feat(budget): carry over unspent amounts\n2f7a1c3 chore: update clap to 4.5")], M),
    asst(n4("a"), t0(18), [text("Committed as \`4be90d2\`. The history reads cleanly, one commit for the new option and its tests.")], M),
    end(n4("te"), t0(17.5), 21000),
  ];

  // t5: Claude Code on the API project. Two finished turns: reject a negative quantity, then commit and show the change.
  const n5 = seq();
  const t5Items = [
    user(n5("u"), t0(62), "POST /items accepts a quantity of -3. Reject it with a 422 and add a test."),
    asst(n5("a"), t0(61), [text("The request model has no bounds on \`quantity\`. I'll constrain it there, so FastAPI answers 422 by itself."),
      gp(n5, "quantity", "app/schemas.py:10:    quantity: int = 1\napp/models.py:9:    quantity = Column(Integer, default=1)\napp/routes/items.py:21:    item = Item(name=body.name, quantity=body.quantity)"),
      rd(n5, "app/schemas.py", "1   from datetime import date\n2   from pydantic import BaseModel\n3   \n4   \n5   class ItemIn(BaseModel):\n6       name: str\n7       quantity: int = 1\n8       expires: date | None = None"),
      ed(n5, "app/schemas.py", "from pydantic import BaseModel", "from pydantic import BaseModel, Field"),
      ed(n5, "app/schemas.py", "    quantity: int = 1\n", "    quantity: int = Field(1, ge=1, le=10_000)\n"),
      ed(n5, "tests/test_items.py", "def test_create_item(client):", "def test_rejects_negative_quantity(client):\n    r = client.post('/items', json={'name': 'rice', 'quantity': -3})\n    assert r.status_code == 422\n\n\ndef test_rejects_zero_quantity(client):\n    r = client.post('/items', json={'name': 'rice', 'quantity': 0})\n    assert r.status_code == 422\n\n\ndef test_create_item(client):")]),
    asst(n5("a"), t0(58), [sh(n5, "pytest -q", "........................                                                 [100%]\n24 passed in 0.91s")]),
    asst(n5("a"), t0(57), [text("Done. \`quantity\` must now be between 1 and 10,000, and anything else gets a 422 with the field named in the error.\n\n| check | result |\n|---|---|\n| \`quantity: -3\` | 422 |\n| \`quantity: 0\` | 422 |\n| \`quantity: 5\` | 201 |\n\nThe whole suite passes (24 tests).")]),
    end(n5("te"), t0(56), 63000),
    user(n5("u"), t0(24), "Commit that, and show me what changed."),
    asst(n5("a"), t0(23), [sh(n5, "git add -A", "(No output)"),
      sh(n5, "git commit -m \"fix(items): reject a quantity below 1\"", "[main e27c9b4] fix(items): reject a quantity below 1\n 2 files changed, 12 insertions(+), 1 deletion(-)"),
      sh(n5, "git diff HEAD~1 --stat", " app/schemas.py      |  4 ++--\n tests/test_items.py | 10 ++++++++++\n 2 files changed, 12 insertions(+), 2 deletions(-)")]),
    asst(n5("a"), t0(22), [text("Committed as \`e27c9b4\`: the one-line model change plus two tests. Nothing else in the diff.")]),
    end(n5("te"), t0(21), 24000),
  ];

  // t6: Codex on the API project. A first turn that counts the tests, then the expiry field, stopped on a test run in progress.
  const n6 = seq(), CX = "gpt-5-codex";
  const t6Items = [
    user(n6("u"), t0(16), "How many tests does the suite have right now?"),
    asst(n6("a"), t0(15.5), [sh(n6, "pytest -q", "........................                                                 [100%]\n24 passed in 0.88s"),
      text("24 tests, all passing.")], CX),
    end(n6("te"), t0(15), 9000),
    user(n6("u"), t0(8), "Add an optional expiry date to items and a GET /items/expiring?days=7 route."),
    asst(n6("a"), t0(7.5), [text("I'll read the model and the routes, then add the field, the route and tests."),
      rd(n6, "app/models.py", "5   class Item(Base):\n6       __tablename__ = 'items'\n7       id = Column(Integer, primary_key=True)\n8       name = Column(String, nullable=False)\n9       quantity = Column(Integer, default=1)"),
      rd(n6, "app/routes/items.py", "1   from fastapi import APIRouter, Depends\n2   from sqlalchemy.orm import Session\n3   \n4   router = APIRouter(prefix='/items')\n5   \n6   @router.get('')\n7   def list_items(db: Session = Depends(get_db)):\n8       return db.query(Item).order_by(Item.name).all()")], CX),
    asst(n6("a"), t0(5), [ed(n6, "app/models.py", "    quantity = Column(Integer, default=1)\n", "    quantity = Column(Integer, default=1)\n    expires = Column(Date, nullable=True)\n"),
      ed(n6, "app/routes/items.py", "@router.get('')", "@router.get('/expiring')\ndef expiring(days: int = 7, db: Session = Depends(get_db)):\n    limit = date.today() + timedelta(days=days)\n    return db.query(Item).filter(Item.expires != None, Item.expires <= limit).order_by(Item.expires).all()\n\n\n" + "@router.get('')"),
      wr(n6, "tests/test_expiry.py", "from datetime import date, timedelta\n\n\ndef test_expiring_lists_only_items_inside_the_window(client, make_item):\n    make_item('milk', expires=date.today() + timedelta(days=2))\n    make_item('rice', expires=date.today() + timedelta(days=90))\n    names = [i['name'] for i in client.get('/items/expiring?days=7').json()]\n    assert names == ['milk']")], CX),
    asst(n6("a"), t0(1), [sh(n6, "pytest -q tests/test_expiry.py", null, "running")], CX),
  ];

  const mk = (id, name, extra, items) => ({ ...base, id, name, title: name, sid: "a" + id.slice(1), items, ...extra });
  const terminals = {
    t1: mk("t1", "Add a 7-day forecast strip", { cwd: NIX + "tidepool", project: "tidepool", account: "personal", model: "claude-sonnet-5-5", status: "running", pid: 4101, turns: 2, createdAt: t0(14), lastActiveAt: t0(0) }, t1Items),
    t2: mk("t2", "Check the production bundle size", { cwd: NIX + "tidepool", project: "tidepool", account: "work", model: "claude-sonnet-5-5", status: "needs_you", pid: 4102, turns: 2, createdAt: t0(30), lastActiveAt: t0(1),
      needs: { kind: "permission", message: "Claude needs your permission", at: t0(1), question: "Do you want to run npm run build?", options: [{ n: 1, label: "Yes", choice: "allow_once" }, { n: 2, label: "Yes, and don't ask again for npm run build commands in " + NIX + "tidepool", choice: "allow_task" }, { n: 3, label: "No", choice: "deny" }], choices: ["allow_once", "allow_task", "deny"] } }, t2Items),
    t3: mk("t3", "Fix the timezone bug in the hourly labels", { cwd: NIX + "tidepool", project: "tidepool", account: "personal", model: "claude-opus-5-5", status: "idle", pid: 4103, turns: 2, createdAt: t0(90), lastActiveAt: t0(8),
      stats: { tokens: 71000, window: 200000, pct: 36, model: "claude-opus-5-5", title: "Fix the timezone bug in the hourly labels", partial: false } }, t3Items),
    t4: mk("t4", "Add a --month filter to the report", { cwd: NIX + "ledgerline", project: "ledgerline", account: "copilot", model: M, status: "idle", pid: 4104, turns: 2, createdAt: t0(55), lastActiveAt: t0(12) }, t4Items),
    t5: mk("t5", "Reject a negative quantity on POST /items", { cwd: NIX + "pantry-api", project: "pantry-api", account: "work", model: "claude-sonnet-5-5", status: "idle", pid: 4105, turns: 2, createdAt: t0(70), lastActiveAt: t0(20) }, t5Items),
    t6: mk("t6", "Add an expiry-date field to items", { cwd: NIX + "pantry-api", project: "pantry-api", account: "codex", model: "auto", status: "running", pid: 4106, turns: 2, createdAt: t0(17), lastActiveAt: t0(0) }, t6Items),
  };

  const accounts = [
    { id: "personal", kind: "claude", label: "personal", color: "#8b7bff", default: true, who: "you@example.com" },
    { id: "work", kind: "claude", label: "work", color: "#5db8ff", default: false, signedIn: true },
    { id: "copilot", kind: "copilot", label: "GitHub Copilot", color: "#cb6adc", default: false, signedIn: true },
    { id: "copilot-work", kind: "copilot", label: "Copilot work", color: "#ff8fb1", default: false, signedIn: true },
    { id: "codex", kind: "codex", label: "OpenAI Codex", color: "#e0a458", default: false, signedIn: true },
    { id: "deepseek", kind: "api", label: "DeepSeek", color: "#4fd1c5", default: false, models: { sonnet: "deepseek-chat", opus: "deepseek-reasoner" }, modelList: ["deepseek-chat", "deepseek-reasoner"] },
  ];
  const projects = [
    { name: "tidepool", path: "/home/you/projects/tidepool", branch: "main", color: "#5db8ff" },
    { name: "ledgerline", path: "/home/you/projects/ledgerline", branch: "main", color: "#ffb84d" },
    { name: "pantry-api", path: "/home/you/projects/pantry-api", branch: "main", color: "#cb6adc" },
    { name: "fieldnotes", path: "/home/you/projects/fieldnotes", branch: "main", color: "#ff8fb1" },
  ];
  const logins = accounts.filter((a) => a.kind !== "api").map((a) => ({ id: a.id, kind: a.kind, label: a.label, color: a.color, default: a.default, source: /work$/.test(a.id) ? "file" : "builtin", folder: "~/." + a.kind + (/work$/.test(a.id) ? "-work" : ""), removable: /work$/.test(a.id), signedIn: true, who: a.who || "", org: "", sameAs: [] }));
  const clis = [{ kind: "claude", found: true, version: "2.4.1" }, { kind: "codex", found: true, version: "0.46.0" }, { kind: "copilot", found: true, version: "0.0.354" }];

  // The Terminal tab: a canned screen per chat, drawn like the tool it belongs to, caught in the middle of the same task as the chat.
  // Lines are at most 72 columns wide so they sit well in a split pane. ANSI colours as the real tools use them (dim grey results, green and red diff lines).
  const E = "\x1b[", R = E + "0m";
  const sgr = (code) => (s) => E + code + "m" + s + R;
  const dim = sgr("2"), grn = sgr("32"), red = sgr("31"), yel = sgr("33"), cyn = sgr("36"), bold = sgr("1"), org = sgr("38;5;173"), blu = sgr("34");
  const lines = (...l) => l.flat().join("\r\n") + "\r\n";
  const RULE = dim("─".repeat(72));
  const pad = (n) => String(n).padStart(4);

  // Claude Code
  const ccHead = (model, plan, cwd) => [" " + org("▐▛███▛█") + "   " + bold("Claude Code") + " " + dim("v2.1.325"), org("▝▜██████▀") + "  " + model + dim(" · " + plan), " " + org("▝▝   ▝▝") + "   " + dim(cwd), ""];
  const ccUser = (...l) => l.map((x, i) => E + "48;5;237m" + (i ? "   " : " ❯ ") + x + E + "K" + R).concat([""]);
  const ccSay = (...l) => l.map((x, i) => (i ? "  " : "● ") + x).concat([""]);
  const ccTool = (name, arg, running) => (running ? dim("●") : grn("●")) + " " + bold(name) + "(" + arg + ")";
  const ccRes = (...l) => l.map((x, i) => (i ? "     " : dim("  ⎿  ")) + x);
  const ccCtx = (n, s) => "     " + dim(pad(n) + "   " + s);
  const ccAdd = (n, s) => "     " + E + "48;5;22m" + pad(n) + " + " + s + E + "K" + R;
  const ccDel = (n, s) => "     " + E + "48;5;52m" + pad(n) + " - " + s + E + "K" + R;
  const ccWork = (time, extra) => [org("✻ Thinking…") + dim(" (" + time + " · " + (extra ? extra + " · " : "") + "esc to interrupt)"), ""];
  const ccBox = (hint) => [RULE, "❯ " + E + "7m " + R, RULE, dim("  " + hint)];
  const ccPass = (tests, file) => [dim("RUN  v2.1.8 /home/you/projects/tidepool"), "", grn("✓") + dim(" " + file), "", dim("Test Files  ") + grn("1 passed") + dim(" (1)"), dim("     Tests  ") + grn(tests + " passed") + dim(" (" + tests + ")")];
  const TIDE = "~/projects/tidepool";

  const vitestAll = (n, t) => [dim("RUN  v2.1.8 /home/you/projects/tidepool"), "",
    grn("✓") + dim(" src/lib/format.test.ts (" + t + " tests) 4ms"), grn("✓") + dim(" src/hooks/useForecast.test.ts (9 tests) 11ms"), grn("✓") + dim(" src/components/HourlyChart.test.tsx (8 tests) 38ms"), grn("✓") + dim(" src/components/CityPicker.test.tsx (4 tests) 22ms"), "",
    dim("Test Files  ") + grn("4 passed") + dim(" (4)"), dim("     Tests  ") + grn(n + " passed") + dim(" (" + n + ")")];

  const t1Screen = lines(ccHead("Sonnet 5.5", "Claude Pro", TIDE),
    ccUser("Add a 7-day forecast strip under the hourly chart, and cover", "it with a vitest test."),
    ccSay("I'll start with how the hourly chart gets its data."),
    ccTool("Read", "src/components/HourlyChart.tsx"), ccRes(dim("Read 8 lines")), "",
    ccTool("Read", "src/hooks/useForecast.ts"), ccRes(dim("Read 42 lines")), "",
    ccTool("Search", "pattern: \"daily\", path: \"src\""), ccRes(dim("Found 3 lines")), "",
    ccSay("The hook already returns seven days, so the strip only needs a", "component, a test and a place in the layout."),
    ccTool("Write", "src/components/DailyStrip.tsx"), ccRes(dim("Wrote 15 lines to src/components/DailyStrip.tsx")),
    ["     " + dim("  1 import { useForecast } from '../hooks/useForecast';"), "     " + dim("  2 "), "     " + dim("  3 const weekday = (iso: string) => new Date(iso).toLocaleDa…"), "     " + dim("    … +12 lines (ctrl+r to expand)")], "",
    ccTool("Write", "src/components/DailyStrip.test.tsx"), ccRes(dim("Wrote 7 lines to src/components/DailyStrip.test.tsx")), "",
    ccTool("Update", "src/App.tsx"), ccRes(dim("Updated src/App.tsx with 1 addition")),
    ccCtx(10, "        <CityPicker value={city} onChange={setCity} />"), ccCtx(11, "        <HourlyChart city={city} />"), ccAdd(12, "        <DailyStrip city={city} />"), ccCtx(13, "      </main>"), "",
    ccTool("Bash", "npx tsc --noEmit"), ccRes(dim("(No content)")), "",
    ccTool("Bash", "npx vitest run src/components/DailyStrip.test.tsx", true), ccRes(dim("Running…")), "",
    ccWork("6m 0s", "↑ 1.2k tokens"), ccBox("⏵⏵ accept edits on (shift+tab to cycle)"));

  const t2Screen = lines(ccHead("Sonnet 5.5", "Claude Team", TIDE),
    ccUser("Build the app and tell me how big the main bundle is now."),
    ccSay("I'll check the build script and the Vite config first, then run", "the build."),
    ccTool("Read", "package.json"), ccRes(dim("Read 16 lines")), "",
    ccTool("Read", "vite.config.ts"), ccRes(dim("Read 7 lines")), "",
    ccTool("Bash", "npm run build", true), ccRes(dim("Waiting for permission…")), "",
    RULE, " " + bold("Bash command"), "", "   npm run build", "   " + dim("Build the production bundle"), "",
    " Do you want to proceed?", " " + cyn("❯ 1. Yes"), "   2. Yes, and don’t ask again for: npm run build *", "   3. No", "", dim(" Esc to cancel · Tab to amend"));

  const t3Screen = lines(ccHead("Opus 5.5", "Claude Pro", TIDE),
    ccUser("Good. Cover the clock change in March too, then commit it."),
    ccSay("I'll add a test for the day the clocks change in New York."),
    ccTool("Update", "src/lib/format.test.ts"), ccRes(dim("Updated src/lib/format.test.ts with 5 additions")),
    ccCtx(3, "describe('formatHour', () => {"), ccAdd(4, "  it('keeps the hour right across a clock change', () => {"), ccAdd(5, "    expect(formatHour('2026-03-08T06:30:00Z', 'America/N…"), ccAdd(6, "  });"), ccCtx(7, "  it('uses the city timezone', () => {"), "",
    ccTool("Bash", "npx vitest run"), ccRes(...vitestAll(27, 7)), "",
    ccTool("Bash", "git commit -am \"fix(hourly): label hours in the city's timezone\""), ccRes(dim("[main 8c41f2e] fix(hourly): label hours in the city's timezone"), dim("4 files changed, 21 insertions(+), 3 deletions(-)")), "",
    ccTool("Bash", "git log --oneline -5"),
    ccRes(yel("8c41f2e") + dim(" fix(hourly): label hours in the city's timezone"), yel("d03b9a1") + dim(" feat(picker): remember the last city"), yel("51e7c4b") + dim(" test: cover the 12-hour clock"), yel("a9f20d6") + dim(" feat(chart): smooth the temperature line"), yel("3b8e117") + dim(" chore: update vite to 6")), "",
    ccSay("All set. The clock-change test passes and the work is committed", "as 8c41f2e.", "", "  - formatHour takes the timezone as a second argument", "  - two tests: Tokyo hours, and the New York clock change", "  - 27 tests pass"),
    ccBox("? for shortcuts"));

  // GitHub Copilot
  const vis = (s) => [...s.replace(/\x1b\[[0-9;]*[mK]/g, "")].length;
  const boxRow = (s, inner) => dim("│") + " " + s + " ".repeat(Math.max(0, inner - 1 - vis(s))) + dim("│");
  const boxTop = (inner) => dim("╭" + "─".repeat(inner) + "╮"), boxBot = (inner) => dim("╰" + "─".repeat(inner) + "╯");
  const cpHead = ["", " " + boxTop(46), " " + boxRow(bold("GitHub Copilot") + dim(" v0.0.354"), 46), " " + boxRow(dim("Describe a task to get started."), 46), " " + boxBot(46), ""];
  const cpTool = (verb, arg) => grn("●") + " " + verb + " " + arg;
  const cpRes = (...l) => l.map((x, i) => "  " + dim((i ? "  " : "└ ") + x));
  const t4Screen = lines(cpHead,
    " > Add a --month option to the report command so I can see just one", "   month of the budget.", "",
    cpTool("Read", "src/report.rs"), cpRes("48 lines read"), "",
    cpTool("Edit", "src/report.rs"), cpRes("File src/report.rs updated with changes."),
    "     " + dim("14  ") + "  #[derive(Parser)]", "     " + dim("19  ") + "      pub category: Option<String>,", E + "48;5;22m" + "     +    /// Only this month, as YYYY-MM" + E + "K" + R, E + "48;5;22m" + "     +    #[arg(long)]" + E + "K" + R, E + "48;5;22m" + "     +    pub month: Option<String>," + E + "K" + R, "     " + dim("20  ") + "  }", "",
    cpTool("Run", "cargo build"), cpRes("   Compiling ledgerline v0.4.0 (~/projects/ledgerline)", "    Finished dev [unoptimized + debuginfo] target(s) in 3.82s"), "",
    cpTool("Run", "cargo test"), cpRes("running 11 tests", "test csv::tests::parses_quoted_fields ... " + grn("ok"), "test budget::tests::sums_by_category ... " + grn("ok"), "test report::tests::month_filter_keeps_only_that_month ... " + grn("ok"), "test report::tests::month_filter_rejects_bad_input ... " + grn("ok"), "", "test result: " + grn("ok") + dim(". 11 passed; 0 failed; 0 ignored")), "",
    grn("●") + " The build is clean and all 11 tests pass. " + bold("--month 2026-03") + " now", "  shows only March.", "",
    " " + boxTop(68), " " + boxRow("> " + E + "7m " + R + dim(" Enter @ to mention files or / for commands"), 68), " " + boxBot(68), dim("  Ctrl+c Exit · Ctrl+r Expand recent") + "           " + dim("Claude Sonnet 5.5 (1x)"));

  const t5Screen = lines(ccHead("Sonnet 5.5", "Claude Max", "~/projects/pantry-api"),
    ccUser("POST /items accepts a quantity of -3. Reject it with a 422 and", "add a test."),
    ccSay("The request model has no bounds on quantity. I'll constrain it", "there, so FastAPI answers 422 by itself."),
    ccTool("Read", "app/schemas.py"), ccRes(dim("Read 8 lines")), "",
    ccTool("Update", "app/schemas.py"), ccRes(dim("Updated app/schemas.py with 1 addition and 1 removal")),
    ccCtx(5, "class ItemIn(BaseModel):"), ccCtx(6, "    name: str"), ccDel(7, "    quantity: int = 1"), ccAdd(7, "    quantity: int = Field(1, ge=1, le=10_000)"), ccCtx(8, "    expires: date | None = None"), "",
    ccTool("Update", "tests/test_items.py"), ccRes(dim("Updated tests/test_items.py with 10 additions")),
    ccAdd(12, "def test_rejects_negative_quantity(client):"), ccAdd(13, "    r = client.post('/items', json={'quantity': -3})"), ccAdd(14, "    assert r.status_code == 422"), "",
    ccTool("Bash", "pytest -q"), ccRes(grn("........................") + dim("                         [100%]"), grn("24 passed") + dim(" in 0.91s")), "",
    ccTool("Bash", "git diff HEAD~1 --stat"), ccRes(dim(" app/schemas.py      |  4 ++--"), dim(" tests/test_items.py | 10 ++++++++++"), dim(" 2 files changed, 12 insertions(+), 2 deletions(-)")), "",
    ccSay("Committed as e27c9b4: the one-line model change plus two tests.", "Nothing else in the diff."),
    ccBox("? for shortcuts"));

  // OpenAI Codex
  const cxBox = (...l) => [boxTop(52)].concat(l.map((x) => boxRow(x, 52)), [boxBot(52)]);
  const cxUser = (...l) => l.map((x, i) => E + "48;5;237m" + (i ? "  " : "› ") + x + E + "K" + R).concat([""]);
  const cxDot = (s) => "• " + s;
  const cxSub = (...l) => l.map((x, i) => "  " + dim((i ? "  " : "└ ") + x));
  const t6Screen = lines(cxBox(bold(">_ OpenAI Codex") + dim(" (v0.46.0)"), "", dim("model:     ") + "gpt-5-codex medium" + dim("   /model to change"), dim("directory: ") + "~/projects/pantry-api"), "",
    cxUser("Add an optional expiry date to items and a GET", "/items/expiring?days=7 route."),
    cxDot("I'll read the model and the routes, then add the field, the route"), "  and tests.", "",
    cxDot(bold("Explored")), cxSub("Read models.py", "Read routes/items.py"), "",
    cxDot(bold("Edited") + " app/models.py " + dim("(") + grn("+1") + " " + red("-0") + dim(")")),
    "    " + dim("8  ") + "    name = Column(String, nullable=False)", "    " + dim("9  ") + "    quantity = Column(Integer, default=1)", "    " + E + "48;5;22m" + "10 +    expires = Column(Date, nullable=True)" + E + "K" + R, "",
    cxDot(bold("Edited") + " app/routes/items.py " + dim("(") + grn("+6") + " " + red("-0") + dim(")")),
    "    " + dim(" 5  "), "    " + E + "48;5;22m" + " 6 +def expiring(days: int = 7, db: Session = Depends(get_db)):" + E + "K" + R, "    " + E + "48;5;22m" + " 7 +    limit = date.today() + timedelta(days=days)" + E + "K" + R, "    " + E + "48;5;22m" + " 8 +    return db.query(Item).filter(Item.expires <= limit).all()" + E + "K" + R, "    " + dim("   …"), "",
    cxDot(bold("Added") + " tests/test_expiry.py " + dim("(") + grn("+7") + " " + red("-0") + dim(")")), "",
    cxDot(bold("Running") + " pytest -q tests/test_expiry.py"), cxSub("collecting ..."), "",
    org("◦ Working") + dim(" (8m 00s • esc to interrupt)"), "",
    E + "48;5;237m" + "▌ Ask Codex to do anything" + E + "K" + R, "", dim("  ⏎ send   ⌃J newline   ⌃T transcript   ⌃C quit        92% context left"));

  const more = moreChats.build(now);
  Object.assign(terminals, more.terminals);
  const screens = { ...more.screens, t1: t1Screen, t2: t2Screen, t3: t3Screen, t4: t4Screen, t5: t5Screen, t6: t6Screen };
  // one Claude Code session somebody started in an ordinary terminal, outside Byx: Fleet lists it, and Take over opens it here
  const outside = [{ sid: "9a0f0c1e-0000-4000-8000-000000000001", pid: 6240, account: "personal", cwd: NIX + "fieldnotes", name: "Tidy the search index", startedAt: t0(34), entrypoint: "cli" }];
  return { projects, accounts, accountsApi: accounts, logins, clis, terminals, screens, outside };
}

module.exports = { build };
