# Byx

Byx lets one person reach their own coding-agent terminals (the official `claude`, `copilot` and `codex` CLIs in a PTY) from their own devices.

## Language

**Server**:
One Byx install, used by exactly one person, which runs that person's sessions on its machine.
_Avoid_: Tenant, instance, host

**Engine**:
The Byx program that owns the PTYs and serves the API. It runs on its own as a Server, or inside Byx Desktop.
_Avoid_: Backend, daemon, sidecar

**Byx Desktop**:
The installable app for Windows, macOS and Linux. It holds a Byx engine of its own, so it works without any Server and can also link to Servers.
_Avoid_: Desktop client, thick client, harness

**Byx Setup**:
The Windows program a new user downloads (`Byx-Setup.exe`) to install, reinstall or remove Byx Desktop. It shows Byx's own screens and runs Byx Desktop's NSIS installer silently underneath; updates do not go through it.
_Avoid_: Wizard, bootstrapper, updater

**Linked Server**:
A Server that a Byx Desktop has been paired with and can open.
_Avoid_: Remote, tenant, connection

**Engine session**:
The Web console's live connection to one Engine, this computer's or a Linked Server's: that Engine's terminals, accounts and modes as last listed, and the way to send it a message and get the answer. In the code: `web/src/lib/engineSession.js`. It is not a CLI session: it is not a chat, has no PTY and no Session owner.
_Avoid_: Engine link, connection, a bare "session" where a chat could be meant

**Linked agent**:
A Fleet agent row that belongs to a Linked Server chat. It can be opened from Fleet; Stop and Details stay with this computer's own agents.
_Avoid_: Remote agent

**Space**:
A local group of chats on this login, listed in the sidebar's Spaces section, where its row folds open to them. A chat is in one space at most. A space can have a colour, which tints its folder icon. It is not a folder, a project or a Fleet folder.
_Avoid_: Workspace, tag, folder

**Pinned chat**:
A chat kept in the Pinned group at the top of the sidebar's chat list, until you unpin it. The last pinned is first. Pins are per login and kept on this computer (or this Server).
_Avoid_: Favourite, starred chat

**Local session**:
A session whose PTY runs on the Byx Desktop's own machine, under that machine's CLI login.
_Avoid_: Offline session, desktop chat

**Claude's queue**:
Claude Code's own list of messages typed while it works. A message there is shown in the chat as waiting. See `docs/adr/0009-claude-queue.md`.
_Avoid_: Follow-ups

**Byx's queue**:
The messages the page itself holds until a chat can take them (a slash command, Codex, Copilot, an older Server). It lives in the page.
_Avoid_: Outbox (in words a person reads)

**Returned message**:
A message Claude never took (Stop, or its terminal ended) that goes back into the message box as a draft. It is never sent by itself.
_Avoid_: Retry, resend

**Job**:
One plain line in a chat for a piece of work: a script Claude wrote together with the calls it made, or neighbouring calls on their own. It opens to its steps. Not a background job, and not a Workflow run.
_Avoid_: Activity card, steps group, tool group

**Step (chat)**:
One call inside a job, shown as one line that opens to what it was given and what came back. Not a Workflow step.
_Avoid_: Row, tool row

**Input target**:
Who a Claude Code terminal's input line talks to: the main conversation, or a background agent when the line shows "Message @<name>…". Read off the screen by `v2/screen-target.js` (that placeholder, or the ● row of the agent list under the footer). A message sent from Chat must reach main, so Byx first switches the line back through the agent list (Down, Down, Enter on main), or refuses.
_Avoid_: Focus, recipient

**Screen reading**:
What one screen of a terminal shows, worked out once: the dialog on it, the input box and its Input target, the footer's permission mode, a startup question. `v2/screen-reading.js` gives the same reading to every caller until the screen changes.
_Avoid_: Screen parse, scrape, snapshot

**Session owner**:
The one machine whose PTY runs a session. It is the only machine that writes to that session.
_Avoid_: Primary, master

**Session record**:
The transcript and metadata of a session, kept apart from the live PTY.
_Avoid_: Backup, snapshot

**Sync**:
Copying session records one way, from the session owner to a Linked Server, where they can be read but not run.
_Avoid_: Mirror, replication, two-way sync

**Web console**:
The browser and PWA interface a Server serves to that person's devices.
_Avoid_: Web client, frontend

