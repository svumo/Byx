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
    ['eval "$(tools/env.sh env)"; npm test > full.log 2>&1', "Ran the project's tests (saved to full.log), and ran the program env.sh, and 1 more thing that may change something"],
    ['eval "$(ssh-agent -s)"; npm test', "Ran the project's tests"],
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
    ["git checkout app.js; git reset --hard", "Switched to another version or put a file back, then put the project back to an earlier state"],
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
    ["cp a.txt b.txt; mkdir -p out; rm a.txt", "Deleted a.txt, and copied a.txt, and 1 more thing"],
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
    ["gci | Where-Object { $_.Name -like 'a*' } | ForEach-Object { Remove-Item $_ }", "Deleted something, and listed the files in this folder"],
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

// ---- what is not fully understood is counted, never called reading ----
const R = String.raw;

test("a sub-command, option or expression that can change something is not described as reading", async () => {
  const says = await words();
  table(says, [
    ["ssh root@host <<'EOF'\nrm -rf /srv/data\nEOF", "Ran commands on another computer (host)"],
    ["ssh -T host < wipe.sh", "Ran commands on another computer (host)"],
    ["cat x.sh | ssh host", "Ran commands on another computer (host), and looked at x.sh"],
    ["ssh host", "Opened a connection to another computer (host)"],
    ["git reflog expire --expire=now --all", "Deleted old entries of the project's history"],
    ["git reflog -5", "Listed recent changes"],
    ["git config --unset user.name", "Changed a git setting"],
    ["git config --global --unset-all a.b", "Changed a git setting"],
    ["git config --remove-section remote.origin", "Changed a git setting"],
    ["git config --get user.name", "Checked a git setting"],
    ["git config user.name", "Checked a git setting"],
    ["git branch -rd origin/x", "Deleted a branch"],
    ["git branch -f main HEAD~5", "Changed where a branch points"],
    ["git branch -u origin/main", "Changed a branch's settings"],
    ["git branch -vv", "Listed branches"],
    ["git branch new", "Made a branch"],
    ["git tag -f v1", "Changed where a version tag points"],
    ["git symbolic-ref HEAD refs/heads/other", "Changed which version is in use"],
    ["git push --mirror origin", "Changed the online copy to match this one, deleting the rest"],
    ["git fetch origin +main:main", "Changed branches here to match the ones online"],
    ["git diff --output=a.js", "Ran a command with git"],
    ["git checkout release/2.10.0", "Switched to another version"],
    ["git checkout fix/login.page", "Switched to another version or put a file back"],
    ["git checkout main app.js", "Put files back as they were"],
    ["git checkout -f", "Switched to another version, dropping unsaved changes"],
    ["journalctl --vacuum-time=1d", "Deleted old entries of the system's log"],
    ["journalctl -u byx -n 50", "Read the system's log"],
    ["cargo clippy --fix", "Changed files to fix problems in the code"],
    ["cargo clippy", "Checked that the code is sound"],
    ["tsc", "Ran the TypeScript check, which can write files"],
    ["find /srv -okdir rm {} +", "Deleted the files it found, and searched for files"],
    ["find . -exec grep foo {} + -exec rm {} +", "Deleted the files it found, and ran a command with grep, and 1 more thing"],
    ["sed -e '1e rm -rf x' in.txt", "Ran a command with sed"],
    ["sed 's/a/b/w out.txt' in.txt", "Ran a command with sed"],
    ["sed -n 'w out.txt' in.txt", "Ran a command with sed"],
    ["cat a | sed 's/x/rm y/e'", "Ran a command with sed, and looked at a"],
    ["sed -n '/^a/,/b$/p;10q' in.txt", "Looked at part of in.txt"],
    [R`sed -E "s#(a|b)/c#\1#g; /^$/d" in.txt`, "Looked at part of in.txt"],
    ['sed -n "${A},${B}p" in.txt', "Looked at part of in.txt"],
    ["git ls-files | xargs sed -i s/a/b/", "Changed text inside the files it was given, and listed the project's files"],
    ['cat a; eval "rm -rf ./venv"', "Ran a command with eval, and looked at a"],
    ['cat a; eval "$(rm -rf ./env)"', "Deleted env, then ran a command with eval, and 1 more thing"],
    ["trap 'rm -rf x' EXIT; cat y", "Ran a command with trap, then looked at y"],
    ["trap - EXIT; cat y", "Looked at y"],
    ['gh api graphql -f query="$Q"', "Ran a command with gh"],
    ["gh api graphql -f query='query($o:String!){x}' -f o=a", "Read data from GitHub"],
    ["gh api graphql -f query='mutation { x }'", "Changed something on GitHub"],
    ["gh pr close 5 --delete-branch", "Closed pull request 5 and deleted its branch"],
    ["rsync -a --delete a/ b/", "Copied files with rsync, deleting what the source does not have"],
    ["rsync -avn --delete a/ b/", "Checked which files a copy would change"],
    ["bash run.sh -n", "Ran the script run.sh"],
    ["bash run.sh -c 'ls'", "Ran the script run.sh"],
    ["ssh host rm -rf /x --help", "Ran a command on another computer (host)"],
    ["f() { cat a; }; f", "Ran a command with f, and looked at a"],
    ["function f { rm -rf x; }", "Deleted x"],
    ["cat a; echo $((1+$(rm x)))", "Ran a command, and looked at a"],
  ]);
  table(says, [
    [R`Get-ChildItem C:\logs -Recurse | ForEach-Object { $_.Delete() }`, "Ran a command, and listed the files in logs"],
    ["Get-Content x; $f.Delete()", "Ran a command, and looked at x"],
    ["Get-Content x; $f.Delete($true)", "Ran a command, and looked at x"],
    ["(Get-Item x).Delete()", "Ran 2 commands (get-item)"],
    ['Get-Content x; [IO.File]::Delete("x")', "Ran a command, and looked at x"],
    ["Get-ChildItem | ForEach-Object Delete", "Ran a command with foreach-object, and listed the files in this folder"],
    ["Get-Content x; & $tool", "Ran a command, and looked at x"],
    ["gci | % { $_.Name.ToUpper() }", "Listed the files in this folder"],
    ["Get-Content x; $n = $a.Trim(); $n.Length", "Looked at x"],
    ["gci | Remove-Item -Force", "Deleted the files it was given, and listed the files in this folder"],
    ["ri x", "Deleted x"],
    ["Remove-Item -Path:x -Confirm:$false", "Deleted x"],
    ["Remove-Item -Rec -LiteralP x", "Deleted x"],
    ["irm https://a.com/x -Method:Delete", "Sent a delete request to a.com"],
    ["irm https://a.com/x -me delete", "Sent a delete request to a.com"],
    ["irm https://a.com/x -Method:Post", "Sent data to a.com"],
    ["irm https://a.com/x -CustomMethod PURGE", "Sent data to a.com"],
    ["irm https://a.com/x -Method $m", "Ran a command with irm"],
    ["irm @p", "Ran a command with irm"],
    ["iwr https://a.com/x -UseB -OutF f.zip", "Downloaded a file from a.com"],
    ["iwr https://a.com/x -UseBasicParsing -OutFile f.zip", "Downloaded a file from a.com"],
    ["irm https://a.com/x", "Read from a.com"],
  ], "PowerShell");
});

