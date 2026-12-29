# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

**Voice input (unofficial draft, not released):** setup steps are in [docs/adr/0003-local-voice-input.md](docs/adr/0003-local-voice-input.md).

**Updating a Server from a git checkout:** `npm ci` now builds the web console and downloads its build tools, so it needs a network connection and takes longer. During the first update across this change, a running Server's page says "not built" from `git pull` until `npm ci` finishes. Then restart as usual.

### Added
- A mic button beside Send: talk instead of typing. The words show in the box as you speak and are never sent on their own. Speech is turned into text on the machine that runs Byx, with no cloud service.

### Changed
- Sidebar: the chats of a project or a Space hang from it by thin tree lines, and one that is open in the split view has a soft tint there. On a phone the gap between the sections is smaller.

### Fixed
- A message that waits while Claude works now says why, when Byx knows the reason.
- A message Byx held back because a question was open is no longer sent twice when you press Enter on it yourself in the Terminal tab.
- Workflows on Windows: a step that was running when Byx quit could keep running when the computer was very busy. It is now ended directly.

## [2.12.0] - 2026-12-28

### Added
- Claude Code chats: running sub-agents, background jobs and monitors show in a strip on top of the message box, which opens the list of their names, in the sidebar and in Details. Press a sub-agent to read its conversation in the same window, read only; Esc or **Back to main chat** returns.

### Fixed
- Two Byx installs under one host name (different ports) no longer lock each other out: each now has its own unlock cookie. After this update, each browser has to unlock once more.

## [2.11.0] - 2026-12-28

Version 2.10.0 was built but not published, so this version also brings its changes (listed under 2.10.0 below).

### Added
- Pin chats to the top of the sidebar: press the pin on a chat (it shows when you point at the chat, and always on a touch screen), or Pin in its menu (right click or long press). Pinned chats stay in a Pinned group until you unpin them. On a touch screen each chat also shows its ... button.
- Chats: **Show all** on a step gives the whole input and output of a call, with credentials masked, up to 1,000,000 characters each.
- Chats: a **Learning** switch (chat header, the ... menu on a phone, Settings → General) says in plain words what each step did, without showing the code (the step still opens to it). A chained command is read part by part. What is hard to undo (a delete, a force push, a change online) is named first, and what Byx cannot fully read is counted, not guessed. Off until you turn it on.

### Changed
- Chats show one plain line per job in place of the activity card. A job opens to its steps, and a step opens to what went in and what came out.
- Claude Code chats: a message you send while Claude works goes straight into Claude Code's own queue. The chat shows it as waiting until Claude takes it, and it no longer depends on the page staying open. A slash command still waits in Byx until the turn ends.
- If you press Stop, or the terminal ends (a restart of Byx on Windows), messages Claude had not taken come back into the message box as a draft. Nothing is sent until you press Send. If Byx cannot tell whether Claude got one, it says so.

### Fixed
- iPhone: with the keyboard open, the chat no longer runs under the message box and a long message no longer pushes the box under the keyboard. The chat stays at its newest line, and the model, permission and account row makes room while you type.

## [2.10.0] - 2026-12-27