**Draft release**:
A version's Byx Desktop installers, signatures and checksums on GitHub, built from its tag and not yet published. Only the repo's maintainers see it, and the update feed does not name it.
_Avoid_: Pre-release (that is a published release, like the update feed's), nightly

**Promote**:
The step the owner runs by hand, after trying a draft release, that publishes it and points the update feed (`latest.json`) at it. Only then do installed apps offer the update.
_Avoid_: Publish (the draft alone), deploy

**Phone tabs**:
On a screen under 600 px with two or more chats open, the open chats as one sideways row of tabs above the chat. They are the split view's saved windows, shown one chat at a time; nothing extra is stored.
_Avoid_: Split view (that is the side-by-side layout from 600 px up)

**Bypass perms**:
The permission mode in which a chat runs any command and edits any file without asking. Not offered unless turned on: `BYX_ALLOW_BYPASS=1` on a Server, or the "Allow Bypass perms" switch in Byx Desktop.
_Avoid_: YOLO mode, auto mode (that is another mode)

**Auto (permission mode)**:
The permission mode in which Claude Code decides what is safe to run without asking. Offered by default for Claude accounts (not Copilot, Codex or provider accounts), with no switch. If the account or Claude Code version has no Auto, or Claude Code drops out of it a moment after starting, the chat is in the mode Claude Code really chose and Byx says so once.
_Avoid_: Bypass perms (that runs everything without any check)

**Local folder**:
A project without git: a folder with a project file and no `.git`. It is listed only after the person adds it. Git can be turned on for it in Settings; until then a chat in it cannot use a worktree.
_Avoid_: Non-git project, plain folder

**Project file**:
A file or folder that marks a project: `package.json`, `Cargo.toml`, `pyproject.toml`, `go.mod`, `*.sln`, `*.csproj`, `CLAUDE.md`, `AGENTS.md` or `.claude/`. Only its name is looked at.
_Avoid_: Marker, manifest

**Background work (activity)**:
What a Claude Code chat still has going after its turn: sub-agents, background jobs (shell commands, and workflows Claude Code runs itself) and monitors, read from its session file (`src/terminals/bridge/activity.ts`; the summary's `activity`). A chat with background work counts as running everywhere its status shows ("Running · 1 sub-agent"), and its done sound, Ready and Finished notice wait until the work has ended and the chat has stayed idle a moment. Where chats survive a Byx restart (tmux on Linux and macOS) it is read again from where the chat's process started; on Windows chats stop with Byx, so nothing is left to count.
_Avoid_: Background tasks, jobs (a job is one kind of it)

**Sub-agent view**:
One sub-agent's conversation shown read only in its chat's own window, in place of the main chat, which stays open behind it. It opens from the strip on the message box (Main chat, and what runs), the sidebar, Details, or the step that started it.
_Avoid_: agent chat, sub-chat

**Demo data**:
The made-up projects, accounts and chats the fake server serves with `BYX_FAKE_DEMO=1` (`test/fixtures/v2-term/demo-data.js`), which the README pictures are taken from. It has no failures, usage or limit data, and only placeholder names.
_Avoid_: Sample data, mock data (those are the fake server's other fixtures)

**Picked model**:
The model the person chose for a chat. A resume goes back to it.
_Avoid_: selected model, default model

**Running model**:
The model that answered the chat last. The chat shows it, after "Auto · " when the picked model is Auto. When it differs from the picked model, the model menu ticks the picked one and marks this one "running now".
_Avoid_: current model, active model

**Store**:
The one folder every account reads its shared instructions, skills, commands and agents from, through links (`~/.byx/shared`, `BYX_SHARED`, or a shared folder the person chose). A git repository of its own: every adopt and edit is one commit.
_Avoid_: Shared folder (that is a folder of the person's that accounts already link into, which can become the store), library (the Library is the page), vault

**Memory store**:
The folder of memory notes the Memory page edits (`~/byx-memory`, `BYX_MEMORY`): one hub per project.
_Avoid_: Store (that is the setup store), memory folder (that is one account's `projects/<project>/memory`)

**Hub**:
One project's folder of notes in the memory store.
_Avoid_: Project memory (that is the Share my setup item that links accounts to hubs)

**Alias (memory)**:
A saved pairing of a memory folder's name with a hub, so two names for one project land in one hub (`aliases` in the store's `hubs.json`).
_Avoid_: Mapping, redirect

**Scan**:
The read-only look into every Claude Code and Codex account folder that lists skills, MCP servers, instructions, commands, agents, memory and project folders. It runs only after the person pressed "Scan my setup", and changes nothing.
_Avoid_: Import, sync, discovery (that is finding projects and accounts)

**Scan consent**:
The person's one yes to the scan, saved per Byx install and revocable. Without it nothing inside a login folder is read for the setup.
_Avoid_: Permission (that is a chat's permission mode), opt-in

**Setup map**:
The scan's result as one list: each item, where it was found, and its state (in the store, duplicate, differs, from plugin, typed only). The page calls it My setup.
_Avoid_: Inventory (that is the data behind it), dashboard

**Adopt**:
To move one found item into the store on the person's button press: copy, commit, back the original up, replace it with a link, verify. For an MCP server: copy it into Byx's MCP file with secrets as `${NAME}` references. For memory: copy the notes into a hub. Always undoable, never automatic.
_Avoid_: Import, migrate, sync, merge ("Merge into shared" is Share my setup's move of memory notes)

**Side by side**:
Two differing copies of one item kept in the store under two names (`<name>` and `<name>-<account>`), until the person picks one.
_Avoid_: Conflict, fork

**Pick**:
To point every link of an item at one of its side by side copies. The other copy stays in the store, unused.
_Avoid_: Resolve, merge

**Chrome match**:
The Google Chrome profile a person confirmed for one Claude account (Byx Desktop, Settings → Accounts).

**Crosstalk**:
A separate Claude Code plugin that lets sessions on one computer send each other messages. Byx offers to install it; it is not part of Byx.

## Workflows

- **Workflow**: an ordered list of steps a person starts by hand, on an API key. In the code: a flow (`v2/flows/`).
- **Run**: one start of a workflow: running, waiting, interrupted, done, failed or stopped.
- **Step**: an AI step, Your approval, or a Check.
- **Workflow key**: a Claude API key only workflows use. Not an account: a chat cannot pick it.