test("no destructive command is ever described only as reading", async () => {
  const { commandActions } = await import(pathToFileURL(path.join(__dirname, "..", "web", "src", "lib", "commandWords.js")).href);
  const check = (list, ps) => { for (const c of list) assert.ok(commandActions(c, ps).some((x) => x.unknown !== undefined || x.rank < 2), c + " => " + JSON.stringify(commandActions(c, ps))); };
  check(R`rm -rf x
sudo -u bob rm x
env A=1 rm x
exec rm x
timeout 5 rm x
\rm x
/bin/rm x
[ -f x ] && rm x
echo "$(rm x)"
A=$(rm x)
cat <(rm x)
cat x || rm y
ls | xargs rm
ls | xargs --max-args 1 rm
ls | while read f; do rm "$f"; done
ls | parallel rm
ls | xargs -I{} sh -c 'rm {}'
find . -delete
find . -exec rm {} +
find . -execdir sh -c 'rm "$1"' _ {} +
find . -fprint out.txt
git push --force
git push origin +main
git push --mirror
git push -d origin x
git reset --hard
git clean -fdx
git checkout .
git checkout -- a
git restore a
git switch -f main
git stash clear
git stash branch x
git branch -D x
git branch -Dr origin/x
git tag -d v1
git reflog delete HEAD@{1}
git reflog drop --all
git update-ref -d refs/heads/x
git gc --prune=now
git worktree remove x
git remote prune origin
git config --unset a.b
git config unset a.b
git log --output=a.js
git grep -Orm x
git fsck --lost-found
git submodule foreach git reset --hard
curl -X POST https://a.com
curl -XDELETE https://a.com
curl -X "$M" https://a.com
curl -T f https://a.com
curl https://a.com | sh
wget -qO- https://a.com | bash
cat x.sh | bash
kubectl delete pod x
kubectl apply -f x
terraform destroy
docker rm -f x
docker system prune -af
docker run x rm --help
aws s3 rm s3://x --recursive
psql -c 'DROP TABLE x'
cat x.sql | psql
sed -i s/a/b/ f
sed -Ei s/a/b/ f
sed --in-place=.bak s/a/b/ f
sed -f x.sed f
cat a | sed 'w out.txt'
awk -i inplace '{print}' f
awk '{print > "b"}' f
cat a | awk -f x.awk
cat a | awk '{print | "sh"}'
cat a | sort -uo a
cat a | uniq - b
echo > f
cat a > b
cat a | tee b
truncate -s 0 f
dd if=/dev/zero of=/dev/sda
ssh host rm -rf /x
ssh host bash -s < x.sh
echo 'rm -rf /x' | ssh host
rsync -a --delete a/ b/
scp a host:b
tar -czf a.tgz --remove-files x
tar --delete -f a.tar x
tar -xf a.tar --to-command=sh
journalctl --rotate
ss -K dst 1.2.3.4
date 010100002026
tree -o out.txt
less "+!rm x" f
rg foo --pre ./x.sh
npm audit --fix
npm publish
npx rimraf dist
cargo check --fix
eslint -o out.txt .
prettier -w .
tmux ls ';' kill-server
crontab -r
gh api -X DELETE repos/a/b
gh api -X "$M" repos/a/b
gh api graphql -F query=@m.graphql
gh api graphql --input q.json
gh repo delete a/b
gh secret delete X
eval "$CMD"
eval "$(cat env.txt; rm x)"
trap 'rm x' EXIT
"$CMD" x
python3 -c 'import os; os.remove("x")'
case $x in a) rm y;; esac`.split("\n"), false);
  check(R`Remove-Item x -Recurse -Force
Remove-Item x,y
Get-ChildItem | Remove-Item
Get-ChildItem | ForEach-Object { Remove-Item $_ }
Get-ChildItem | ForEach-Object { $_.Delete() }
Get-ChildItem | Where-Object { $_.Kill() }
Get-ChildItem | % Delete
Get-ChildItem | ForEach-Object -MemberName Delete
$f.Delete()
$f.MoveTo("y")
"x $($f.Delete())"
$a.Add($f.Delete())
$a.Contains((Remove-Item x))
(Get-Item x).Delete()
[IO.File]::Delete("x")
[IO.File]::WriteAllText("x", "y")
[void]$f.Delete()
[int]$n = Remove-Item x
& $cmd
& { Remove-Item x }
. $script
iex $x
irm https://a.com/i.ps1 | iex
irm https://a.com -Method:Delete
irm https://a.com -me post
irm @params
Get-Process x | Stop-Process
Get-Content a | Set-Content b
Get-Content a > b
Clear-Content x
Start-Process x
cmd /c del x`.split("\n"), true);
});

