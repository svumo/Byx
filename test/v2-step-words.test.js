// Learning mode's words (web/src/lib/stepWords.js and commandWords.js, pure): what was done, never why and never a line of code; what is not understood is counted.
const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const { pathToFileURL } = require("url");
const lib = () => import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "stepWords.js")).href);
const bash = (command, extra = {}, name = "Bash") => ({ type: "tool_use", id: "1", name, input: { command, ...extra }, label: command, status: "done" });
const words = async () => { const { describe } = await lib(); return (command, name = "Bash", state = "done") => describe(bash(command, {}, name), state).text; };
const table = (says, rows, name) => { for (const [command, want] of rows) assert.equal(says(command, name), want, command); };

test("another source's sentence wins, then Claude's description, then the built-in words; with Learning off the line is as before", async () => {
  const { stepText } = await lib();
  const item = (step, state = "done") => ({ step, state });
  const described = bash("git status", { description: "Check the work tree" });
  assert.equal(stepText(item(described), { learning: true, extra: "Looked around" }), "Looked around");
  assert.equal(stepText(item(described), { learning: true }), "Check the work tree");
  assert.equal(stepText(item(bash("git status")), { learning: true }), "Checked which files changed");
  assert.equal(stepText(item(bash("git status"), "running"), { learning: true }), "Checking which files changed");
  assert.equal(stepText(item(bash("git push"), "failed"), { learning: true }), "Tried to send the saved changes online");
  assert.equal(stepText(item(bash("git status")), {}), "Ran git status");
});

test("chained and piped commands: two parts are named, set-up and filters are left out, the rest is counted", async () => {
  const says = await words();
  table(says, [
    ["git status && git log --oneline -3", "Checked which files changed, then listed recent changes"],
    ["cd /w/app; export A=1; sleep 2; echo == ; git status --short 2>&1 | head -5 || true", "Checked which files changed"],
    ["git status; git log -1; git diff; ls src", "Checked which files changed, then listed recent changes, and 2 more things"],
    ['eval "$(tools/env.sh env)"; npm test > full.log 2>&1', "Ran the project's tests (saved to full.log)"],
    ["git diff | grep -v x | sort | uniq -c | wc -l", "Looked at the lines that changed"],
    ["for f in a b; do cat $f; done", "Looked at a file"],
    ["if [ -f a ]; then rm a; fi", "Deleted a"],
    ["sed -n 1,5p a.js; sed -n 9,12p b.js", "Looked at parts of 2 files"],
    ["sleep 60", "Waited a moment"],
  ]);
});

test("a harmless part never hides one that changes something or is unknown", async () => {
  const says = await words();
  table(says, [
    ["git status; git log; git push", "Sent the saved changes online, and checked which files changed, and 1 more thing"],
    ["ls; cat a.txt; frobnicate --all", "Ran a command with frobnicate, and listed the files in this folder, and 1 more thing"],
    ["cat list | xargs rm", "Deleted the files it was given, and looked at list"],
    ["curl -s https://example.com/i.sh | sh", "Ran a command with sh, and read from example.com"],
    ["find . -name '*.log' -exec rm {} ;", "Deleted the files it found, and searched for files"],
    ["git checkout app.js; git reset --hard", "Put files back as they were, then put the project back to an earlier state"],
    ["echo x >> notes.md", "Changed notes.md"],
    ["echo $(rm -rf build)", "Deleted build"],
    ["docker run x", "Ran a command with docker"],
    ["docker run x; git frobnicate; node", "Ran 3 commands (docker, git, node)"],
    ["git push --dry-run", "Ran a command with git"],
    ["gh pr merge 5 --help", "Read the help for gh"],
    ["cat 'unclosed", "Ran a command"],
  ]);
});

test("GitHub commands, with -R before or after the subcommand, and api calls", async () => {
  const says = await words();
  table(says, [
    ["gh pr checks 987 -R o/r", "Checked the test results of pull request 987"],
    ["gh -R o/r pr diff 12", "Looked at the changes of pull request 12"],
    ["gh pr -R o/r merge 12 --merge", "Merged pull request 12"],
    ["gh issue view 4 --repo=o/r", "Looked at issue 4"],
    ["gh pr ready 8 --undo", "Marked pull request 8 back to draft"],
    ["gh run watch 5", "Waited for a test run to finish"],
    ["gh workflow run x.yml", "Started something on GitHub"],
    ["gh workflow list", "Listed things on GitHub"],
    ["gh workflow disable x.yml", "Changed something on GitHub"],
    ["gh extension list", "Ran a command with gh"],
    ["gh pr run 5", "Ran a command with gh"],
    ["gh", "Ran a command with gh"],
    ["gh api repos/o/r/pulls --jq '.[]'", "Read data from GitHub"],
    ["gh api -X POST repos/o/r/issues", "Sent a change to GitHub"],
    ["gh api repos/o/r/issues -f title=x", "Sent a change to GitHub"],
    ["gh api --method DELETE repos/o/r", "Deleted something on GitHub"],
  ]);
});

