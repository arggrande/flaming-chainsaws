# Flaming chainsaws

A local sprint board over Claude Code sessions. Work items are cards, cards follow their Jira ticket's status, and each card lists the sessions that belong to it.

It is a tracker: it does not show live session state, and you chat in Claude itself, which each session opens with one click.

```mermaid
flowchart LR
    T[("~/.claude/projects")] -- Agent SDK --> S[board server]
    J[Jira Cloud] -- read-only REST --> S
    S <--> D[("~/.session-board/board.db")]
    S -- "127.0.0.1:4317" --> B[browser]
```

## Run

Needs Node 24 or later.

```powershell
npm install
```

```powershell
npm start
```

Then open http://127.0.0.1:4317.

For development, run the server and the web app separately, and open http://127.0.0.1:5173:

```powershell
npm run dev:server
```

```powershell
npm run dev:web
```

## Jira

The board reads Jira and never writes to it. Create an Atlassian API token, then set two user environment variables and restart the server:

- `SESSION_BOARD_JIRA_EMAIL`
- `SESSION_BOARD_JIRA_TOKEN`

Without them the board still runs: cards are made by hand and do not follow ticket status.

Every five minutes the server:

- runs each JQL search in `cardQueries` and creates a card for every ticket returned that has none, and
- refreshes the status of every other ticket that has a card.

The default query is your tickets in any open sprint. A project that does not run sprints never matches it, so give that project its own query, for example `assignee = currentUser() AND project = ABC AND statusCategory != Done`. A ticket that later leaves a query keeps its card and keeps following Jira.

Set `jiraBaseUrl` to your own site in the configuration file; the default is a placeholder.

## Configuration

`~/.session-board/board.config.json` is written with defaults on first run and read at start. Restart the server after editing it. An invalid file stops the server with a message naming each fault.

| Setting | Meaning |
| :- | :- |
| `columns` | Ordered list of `{ id, name, role }`. `role` is `todo`, `active` or `done`. Exactly one `todo` and one `done`; any number of `active`. |
| `statusMappings` | `{ status, column, project? }`. Jira status name to column id. A mapping with a `project` beats one without. |
| `archiveStatuses` | Jira statuses that take a card off the board. |
| `cardQueries` | List of JQL searches. Every ticket they return gets a card. For a team's whole board, drop the `assignee` clause. |
| `projects` | Jira project keys recognised in session branches, titles, prompts and folders, for linking sessions to cards. |
| `doneWindowDays` | How long a card stays in the done column. |
| `inboxWindowDays` | How recent an unlinked session must be to appear in the Inbox. |
| `jiraBaseUrl`, `sprintField`, `port` | Site URL, the sprint custom field id, and the port to listen on. |

A Jira status with no mapping is placed by its status category and marked "unmapped status" on the card.

Set `SESSION_BOARD_HOME` to keep the configuration and database somewhere other than `~/.session-board`.

## How sessions reach cards

- A session that names exactly one Jira key (in its branch, title, first prompt or folder) is linked to that key's card automatically.
- Other sessions modified within the Inbox window sit in the Inbox. Link one by dragging it onto a card or with its buttons.
- A link made by hand is never changed automatically.
- Hiding a session from the Inbox only hides it. Nothing is deleted from disk.

## Opening a session

Each session has two ways back into it:

- **Open in Claude** (and the session's title in a card): a `claude://resume?session=<id>` link that opens the session in the Claude desktop app. A session started in the CLI is imported into the app the first time.
- **The resume command**: `claude --resume <id>` in the session's folder, to copy into a terminal.

The `claude://resume` link is not documented by Anthropic. It was read from the desktop app's code and tested on build 19.56994.1.0 on 2026-12-24, so an app update could change it. The resume command is the fallback.

## Pull requests

When a session creates or works on a pull request, Claude Code records it in the session's transcript. The board reads those records and shows each pull request as a small numbered link: on the session in a card, and rolled up on the card itself (the first three, then a count).

The Agent SDK's session list does not carry pull requests, so the server reads the transcript files under `~/.claude/projects` itself (or under `CLAUDE_CONFIG_DIR`, if that is set). It reads every transcript once after start, then only those that change. The records hold no status, so the server asks GitHub for it through the GitHub CLI (`gh api`), and colours each link: green for open, grey for draft, purple for merged, red for closed. It only asks about pull requests on cards, rechecks open and draft ones every 5 minutes and closed ones hourly, and never rechecks a merged one. The board handles no GitHub token itself: it sees what your signed-in `gh` account can see. A pull request it cannot read, or any pull request when `gh` is not installed, is shown as an outline with no colour.

## Native client

`native/` holds a second client: a native window written in Rust with [egui](https://github.com/emilk/egui). It talks to the same server and does what the web client does, so the server has to be running. The web client is unchanged; use either, or both at once.

```powershell
cd native
cargo run --release
```

It connects to `http://127.0.0.1:4317`. To point it somewhere else, pass the address as the first argument or set `FLAMING_CHAINSAWS_URL`:

```powershell
cargo run --release -- http://127.0.0.1:4318
```

The filter, the Inbox being open, and chainsaw mode are remembered between runs, separately from the web client's.

Building on Windows needs a linker, which Rust does not bring with it. Either works:

- **MSVC (Rust's default):** install the "Desktop development with C++" workload from the Visual Studio Installer.
- **GNU:** install MinGW-w64 so that `gcc`, `as` and `dlltool` are on the path (for example `winget install BrechtSanders.WinLibs.POSIX.MSVCRT`), then build with the `stable-x86_64-pc-windows-gnu` toolchain: run `rustup override set stable-x86_64-pc-windows-gnu` in `native/`. The tools rustup installs for that toolchain are not enough on their own: its `dlltool` has no assembler to call.

Setting `FLAMING_CHAINSAWS_SHOT` to a file name makes the client save a picture of its window there and exit, which is how its layout is checked without a person watching; `native/src/shot.rs` describes it.

## Tests

```powershell
npm test
```

```powershell
npm run typecheck
```

## Layout

| Path | Purpose |
| :- | :- |
| `server/src/config.ts` | Load and validate the configuration |
| `server/src/columns.ts` | Jira status to column |
| `server/src/linker.ts` | Session to card decisions |
| `server/src/sessionSource.ts`, `indexer.ts` | Read sessions through the Agent SDK, store them, auto-link |
| `server/src/jira.ts`, `jiraSync.ts` | Read-only Jira client and the sync pass |
| `server/src/board.ts`, `api.ts` | Board view model and HTTP API |
| `server/src/db.ts`, `repos.ts` | SQLite schema and queries |
| `web/src` | React board |