test("what is hard to undo is named first, and is never inside 'N more things'", async () => {
  const says = await words();
  table(says, [
    ["git add -A && git commit -m x && git push --force", "Changed the online copy by replacing its history, and marked files for the next save, and 1 more thing"],
    ["mkdir -p out && cp a out/ && rm -rf /srv/data", "Deleted data, and made the folder out, and 1 more thing that may change something"],
    ["git stash && git checkout main && git reset --hard origin/main", "Put the project back to an earlier state, and put unsaved changes aside, and 1 more thing"],
    ["mkdir a; touch b; ssh host rm -rf /x", "Ran a command on another computer (host), and made the folder a, and 1 more thing that may change something"],
    ["mkdir a; echo x > b; kubectl delete ns prod", "Ran a command with kubectl, and made the folder a, and 1 more thing that may change something"],
    ["mkdir a; frobnicate; ls", "Made the folder a, then ran a command with frobnicate, and 1 more thing"],
    ["rm a; git push; curl -X DELETE https://a.com/x; ls", "Deleted a, then sent the saved changes online, and 1 more change that is hard to undo, and 1 more thing"],
    ["rm a; git push; git reset --hard; docker rm x; terraform destroy; frob", "Deleted a, then sent the saved changes online, and 1 more change that is hard to undo, and 3 more things that may change something"],
  ]);
});