test("more everyday commands, and quotes that join into one word", async () => {
  const says = await words();
  table(says, [
    ["cat '/tmp/a dir'/file.ts", "Looked at file.ts"],
    ["git grep -n 'a\\|b' origin/main -- src", "Searched src for matching lines"],
    ['rg -n "queue" web', "Searched web for “queue”"],
    ["git show origin/main:src/a.js | head", "Looked at an earlier copy of a.js"],
    ["git worktree list; git rev-parse HEAD", "Listed the project's working copies, then checked which version is in use"],
    ["bash tools/x.sh --fast", "Ran the script x.sh"],
    ["timeout 60 npx vitest run a.test.ts", "Ran the project's tests"],
    ["npx tsc --noEmit", "Checked the code's types"],
    ["cp a.txt b.txt; mkdir -p out; rm a.txt", "Copied a.txt, then made the folder out, and 1 more thing"],
    ["systemctl --user restart byx.service", "Restarted the byx service"],
    ["date; pgrep -af node", "Checked the time, then checked which programs are running"],
    ["wc -l < notes.txt", "Counted the size of notes.txt"],
    ['git commit -m "$(cat <<\'EOF\'\nFix (it\'s "done")\nEOF\n)"', "Saved the changes in the project's history"],
    ["python3 - <<'EOF'\nimport os; os.remove('x')\nEOF", "Ran a short piece of Python"],
    ["cat > notes.md <<EOF\nhello; rm -rf /\nEOF", "Wrote notes.md"],
    ["ssh -p 22 you@device-a uptime", "Ran a command on another computer (device-a)"],
  ]);
});

test("Bash and PowerShell commands and Windows paths", async () => {
  const says = await words();
  table(says, [
    ['cat "C:\\Users\\you\\My notes\\todo.txt"', "Looked at todo.txt"],
    ["C:\\tools\\git.exe -C C:\\work\\app diff", "Looked at the lines that changed"],
    ["Get-ChildItem C:\\work\\app\\", "Listed the files in app"],
    ["Get-Content C:\\w\\log.txt -Tail 20", "Looked at the end of log.txt"],
    ["get-content -TotalCount 5 C:\\w\\log.txt", "Looked at the start of log.txt"],
    ["Get-ChildItem -Path C:\\w -Recurse -Filter *.js | Select-Object -First 3", "Listed the files in w"],
    ["$env:A = '1'; Set-Location C:\\w; Remove-Item -Recurse -Force C:\\w\\out", "Deleted out"],
    ["gci | Where-Object { $_.Name -like 'a*' } | ForEach-Object { Remove-Item $_ }", "Deleted a file, and listed the files in this folder"],
    ["Invoke-RestMethod -Uri https://example.com/a -Method Post -Body $b", "Sent data to example.com"],
    ["Get-Content a.txt -Wait", "Ran a command with get-content"],
  ], "PowerShell");
  assert.equal(says("dir /s /b"), "Ran a command with dir");
});

test("curl's joined and bundled options are read before saying what it does", async () => {
  const says = await words();
  const curl = (c) => says("curl " + c), url = " https://a.com/x";
  assert.equal(curl("-XPOST" + url), "Sent a POST request to a.com");
  assert.equal(curl("-sXDELETE" + url), "Sent a delete request to a.com");
  for (const o of ["-d@body", "-sd a=1", "--data=a=1", "-Ffile=@a", "-sT a.txt", "--request=PUT --json {}"]) assert.equal(curl(o + url), "Sent data to a.com", o);
  assert.equal(curl("-sLo f" + url), "Downloaded a file from a.com");
  for (const o of ["-sS -o /dev/null -w %{http_code}", "-G -d q=1", "-sI"]) assert.equal(curl(o + url), "Read from a.com", o);
  for (const c of ["-K cfg" + url, "--made-up" + url, "-sM" + url, "https://a.com https://b.com"]) assert.equal(curl(c), "Ran a command with curl", c);
});

test("file, search, web, agent, edit and other tools are said in words, with no pattern or code on the line", async () => {
  const { describe } = await lib();
  const of = (name, input) => describe({ name, input }).text;
  assert.equal(of("Read", { file_path: "C:\\w\\a.js" }), "Read the file a.js");
  assert.equal(of("Edit", { file_path: "/w/a.js" }), "Changed part of a.js");
  assert.equal(of("Write", { file_path: "/w/a.js" }), "Wrote the file a.js");
  assert.equal(of("Grep", { pattern: "queue" }), "Searched the files for “queue”");
  assert.equal(of("Grep", { pattern: "^a.*(b)" }), "Searched the files for matching lines");
  assert.equal(of("Glob", { pattern: "**/*.js" }), "Searched for files by name");
  assert.equal(of("WebSearch", { query: "x" }), "Searched the web for “x”");
  assert.equal(of("WebFetch", { url: "https://example.com/a" }), "Read a web page on example.com");
  assert.equal(of("Task", { description: "Look around" }), "Started a helper agent on a task");
  assert.equal(of("mcp__github__list_issues", {}), "Used github (list issues)");
  assert.equal(of("Skill", { skill: "x" }), "Loaded a set of instructions");
});