### Added
- Settings → **Crosstalk**, and a card on the first run: install, update or remove the separate [Crosstalk](docs/accounts.md#crosstalk) plugin per Claude account, with its usage guard switch. Crosstalk can wake a chat without you typing; Byx itself still never sends a prompt on its own. It works with normal Claude plans and API accounts.

### Fixed
- The Library's MCP page no longer says that nothing in Byx edits your MCP file: adopting a server in My setup adds it there.

## [2.9.1] - 2026-12-26

### Changed
- The card that asks for permission is tidier in a narrow window, such as a split: the answers are normal buttons on one line, and the way to the terminal is the icon at the top right of the card. It stretched every answer into a full-width bar.
- "Yes, and don't ask again for npm run build commands in ..." on that card is now "Always allow npm run build here". The full words are in its tooltip, and what Claude Code receives is the same.
- The README is rewritten, with new pictures.

### Fixed
- Fleet: the filled rows under Needs you have a gap between them.
- Terminal: the empty strip on the right is as narrow as the scrollbar needs, and the rows are no longer too tight when the font arrives late.

## [2.9.0] - 2026-12-25

Update your Servers to 2.9.0 too: with an older Server, a message you stopped and send again after a lost connection may not arrive.

### Added
- Byx Desktop, Settings → Accounts: **Set up Chrome** matches a Google Chrome profile to a Claude account, and **Open Chrome** opens it and says whether the account's browser connected. See [docs/accounts.md](docs/accounts.md#set-up-chrome-and-open-chrome).
- Byx Desktop: a Claude Code chat can ask to open its own account's Chrome. You are asked every time.
- Settings → Accounts: **Find Chrome browsers** lists the Chrome browsers connected to each signed-in Claude account. Only on a press; no prompt is sent. See [docs/accounts.md](docs/accounts.md#find-chrome-browsers).

### Changed
- The activity card in a chat folds. Its top line opens and closes the rows under it. A card whose work is over is folded and says in one line what was done. A card that is working or has a failure is open. A card you opened or folded yourself stays that way.
- While a step runs, the line under the chat says Working and the time. The card right above it names the step, so it is not said twice.

### Fixed
- Text and pictures you have not sent yet stay with their own chat. With two Linked Servers, what you wrote in a chat on one could show up in a chat on the other. Notices, a chosen agent and other things Byx remembers about a chat are kept apart in the same way.
- A message that was cut off by a lost connection and is sent again unchanged no longer arrives twice. An Engine that restarted in between can still take it twice. If you pressed Stop in between, the message does go again.
- When a message was not sent, the chat it came from says so, not the chat you are looking at. If that chat is not on screen, a notice names it. On a phone the notice sits above the message box, and it closes when you open the chat, which then says why, in a split window too.
- After Stop, a queued message no longer goes out right behind the new one you send. It waits until the chat has worked on the new one.
- Pressing Enter twice on your feedback to a plan sends it once.
- A new chat that gets the number of a closed one no longer opens with the closed chat's unsent text.
- A chat shown in two places (full size and in a split) knows about a message still on its way from the other place, and puts yours behind it.
- The Quick window's New chat never starts a chat somewhere you did not pick. When the Linked Server you picked is unlinked while the form is open, Start says so and starts nothing. It started the chat on this computer.
- New chat keeps the same rule: when the Linked Server you picked under Where, or came from, is no longer linked, it says so and Start is refused until you pick where the chat runs. It went back to this computer.
- New chat starts on the Claude model you picked, also when you press Start before the account's model list has arrived, here and on a Linked Server. It could start on Sonnet instead.
- The Quick window's New chat: when the Linked Server you picked drops, Model, Permissions and Account go off and the form says why. They come back with the Server. The form could show this computer's model.
- Closing the Quick window while a chat starts on a Linked Server no longer opens that chat. It is in the sidebar.
- A chat that could not start after you closed the Quick window or left New chat says so in the corner, with the reason. Your message is kept, with what you picked. Before, nobody told you and the Quick window's message was gone. When the folder or Space you picked is gone by then, the Quick window says so and Start is refused until you pick another.
- A chat you put in a Space from the Quick window goes into it, also when you close the window before the chat has started.
- New chat stays on the Linked Server you picked while a message waits there, also when you open Settings or another page and come back. It went back to this computer without a word, and Start ran there. The folder and the Space you picked stay as well. When one of them is gone by then, New chat says so and Start is refused until you pick another.
- New chat shows and uses Asks first for a GitHub Copilot or OpenAI Codex account, which has no Edits allowed, when Edits allowed was your last pick.
- The Quick window's New chat stays in view when you make the window narrow.
- New chat no longer offers Edits allowed when the server does not list that mode. Such a chat started in Asks first.
- The Quick window's New chat fits its box on narrow windows, and Start stays in view when the form says something.
- New chat's account chip follows a change of your accounts at once, so it always shows the account Start uses.
- A long message sent to a chat in a narrow terminal, such as one as wide as a phone, is sent. Claude Code scrolls its input box for a text taller than the box, and Byx then did not find the box: it pressed no Enter, and the first message of a new chat could reach Claude twice.
- A message you send yourself with Enter in the Terminal tab, while Byx is still waiting for it to show there, is not typed a second time.
- iPhone and iPad: tapping a text field no longer zooms the page and leaves it slid under the notch. Fields are 16 px there.
- iPhone, iOS 26: the chat tabs and the top bar no longer look faded and soft under the status bar. Safari drew its own blurred edge over them.
- The notices above a chat take at most 45% of its height and scroll. A long first message that is still waiting shows three lines and scrolls.
- Read only devices get the same short view on every page: names, counts and whether an account is signed in, with one plain line about what is not shown. This covers Accounts, Other providers, Share my setup, the Library, Memory, Attach, the Files tab, the project lists, the sidebar and Workflows. Chats, a project's own files, saved prompts and the workflows themselves stay as they were.
- A request whose error could not be put into words is answered with "internal error" instead of being left open.
- When accounts, other providers or the shared setup cannot be read or changed because of a file problem, Byx says so in plain words without the path of the file. The details are in the log.

## [2.8.1] - 2026-12-24

### Changed
- My setup: on an MCP server's command line, the word after a long flag that names a secret (`--pw`, `--password`, `--token`, `--api-key`, `--auth` and the like, also as `--flag=value`) is shown as dots and becomes a `${NAME}` reference when you adopt the server, as a secret variable does. Such a server was refused before. See [docs/mcp.md](docs/mcp.md).

### Fixed
- My setup: adopting a big skill no longer holds Byx up. A skill near the limit (5,000 files, 200 MB) is read, copied and checked in small pieces, and Byx answers your other chats in between. Undo of such an adopt works the same way.
- My setup: a headers helper of an MCP server goes through the same rule as the command line. A word in it that could be a password is shown as dots and the server is not adopted. A helper started with PowerShell's own switches (`-NoProfile`, `-ExecutionPolicy Bypass`, `-File`) is adopted as before.
- My setup: the store's list says how many files a big item really has. It stopped counting at 200.
- My setup: when git takes too long on a big item and is stopped, the lock file it left in the store is removed, so the next adopt or edit is not refused.
- The Library's code that copies an MCP server into a project's file no longer copies a word it cannot tell is safe (a bare password, `-pVALUE`) without asking: it answers "needs confirm" with that word as dots, and copies only when told to. No page uses this copy today.
- The Quick window starts a chat on the Claude model you picked, also when you press Start before the account's model list has arrived. It could start on Sonnet instead.
- My setup: a big skill can be adopted. Adopt now takes a skill of up to 5,000 files and 200 MB (it was 200 files and 2 MB, while the map still offered Adopt). It reads the skill file by file when you press Adopt and checks the whole copy before it makes the link; Undo works as before.
- My setup: an item adopt would refuse for its size has no Adopt any more. The map says it is too big (a skill over 5,000 files or 200 MB, an instructions, command or agent file over 64 KB).
- A plain password after a flag such as `--pw` or `--db-pw=` on an MCP server's command line is no longer shown, and is no longer copied when the server is adopted.
- The Library's own list of MCP servers shows a command line by the same rule as the map: a word that could be a password is dots, and an address is shown without what follows `?`. Adding a server to a project now also refuses a secret after `--pw` and the like, and one in a command typed as one line.

## [2.8.0] - 2026-12-24

This release reorganises code under the hood. Nothing looks or works differently.

### Changed
Under the hood:
- Byx Desktop: starting, restarting and stopping the engine is one part of its own, so it can be tested without starting real programs.
- Reading a terminal screen (is the chat working, is it asking something, is background work running) happens in one place.
- The console's start-up code is split into three smaller parts: synced settings, split view navigation, and what is on screen now.
- What Byx knows about each coding CLI (Claude Code, Copilot, Codex) sits in one place per CLI.
- The engine has one way to run a chat session, used both by chats on this computer and by chats on a Linked Server.

## [2.7.1] - 2026-12-24

### Changed
- My setup: Byx's own folder is the store, said in one line under the summary. A folder your accounts already share is now a small link ("Use a folder you already share instead") that asks first, not a banner. "Stop scanning" is now "Turn off scanning", and the summary is no longer said twice after a scan.

### Fixed
- My setup: a skill no longer shows "Differs" against itself. An account's own copy and another account's link to it (or to the whole skills folder) are one copy, also when the skill is too big to compare. A link to another folder now says why it has no Adopt.
- A chat with a Claude Code workflow still going no longer shows as Idle. The workflow counts as a background job ("Running · 1 background job"): the chat's "Finished" notice waits for the workflow, and Byx does not close the chat as idle meanwhile.
- A chat with background work no longer turns Idle when you select that work's row in the Terminal tab, or open the `?` help there.
- A Claude Code workflow you paused no longer keeps its chat at Running.
- After Byx restarts, background work started long ago in a long chat is counted again (Linux and macOS with tmux, where chats survive a restart).

## [2.7.0] - 2026-12-24

### Added
- My setup, the first tab of the Library: Byx can find what your Claude Code and Codex accounts already have (skills, MCP servers, instructions, commands, agents, project memory, project folders) and show it as one map. The scan reads inside a login folder only after you press "Scan my setup"; you can take that back at any time. (As before, the Library's skill list reads the name and description of each `SKILL.md`, and Project memory reads the memory notes once you turn it on.) It never opens a login file and never stores or shows a secret. See [docs/library.md](docs/library.md) and [ADR 0006](docs/adr/0006-setup-scan-reads-login-folders.md).
- Adopt: one item at a time, or all that match, a skill, instructions file, command or agent is moved into the store (`~/.byx/shared`) and the original is replaced by a link, after a backup. The store is now a git repository of its own: every adopt and every edit is one commit with an Undo that puts back exactly what was there. Two accounts with different copies both keep theirs until you pick one. A change cut short by a crash is finished or put back when Byx starts.
- When several accounts already link into one folder of yours, that folder can be used as the store instead of moving anything.
- Adopt an MCP server an account already has into Byx's one MCP file. Secret values become `${NAME}` references or the server is refused; the account's own settings file is never written.
- "Use only Byx's MCP servers" (turns on at the first MCP adopt, can be turned off): Claude Code and Codex chats started in Byx get Byx's servers and not the account's own. A project's `.mcp.json` server is passed only after you allow it, and again after it changes. Chats started outside Byx are not changed. See [docs/mcp.md](docs/mcp.md).
- Adopt a memory folder into the memory store: the notes are copied into the project's hub, through an alias table so two names for one project land in one hub. Notes that differ are kept under both names. Nothing is deleted. See [docs/memory.md](docs/memory.md).
- The map on screen (Library > My setup): what the scan found, grouped as Skills, MCP servers, Instructions, commands and agents, Memory and Project folders, each row with its accounts and its state. "Scan again" repeats the scan, "Stop scanning" takes the yes back. "Adopt" per row, "Keep both" when two accounts differ, "Merge" for a memory folder, and "Adopt all that match", which first says how many of each kind it will take. Every change has an "Undo" on its row and under "Recent changes".
- The Library's editor: "Edit" on a skill, the instructions, a command or an agent in the store opens it as plain text. A save over a version a chat changed meanwhile is refused, with "Load the newer version" or "Keep my text"; "Undo last save" puts back what the save replaced.
- A "Scan my setup" step on New chat, with "Not now". It says what the scan reads before anything is allowed, then what was found, with "Open the map".

### Security
- My setup: the store's history never takes a file your own ignore rules keep out (a `.gitignore` in the store or inside a skill). Such a file still moves with its skill; it is only not committed, so it cannot be pushed with the folder later.
- My setup: a word on an MCP server's command line is shown only when it is clearly harmless (a flag, a package name, a path, a plain word). Anything else is shown as dots, and a server with such a word is not adopted, because a plain password cannot be told from it. This also holds for the MCP page's own list.
- "Use only Byx's MCP servers": a server that a chat does not get is now always said. The log names it with the reason at chat start, the server's row names the Codex account whose own settings clash with it, and a project server's row names the variable that is not set.
### Changed
- Docs: the Library, MCP and Memory pages are rewritten and no longer marked stale. New glossary terms: Store, Scan, Adopt, Setup map and others.

### Fixed
- My setup: an adopt can always be undone. An edit that can no longer be undone (a chat changed the file afterwards) no longer blocks it: the original goes back, the changed copy stays in the store, and the list says why that edit has no Undo.
- My setup: after two memory folders of one project are merged, the map no longer says they differ. `MEMORY.md` is not counted as a note, and a note kept as `<name>-<account>.md` counts as the same.
- My setup: with no memory store, memory folders are not counted in "Adopt all that match" and have no "Merge".
- My setup: after "Keep both", the map shows one row for the item ("2 copies in the store") instead of two rows with the same name, and does not count it twice.
- My setup: a long name wraps on a phone instead of being cut off.

## [2.6.0] - 2026-12-24

### Added
- Workflows (off by default, Settings > Workflows): a short chain of AI steps, approvals and checks that you start by hand on a Claude API key or a custom provider, with a spending limit. Plan logins are refused.

### Changed

- A custom provider whose saved key is a Claude plan token is now refused and marked as not usable, for chats too.

### Fixed

- On a Mac, when a Project memory link cannot be removed because the folder is read-only, Shared setup now says "Byx is not allowed to write there" instead of "that did not work".


## [2.5.0] - 2026-12-23

### Added
- Settings > Shared setup: "Project memory" for Claude accounts. What Claude has learned about each project is the same on every Claude account, kept in your memory store (the Memory page's folder). Each project's memory folder in an account becomes a link to the store when a chat starts there, and on "Check again" for projects that already have notes. It is off until you turn it on, also where shared setup is already on. While it is on, Byx lists the names in each Claude account's `projects` folder.
- "Merge into shared" per account moves that account's own project notes into the memory store. It moves all of a project's notes or none, and names the project and what is in the way. A note with the same name and the same text is dropped, one that differs is kept under both names (`<name>-<account>.md`), and the lines of `MEMORY.md` are joined without duplicates. A memory folder that still holds notes is never replaced by a link. Turning the item off removes only the links Byx made.
- After adding an account, its card says what it starts with: what shared setup linked into it, or that it starts empty and where to turn sharing on. The answers to `add` and `adopt` on `/api/v2/logins` carry `shared: { enabled, linked, problems }`.
- Notes that chats write through a shared memory folder get git history in the memory store on "Check again".

### Changed
- New chat and the quick window mark a Claude account that is not signed in with "Not signed in". The account stays in the list.
- Sign in on an account whose sign-in terminal is still running opens that terminal. "Sign in again" on an ended sign-in chat runs the sign-in again in the same chat.
- Sign in on an account whose sign-in chat has ended runs the sign-in again in that chat. An account never has two sign-ins running.
- An ended sign-in chat on an account that is signed in says so and offers Start chat. It no longer starts the tool by itself when opened.
- Protocol level 13: `v2_accounts_changed`, and `signedIn: false` on a Claude account of the account list.
- Every memory store object on one folder shares one write queue, so a merge from shared setup and an edit on the Memory page never run git at the same time.

### Fixed
- A new account shows its own model list after sign-in. It stayed on the built-in list for 10 minutes or until a reload.
- Codex shows its full model list right after sign-in.
- Starting a chat does not read a model list again that has just failed to read.
- A half-typed rename in Settings > Accounts is kept when the account list changes on another page.
- Settings > Accounts and New chat no longer show a Claude folder that uses its own API key, key helper, Bedrock or Vertex as not signed in. It says "Uses its own key or cloud sign-in".
- Shared setup error messages no longer show folder paths.
- Other tabs, the phone and a linked Byx Desktop follow an account that was added, renamed, removed or signed in, without a reconnect.
- The Sign in buttons in Settings > Accounts work again after 20 seconds when the server's answer was lost.
- The first-time setup card no longer says that Claude Code will ask you to sign in when the account is already signed in.
- A sign-in that ended without a login, or was stopped, leaves a line in the log.
- A model list that cannot be read because the account is not signed in yet is no longer logged as a failure.

## [2.4.0] - 2026-12-23

### Added
- One model picker for New chat, the quick window and a chat's model chip. It shows the models each account's own tool lists now, with a search box for long lists, older versions (and each maker's models on Copilot) folded away, a Refresh row and when the list was read. The pick is saved per account.
- A linked server at protocol level 12 shows its own model list.
- A Copilot chat on Auto is started with `--model auto`, so Copilot picks the model, not the default in your Copilot settings. An existing chat set to Auto does the same from its next restart.

### Changed
- Permission prompts in the chat: one plain question, the command, file change or tool details shown once, and the terminal's own answers (same words and numbers, in the terminal's order; on a phone the short answers come first and the long ones under them; a number in the chat presses nothing), the chat's own message box to deny with a reason ("Deny and send"), an "Answer in the terminal" link, and one line once answered. Deny on a Copilot or Codex prompt now sends Esc.
- On a phone the permission card leaves most of the screen to the chat: short answers share a row, the note is one line with its button beside it, long commands scroll inside the card, and the way to the terminal is an icon in the title row.
- A web search asks "Search the web?" with the query, and a page "Open this page?" with its address.
- Protocol level 12: `undelivered` on the answer to a denial with a note, `needs.notes` on a permission card, and `label` and `sig` on the answer to one.
- A chat shows the model that is really answering, also after `/model` typed in the terminal. It resumes on the version you picked; if the tool no longer offers it, on the family's current default, with a line saying so until you carry on. A chat saved by an earlier Byx resumes on the version it last ran when that belongs to its saved choice; otherwise the saved choice is used. Picking a family's default row (Opus, say) moves a chat that is still on an older version. A chat on Auto shows both ("Auto · GPT-6.2"); its menu ticks Auto and marks the model that answers "running now", and picking that one keeps it.
- Protocol level 12: `v2_models`, `v2_models_refresh`, and `resumeNote` and `picked` on a chat's summary.
- Terminal chats: the "N steps" group is now an activity card. A headline says what is happening now, and each kind of work has its own row (Edited, Read, Searched, Ran, each MCP server, Web, Agents, Other) that opens to the files, commands, changes and output. A row opens by itself when a new failure arrives while the chat is on screen, and stays closed if you close it until the next one; rows that had already failed when you open a chat stay closed. An opened search shows the number of results its output states. Times and +/- counts are shown only when the session file has them.

### Fixed
- iPhone: opening the keyboard no longer pushes the chat off the top of the screen or leaves a gap above the keyboard, and a long message scrolls inside the box after about four lines while the keyboard is open.
- On a phone the hint in the message box is always one line.
- A permission card in the chat no longer disappears after switching to the Terminal tab, resizing or reloading while the terminal is still asking.
- Answering from the chat works wherever the terminal's highlight is and never types into the terminal's text fields (it could corrupt a "don't ask again" rule). An answer that cannot be confirmed says so instead of showing as answered.
- A note sent with Deny reaches Claude as your own message.
- Answering one permission prompt no longer dismisses the next one when it comes up straight away.
- Without the `@xterm/headless` package, a prompt that can only be answered on the screen points to the Terminal tab instead of showing buttons that cannot work.
- A message Byx is typing into the terminal no longer answers a permission prompt or question that opens just before its Enter. The Enter is held back and the message waits in the queue until the question is answered.
- Text typed in the Terminal tab and not sent is no longer joined to the next message from the chat, and never deleted. The message waits in the queue, which says why, and goes by itself once the terminal's input box is empty. When Byx cannot find that box for a while, or cannot tell whether you sent the text yourself, the message shows as not sent, with Retry. Pressing Retry on a message that did go in does not send it twice. Changing the model waits or says so in the same way.
- Linux and macOS: a chat that was cleared or resumed inside the terminal re-attaches after Byx restarts. It was listed as somebody else's session and could not be resumed.
- A new chat says why its first message waits, and keeps the text when it could not be sent.
- A message is no longer reported as sent when the tool stops before Byx could press Enter.
- "The answer did not go through" is shown only on the prompt it was about, not on the next one that takes its place.
- Queued messages: when the first message failed, is sent again and the terminal is busy, the ones behind it no longer wait for Retry. They go out after it, in order.
- A message with pasted lines no longer shows Claude Code's `pasted_content` tags in the chat.
- A long path or word that the terminal cut at its right edge is shown whole in the chat's answers, without a space in the middle.
- A chat stopped with Esc in the Terminal tab no longer stays on "Thinking..." with queued messages held.
- A message typed while the one before it was still being sent could vanish from the box, or be sent together with the first one again. Now the sent text leaves the box and what you wrote behind it stays; pressing Enter before then queues only the new part.
- Queued messages: when a message waits because the terminal still has an open question that the chat shows no card for, the queue says "Sent once the open question is answered. Check the Terminal tab." instead of "Sent when Claude finishes".
- Queued messages: when a chat is closed while its queue is paused or waiting on Retry, the queue is dropped with a notice straight away, also when no chat is on screen.
- Queued messages: Send now is off while the queue says it waits for an open question.
- Byx Desktop: unlinking a server, a server removing this device, or turning server switching off, drops the messages still queued for its chats and says so in a notice. Before, they stayed queued unseen and kept the page from reloading on a new version.
- Memory: the number of search results stays visible in a narrow notes column. Only a project's note count is hidden there.

## [2.3.2] - 2026-12-22

### Fixed
- Byx Desktop: a linked server's page uses the app's accent colour, as it already did its light or dark theme, once that server supports it.
- Memory: a note's title has its own line, so it is no longer squeezed to a few letters a line beside the buttons, and the "may hold a secret value" notice keeps its text at full width.
- Queued messages are sent when their chat finishes even while another chat is on screen, also for chats on a linked server, as long as the window is open. One that can't be sent shows a notice, also when its chat was closed first. A new server version no longer reloads the page while messages are still queued.

## [2.3.1] - 2026-12-22

### Changed
- Byx Desktop: a linked server's own pages come first in the sidebar, as on that server, with the server's icons.

### Fixed
- A chat that keeps working after its turn would have ended (a goal or a loop that carries on by itself) is no longer closed as idle: idle time now counts from its session file's last write. While that file was written in the last 3 minutes, and clearly after the turn ended (more than 10 seconds after), the chat is also not recycled to make room for a new chat, and not closed by the memory watchdog's total-memory stop or critical-pressure close. Its per-chat memory limit is unchanged.
- A turn that ends in an error now starts the idle clock, as a finished turn does.
- Byx Desktop: a linked server's page stays hidden until it has loaded, so its empty frame can't show white.

## [2.3.0] - 2026-12-21

### Changed
- Phone chat tabs (under 600 px wide): each open chat is a pill in one sideways row, with a count button that opens an Open chats list (pick a chat or close it) and a + that stay at the right. The chat header is one row: the title, Stop, Chat | Terminal as icons and a ⋯ menu with zoom, Open another chat and Details and files. From 600 to 899 px the header keeps its Zoom and Details buttons and the Chat | Terminal strip under it.
- On an iPhone nothing sits under the notch or the status bar any more (the app, the side drawer, the details panel and dialogs keep clear of it), and the status bar is one solid colour, the same as the bars at the top of the page. The browser colour (theme-color) is now that bar colour in every browser.
- The Details panel has four tabs: Overview, Files, Browser and Chats. Process is now the end of the Overview.
- Overview: chips for status, model, account and mode, the folder with Copy, a context card (red when the chat is nearly full, with Carry on in a new chat and Compact now), one cost line with a Breakdown, Running now, the project, Attach chips and Stop chat.
- Files: Find a file, and "Changed in this folder" (the folder's changes against the last commit). A changed file opens a coloured diff with Use in chat and Open file.
- Browser: one card with the address box and Open. An open page shows who drives it, with Take over or Hand back, and an X to close it.
- Chats: the other chats in the same folder as whole rows (a stopped one resumes and opens in one press), and New chat in this folder.
- The chat list is grouped into Running, Needs you and Recent, each folding from its head. Rows have two lines: the title, then the project, the status and what runs. A chat that is open in a tab says so on its second line ("in a tab"), and a ... menu (or a long press, or a right click) has Archive, Rename and Move.
- The top of the sidebar is back to the earlier look: the logo in the middle with the hide button, New chat across, and the search box under it. The filter chips (All, Running, Needs you, one per project) show under the box while it is in use. The destination tiles (Fleet, Library, Memory) always share one row, with icons only in a narrow sidebar, and Fleet's tile shows a count. The footer's lines end before its buttons.
- A chat whose turn has ended but whose sub-agents, background jobs or monitors are still going counts as running, and says what runs ("Running · 1 sub-agent · 2 background jobs"). This shows in the chat list, the phone chat tabs and their Open chats list, the chat header, Fleet, the Details panel's Running now, and on Linked Server chats. The "Finished" notice, the done sound and Ready to view wait until that work is done and the chat has stayed idle for 3 seconds.
- Fleet and Library are redone as lists with the details beside them. Fleet has a header with how many chats run and how many machines are up, a menu with Stop all, and + Add machine; tabs for Machines, Agents, Terminals and Browsers with counts; machines grouped and described in words; and a machine's own page with New chat here, Terminal, Check now and what runs on it. Library has a search box and + Add, tabs with counts, shows first only what is in use (with "See all" for the rest, folded as "Not attached"), and a picked item opens with switches for where it applies (Everywhere, each project, single chats in one line with a Pick chats list). The Live now card is now one line with a count of the live chats.
- Memory: a note has an Edit and Preview switch (it keeps your place), and each project can take a colour (right click a project, or the Colour button), the same colours as the sidebar. A project's memory is matched to the project even when another machine named its folder a little differently, and a memory that is not a project can take a colour too.
- Split view: a panel button in the split header shows the details panel for the focused window's chat (under 1100 px it opens as a sheet). Use in chat from Files goes to the focused window.
- Files tab: a folder with no changes says so in a soft box, there is more room above each heading, and the folder name no longer shows a stray "null" when there is no branch.
- Sidebar menus: right click a project for New chat here and Colour (the colours open as their own menu), and right click a section head for its own actions first (New space; New project, Live only, Reorder), then Collapse all and Expand all (the Chats, Earlier chats and Archived heads no longer offer New chat). The ... button of a chat sits on the title's line. Page headers wrap instead of running off the screen when the back-to-chat row shows.

### Fixed
- The Terminal tab no longer hides its last row (such as Claude Code's status line) under the key dock. The terminal screen's padding was counted when fitting rows, so it fitted one row too many, on phones and on desktop. The size is also sent again when you come back to the tab, the page or the window, so a size another window set no longer sticks; new output keeps the view at the bottom when it was there; and on a phone the page fits above the on-screen keyboard.

## [2.2.1] - 2026-12-21

### Changed
- The page opens faster: the built scripts and styles are cached by the browser for a year (their names change with every build) and sent compressed, so a reload, above all on a phone, no longer downloads them again.
- Once you are set up (a CLI signed in and at least one chat), New chat shows an Open chats button that goes back to your open chat tabs, with one line about your CLIs and a link to Settings underneath, instead of the full list of CLIs.
- New chat shows that button and line at once on a reload, from what this browser remembered, instead of "Looking for…" while the lists load.

### Added
- Your open chat tabs are shared between your phone and your computer through the Server: open or close a tab on one and the other follows. Each device keeps its own window sizes.

## [2.2.0] - 2026-12-16

### Added
- Byx Desktop looks for a new version by itself (at start, then at most every 6 hours; a switch in Settings > Updates). A ring on What's new, and a banner there with Download and install.
- New chat on a Linked Server shows that Server's own accounts, models and permission modes to pick before Start (remembered per Server by its address, and forgotten when you unlink it). Every account a Server lists is treated as its own Claude login, so a login on this computer with the same name never changes its model list or modes. The split view's quick start form has the same pickers and sends the same picks. It always starts with the model the chip shows, even when you did not pick one. It says "Waiting for <Server>…" while the Server's list loads and "<Server> is not connected" when the connection dropped, and a long Server name is cut inside its chip instead of running off a phone screen.
- New chat is the first item in the right-click menus of a chat, a project, a Space and every section heading in the sidebar. From a chat or a project it starts in the same folder, and from a chat that is in a Space it starts in that Space too. A chat that is in none of your listed projects keeps its own folder when that folder is inside one of them, and otherwise starts in the default folder.
- New chat from a Space opens the folder list at once, and the chat shows up inside that Space once it has started, on this computer or on a Linked Server.
- New chat from the menu of a chat that lives on a Linked Server starts on that Server, in the same project there. If Server switching is off, the chat stays on that Server and says "Server switching is off". If that Server is offline or not listed yet, it says it is not connected. Start never falls back to this computer for these. If it is no longer linked, the chat starts on This computer in the default folder and the screen says so, and the folder you last used is not forgotten. The Space picked on the New chat screen is not kept for the next visit: each New chat starts from its own link.
- The New chat screen has a Space chip beside the folder chip (shown once you have a Space), to start any chat straight into a Space. The split view's quick start form has the same choice as a Space picker, and puts the chat in that Space once it has started.
- Auto is in the permission picker for Claude chats, in New chat and on a running chat's mode chip. If the account or Claude Code version has no Auto, the chip shows the mode the chat is really in and says so. A chat on a Linked Server is offered only the modes that Server lists for its account.
- Settings › Notifications › Sound: an optional soft chime in the open Byx window when a chat finishes, needs you or fails. Off by default, kept per device. A chat you are looking at stays quiet unless you also turn on "Also for the chat I'm viewing", and "Play test sound" lets you hear it. With Byx open in two tabs of one browser, a finished chat chimes once (an old browser may chime in each tab), and a browser tab you have not clicked yet stays silent. Byx Desktop on a Mac keeps running when its window is minimised or hidden, with the sound on or off.
- Each space can have its own colour: open its menu, pick Colour, and its folder icon takes that colour. If a device is still on an older version, changing a space there (rename, or moving a chat) saves the list without the colours, so update every device.

### Fixed
- Edits allowed or Auto asked for through the API on a Copilot or Codex account now starts in Asks first.

## [2.1.1] - 2026-12-15

### Fixed
- Every project in your project folders is listed, however big or slow the disk. A time and size limit could drop some without saying, and new chats in them failed as "unknown project". The first-run and Settings found list keeps the limit and says when it is reached.
- The compliance, Codex and Copilot pages now say exactly what is read from the login folders, including the first 16 KB of Claude Code and Codex session files, only to find each chat's folder.

## [2.1.0] - 2026-12-14

### Added
- Local folders can be projects: a folder with a project file (`package.json`, `CLAUDE.md` and the like) but no git.
- Byx Desktop's first run shows the projects on this computer, from your project folders and from your Claude Code and Codex chat history, with the ones used in the last 30 days ticked.
- Settings › Project folders lists Git repos and Local folders apart, offers what else it finds, and can turn on Git for a local folder.
- "Browse…" picks a project folder: the system's folder window on Byx Desktop, Byx's folder list in a browser.
- Projects are one line each, in cards that use the width of the window; a long group shows 8 until you ask for more.
- Spaces: your own groups of chats, from any folder or none, in a sidebar section of their own. Press + to make one, then right-click a chat and choose Move to space. Deleting a space keeps its chats. The machine choices by Chats now have icons.
- Move to project starts with "+ New project". Pick it, or type a name no project has and press Enter, name it, and the chat moves into the new project.

### Fixed
- The Projects count in the sidebar counts every project listed, not only those with chats, so a fresh install no longer shows 0.
- "Close it and take over" in Fleet keeps its red when you hover it in dark mode, instead of turning black on black.
- On macOS, the sidebar and panel resize handles move with the edge after a drag, so you grab them where the edge is.

### Security
- A loaded credential stays hidden when the terminal redraws in the middle of it. See [docs/SECURITY-FIXES.md](docs/SECURITY-FIXES.md#a-credential-split-by-a-redraw) for the one case that can still show in the Terminal tab.

## [2.0.2] - 2026-12-13

### Added
- Fleet has a machine tree: This computer, SSH hosts, Linked Servers and the machines each one reaches, in folders you make. Drag a machine into a folder or between rows, fold folders, and click one to see only its agents. The layout is saved on your Linked Server, or on this computer when none is linked.
- Right-click menus on chats, machines, folders and section headers (open beside, keep, rename, move to project, archive, copy session id, new chat or terminal on a machine, and more).
- One click on a chat opens it in preview, with an italic title, and the next click replaces it. Double-click, type in it, or choose Keep to keep it.
- A small "← chat" link on Fleet, Library and other pages takes you back to the chat you were in. In Byx Desktop Alt+Left does the same.
- Chats can be renamed.
- A chat started in a terminal outside Byx and taken over keeps its Claude account, so it resumes after Byx restarts.

### Changed
- The details pane opens and closes from an icon at the right of the chat header, like the sidebar. Ctrl+Alt+B toggles it.
- The chat column grows to about 1100 px when the side panes are closed.
- The chat header no longer shows the model and mode.
- The sidebar is New chat, Search, pages, Chats, Projects and Archived. Machines moved to Fleet.
- Chats is one list across this computer and your Linked Servers, newest first, with a filter for one machine.
- Archived says it in one line, with the full rules behind an (i). Collapse all and Expand all fold every section.
- In Byx Desktop the logo sits at the other end of the title bar from the window buttons.

## [2.0.1] - 2026-12-09

### Added
- Byx Desktop: an "Allow Bypass perms" switch in Settings > Approvals and audit. It is off by default. When on, new chats can use Bypass perms, and picking it on a running chat restarts that chat. Every change is in the audit log.

### Security
- Removing a passkey now asks for a fresh code, or a passkey you already have, the same as adding one.
- A flood of wrong codes no longer shuts passkey sign-in.
- "Cut off access" also stops notifications on every device.
- The live browser talks to Chrome over a pipe, not a debugging port, so no other program on the computer can attach to it.
- A saved provider key is only sent to the host it was typed for, and the connection test only connects to the address that was checked.
- Dependencies are pinned to exact versions.

## [2.0.0] - 2026-12-07

### Changed
- The server code moved into `server/`. `npm start`, installed services and Byx Desktop work as before.

The first public release of Byx: your own Claude Code, GitHub Copilot and OpenAI Codex, in a desktop app or on your own server.

### Added
- Zoom one chat's Chat or Terminal tab on its own, with the keyboard, the mouse wheel or a button in the chat header.
- Answer Claude Code's "do you trust this folder?" question from the chat.
- Fleet in Byx Desktop lists the chats on your Linked Servers and shows which ones are ready to look at.
- Byx Desktop on Windows scales up on screens larger than 1920x1080.
- Tests run on Windows, Linux and macOS for every change.
- A version tag builds the Windows (unsigned), Linux and Apple Silicon macOS installers into a draft release.

### Changed
- A plan from Claude Code shows as a plan card in Chat, with the plan and Claude's own three choices.
- The Fleet header says how many agents are live.
- Fleet rows no longer show a terminal's internal id.
- A Byx Desktop built before this release has to be updated by hand once, because the update address moved.
- Update Byx Desktop and your Linked Servers together, or they show a version note until both match.
- A new README, with development notes in [CONTRIBUTING.md](CONTRIBUTING.md).
- Unused code and leftover wording are gone.

### Fixed
- Ctrl+V on the Terminal tab pastes your own clipboard, and no longer sends ^V to the program.
- A message sent from Chat no longer goes to a background agent.
- A message waiting for your first sign-in is no longer failed just after you sign in.
- Split view no longer lags with three or four windows.
- Send stays at the far right in a split window while a chat is busy.
- First-run screens name the right tool and say what it needs.
- Settings › Servers no longer shows a stray "null".
- A Linked Server's badge no longer covers its name in the sidebar.
- Fleet says "just now" instead of "now ago".

### Security
- Adding a passkey or an authenticator app now asks for a fresh code, or for a passkey you already have.
- A used authenticator code stays refused after Byx restarts.
- The Files tab no longer shows a secret being set up when you keep it in your own location.
- A passkey change that cannot be saved is no longer shown as done.
- The security notes name the supported 2.x line and list the known limits.

## 1.x

- A web remote console for your own Claude Code terminals, over Tailscale and behind a second factor.
- GitHub Copilot and OpenAI Codex as terminal chats beside Claude Code.
- Fleet: every terminal in one view, with a way to stop them.
- Split view: several chats side by side, with tabs and your own layout.
- Accounts view: several logins of each tool, and you pick one for each chat.
- Linux and macOS service installs, with terminals on Linux that survive a restart through tmux.
- The Byx Desktop app, and Linked Servers to reach your other machines from it.
- Credentials: chats use secrets by reference from your password manager.
- Sync redaction: Copilot and Codex pictures and Copilot's encrypted reasoning are not sent.
- A redesign of the whole console.

[2.0.0]: https://github.com/svumo/Byx/releases/tag/v2.0.0