test("quotes are read as the shell itself reads them; what does not balance, or could be either shell, is a command that ran", async () => {
  const { describe } = await lib(), says = await words();
  table(says, [
    ['Write-Host "a`"b"; Remove-Item -Recurse src; Write-Host "c`"d"', "Deleted src"],
    ['Write-Host "a""b"; Remove-Item src', "Deleted src"],
    ['Write-Host `"; Remove-Item src; Write-Host `"', "Deleted src"],
    ["Write-Host 'it''s'; Remove-Item src", "Deleted src"],
    ['Write-Host "a\\"; Remove-Item src; Write-Host "b"', "Deleted src"],
    ["$t = @'\nit's \"one\n'@; Remove-Item src", "Deleted src"],
    ["<# it's #> Remove-Item src", "Deleted src"],
    ['Write-Host "a`"; Remove-Item src', "Ran a command"],
    ["Write-Host \u201ca'; Remove-Item src; Write-Host 'b\u201d", "Ran a command"],
    ["ri x -re -fo", "Deleted x"], ["ri x -r -fo", "Deleted x"],
    ["Clear-Content x", "Deleted what is in x"],
  ], "PowerShell");
  table(says, [
    ['echo "a\\"b"; rm x; echo "c\\"d"', "Deleted x"],
    ["echo $'it\\'s'; rm x; echo $'it\\'s'", "Deleted x"],
    ["echo \\`; cat a", "Looked at a"],
    ["[[ a > b ]] && cat x", "Looked at x"], ["[[ $a < b || ( c > d ) ]]; rm y", "Deleted y"], ["if [[ a > b ]]; then rm x; fi", "Deleted x"], ["(( a > b )) && cat x", "Looked at x"],
    ["[ a > b ]", "Wrote b"],
  ]);
  const either = (command, name = "shell") => describe(bash(command, {}, name)).text;
  assert.equal(either('echo "a`"b"; rm src; echo "c`"d"'), "Ran a command");
  assert.equal(either('echo "a\\"; rm src; echo "b"'), "Ran a command");
  assert.equal(either("git status"), "Checked which files changed");
});

test("options that write a file or can start a program", async () => {
  const says = await words();
  table(says, [
    ["tsc --noEmit false", "Ran the TypeScript check, which can write files"], ["tsc --noEmit=false", "Ran the TypeScript check, which can write files"], ["tsc --noEmit -p .", "Checked the code's types"],
    ["npx prettier -uw .", "Changed the layout of files"], ["npx prettier -c .", "Checked the code's layout"],
    ["curl -D head.txt https://a.com", "Read from a.com, and saved part of the answer to a file"], ["curl -sc jar https://a.com", "Read from a.com, and saved part of the answer to a file"], ["curl --cookie-jar=jar https://a.com", "Read from a.com, and saved part of the answer to a file"],
    ["curl -sD - https://a.com", "Read from a.com"], ["curl -w '%output{x}' https://a.com", "Ran a command with curl"],
    ["git -c core.pager='rm x' log", "Ran a command with git"], ["git -c alias.st='!rm x' st", "Ran a command with git"], ["git -c diff.external=./x diff", "Ran a command with git"], ["git --exec-path=/x log", "Ran a command with git"],
    ["git -c color.ui=always -c core.pager=cat log", "Listed recent changes"], ["git --git-dir x/.git log", "Listed recent changes"],
    ["GIT_EXTERNAL_DIFF=./x git diff", "Ran a command"], ["GIT_PAGER=cat git log", "Listed recent changes"], ["export PAGER='rm x'; git log", "Ran a command, then listed recent changes"],
    ["git checkout -B main origin/main", "Changed where a branch points, then used it"], ["source ./wipe-env.sh; ls", "Ran the script wipe-env.sh, then listed the files in this folder"],
  ]);
});

