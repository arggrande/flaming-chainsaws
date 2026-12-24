# Flaming chainsaws

A local sprint board over your Claude Code sessions. Work items are cards, cards follow their Jira ticket's status, and each card lists the sessions and pull requests that belong to it.

It is a tracker: it does not show live session state, and you chat in Claude itself, which each session opens with one click.

![The board: four columns of cards with session and pull request pills, and the Inbox of unlinked sessions](docs/images/board.jpg)

## Get it running

You need Node 24 or later, and Claude Code sessions on this machine.

```powershell
npm install
```

```powershell
npm start
```

Then open http://127.0.0.1:4317. The board only answers on this machine.

That is enough to use it: make cards by hand, and link sessions to them from the Inbox. Two optional extras:

- **Jira**, so cards are made from your tickets and follow their status. Create an Atlassian API token, set the user environment variables `SESSION_BOARD_JIRA_EMAIL` and `SESSION_BOARD_JIRA_TOKEN`, set `jiraBaseUrl` in the [configuration file](#configuration), and restart the server. The board reads Jira and never writes to it. [More on Jira](#jira).
- **Pull request colours**, which need the [GitHub CLI](https://cli.github.com/) installed and signed in (`gh auth login`). Without it, pull requests still show, uncoloured.

## Using the board

### Cards and sessions

- A session that names exactly one Jira key (in its branch, title, first prompt or folder) is linked to that key's card automatically.
- Other sessions modified within the Inbox window sit in the Inbox. Link one by dragging it onto a card or with its buttons.
- A link made by hand is never changed automatically.
- Hiding a session from the Inbox only hides it. Nothing is deleted from disk.
- A card with a Jira ticket sits in the column its ticket's status maps to and cannot be dragged. A card without one can be dragged between columns.

The pill on each card counts its sessions: grey for none, green for 1 to 3, orange for 4 to 7, red for 8 or more.

### Opening a card

Click a card to see its ticket details and its sessions.

![A card's dialog: ticket details, then each session with its pull requests and resume command](docs/images/card.jpg)

Each session has two ways back into it:

- **Open in Claude** (and the session's title): opens the session in the Claude desktop app. A session started in the CLI is imported into the app the first time.
- **The resume command**: `claude --resume <id>` in the session's folder, to copy into a terminal.

The "Open in Claude" link is not documented by Anthropic, so an app update could change it; the resume command is the fallback. [The architecture page](docs/architecture.md#opening-a-session-in-the-desktop-app) has the details.

### Pull requests

When a session creates or works on a pull request, the board shows it as a small numbered link: on the session in a card, and rolled up on the card itself (the first three, then a count). The colour is the pull request's state: green for open, grey for draft, purple for merged, red for closed. One the board cannot read is an outline with no colour.

### Chainsaw mode

The cog next to the Inbox button opens Settings, which has one switch. Chainsaw mode counts each card's sessions as chainsaws.

![The board in chainsaw mode: the session pills read "8 chainsaws", "1 chainsaw"](docs/images/chainsaw-mode.jpg)

## Jira

Without the two environment variables the board still runs: cards are made by hand and do not follow ticket status.

With them, every five minutes the server:

- runs each JQL search in `cardQueries` and creates a card for every ticket returned that has none, and
- refreshes the status of every other ticket that has a card.

The default query is your tickets in any open sprint. A project that does not run sprints never matches it, so give that project its own query, for example `assignee = currentUser() AND project = ABC AND statusCategory != Done`. A ticket that later leaves a query keeps its card and keeps following Jira.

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
| `jiraBaseUrl`, `sprintField`, `port` | Your Jira site's URL (the default is a placeholder), the sprint custom field id, and the port to listen on. |

A Jira status with no mapping is placed by its status category and marked "unmapped status" on the card.

Set `SESSION_BOARD_HOME` to keep the configuration and database somewhere other than `~/.session-board`.

## Native client

There is a second client: a native window written in Rust. It talks to the same server and does what the web client does, so the server has to be running. Use either, or both at once.

The [Native client workflow](.github/workflows/native-client.yml) builds it for Windows and publishes the exe on the repository's [Releases page](../../releases). Unzip it and run `flaming-chainsaws.exe`. To build it yourself, see [Building the native client](#building-the-native-client).

It connects to `http://127.0.0.1:4317`. To point it somewhere else, pass the address as the first argument or set `FLAMING_CHAINSAWS_URL`. The filter, the Inbox being open, and chainsaw mode are remembered between runs, separately from the web client's.

## How it works

[docs/architecture.md](docs/architecture.md) covers how the pieces fit together, where each kind of data comes from, and where the code for each part lives.

## Building and developing locally

### Web client and server

`npm start` builds the web client and serves it from the server. For development, run the two separately and open http://127.0.0.1:5173:

```powershell
npm run dev:server
```

```powershell
npm run dev:web
```

### Tests

```powershell
npm test
```

```powershell
npm run typecheck
```

### A demo board

`server/scripts/seed-demo.ts` fills a board with made-up cards, sessions and pull requests, which is where the pictures on this page come from. It only runs with `SESSION_BOARD_HOME` set, and replaces the database it finds there. Start the server afterwards with `CLAUDE_CONFIG_DIR` pointing at an empty folder, so your real sessions are not read in:

```powershell
$env:SESSION_BOARD_HOME = "$PWD\.tmp\demo"; $env:CLAUDE_CONFIG_DIR = "$PWD\.tmp\demo-claude"; node server/scripts/seed-demo.ts; node server/src/main.ts
```

The demo board listens on port 4319.

### Building the native client

```powershell
cd native
cargo run --release
```

```powershell
cargo test
```

Building on Windows needs a linker, which Rust does not bring with it. Either works:

- **MSVC (Rust's default):** install the "Desktop development with C++" workload from the Visual Studio Installer.
- **GNU:** install MinGW-w64 so that `gcc`, `as` and `dlltool` are on the path (for example `winget install BrechtSanders.WinLibs.POSIX.MSVCRT`), then build with the `stable-x86_64-pc-windows-gnu` toolchain: run `rustup override set stable-x86_64-pc-windows-gnu` in `native/`. The tools rustup installs for that toolchain are not enough on their own: its `dlltool` has no assembler to call.

Setting `FLAMING_CHAINSAWS_SHOT` to a file name makes the client save a picture of its window there and exit, which is how its layout is checked without a person watching; `native/src/shot.rs` describes it.