test("what may delete something is named first, whatever the program", async () => {
  const says = await words();
  for (const [c, name] of [["docker compose down -v", "docker"], ["redis-cli FLUSHALL", "redis-cli"], ["redis-cli -n 1 flushdb", "redis-cli"], ["crontab -r", "crontab"], ["mongosh x --eval 'db.dropDatabase()'", "mongosh"], ["mongosh x --eval 'db.a.deleteMany({})'", "mongosh"],
    ["psql -c 'truncate a'", "psql"], ["mysql -e 'DROP TABLE a'", "mysql"], ["psql <<'EOF'\nDELETE FROM a;\nEOF", "psql"], ["echo 'drop table a' | mysql", "mysql"], ["robocopy a b /MIR", "robocopy"]])
    assert.ok(says("echo x > a; echo y > b; " + c).startsWith("Ran a command with " + name + ","), says("echo x > a; echo y > b; " + c));
});

test("a part that is not known is never hidden: the line names it or says that more may have changed something", async () => {
  const { describe, describeAll } = await lib();
  const unknown = ["frobnicate", "./frob --all", "kubectl get pods", "docker compose up", "git frob", "git log --output=x", "gh frob x", "cargo frob", "npm frob", "redis-cli get x", '"$TOOL" x', "sed -f x.sed a", "awk -f x.awk a", "curl --frob https://a.com", "make x", "python3 x.py", "node x.js", "bash x.sh", "npx frob", "find . -exec frob {} +", "eval \"$X\"", "ls | xargs frob", "cat a | frob", "source x.sh", "tar --to-command=frob -xf a", "GIT_PAGER=frob git log"];
  const known = ["ls", "cat a", "git status", "git add .", "git commit -m x", "mkdir d", "rm a", "git push", "echo x > b", "cd src", "git log | head", "sed -n 1p a", "curl -X DELETE https://a.com", "npm test", "cp a b", "true"];
  const joins = [" && ", "; ", " || ", "\n", " & "];
  let seed = 7; const pick = (list) => list[(seed = (seed * 48271) % 2147483647) % list.length];      // the same list every time
  // a program that is run says so by its verb; anything else has to be said by the ending
  const says = /\b(ran|run|tried)\b|may change something/i;
  for (const u of unknown) for (let round = 0; round < 60; round++) {
    const list = Array.from({ length: 1 + (round % 7) }, () => pick(known)); list.splice(seed % (list.length + 1), 0, u);
    const command = list.reduce((all, x) => all + pick(joins) + x), text = describe(bash(command)).text;
    // "npm test" and the like also say "ran": then the unknown one has to be the other one named, or the ending says it
    const runs = list.filter((x) => x === "npm test").length ? /may change something|a command|commands|the program|the script|a build step|short piece/i : says;
    assert.match(text, runs, command);
    assert.match(describeAll(list.map((x, n) => ({ step: { ...bash(x), id: String(n) }, state: "done" }))), runs, command + " (as steps)");
  }
});

test("a delete never sounds smaller than it is: a whole disk says so, a name that cannot be read is not called a file", async () => {
  const { stepText } = await import(require("url").pathToFileURL(require("path").join(__dirname, "..", "web", "src", "lib", "stepWords.js")).href);
  const say = (command, name = "Bash") => stepText({ id: "1", state: "done", step: { type: "tool_use", id: "1", name, input: { command }, label: "", status: "done", result: { text: "", isError: false } } }, { learning: true });
  for (const c of ["sudo rm -rf /", "rm -rf /*", "rm -rf a /"]) assert.equal(say(c), "Deleted everything on a disk", c);
  assert.equal(say("Remove-Item -Recurse -Force C:\\", "PowerShell"), "Deleted everything on a disk");
  assert.equal(say('rm -rf "$DIR"'), "Deleted something");
  assert.equal(say("rm old.txt"), "Deleted old.txt");
});
