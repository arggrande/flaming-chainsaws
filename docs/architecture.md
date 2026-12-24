# Architecture

Flaming chainsaws is one local server and two clients. The server gathers everything and keeps it in a small database; the clients only draw what the server hands them and send back what you do.

```mermaid
flowchart LR
    subgraph sources [Where the data comes from]
        SDK["Claude Agent SDK<br/>session list"]
        T[("Transcript files<br/>~/.claude/projects")]
        J["Jira Cloud<br/>read-only REST"]
        GH["GitHub CLI<br/>gh api"]
    end

    subgraph server [Board server, 127.0.0.1:4317]
        IDX[Indexer]
        PR[Pull request reader]
        JS[Jira sync]
        API[HTTP API]
        DB[("SQLite<br/>~/.session-board/board.db")]
    end

    SDK --> IDX
    T --> PR
    GH --> PR
    J --> JS
    IDX --> DB
    PR --> DB
    JS --> DB
    DB <--> API
    API <--> W["Web client<br/>React, in the browser"]
    API <--> N["Native client<br/>Rust and egui"]
    W -. "claude://resume" .-> C[Claude desktop app]
    N -. "claude://resume" .-> C
```

## What the server does

The server runs on Node with no build step: Node runs the TypeScript directly. It binds to `127.0.0.1` and refuses requests addressed to any other host name or made by a page on another site.

It has four jobs, each on its own timer.

| Job | How often | What it does |
| :- | :- | :- |
| Index sessions | Every minute | Asks the Agent SDK for every Claude Code session on the machine, stores their titles, folders and branches, and links a session to a card when it names exactly one Jira key. |
| Read pull requests | Every minute | Reads the transcript of each session that changed and stores the pull requests recorded in it. |
| Read pull request state | Every minute, for those due | Asks GitHub, through `gh`, whether each pull request on a card is open, a draft, merged or closed. |
| Sync Jira | Every five minutes | Runs the configured searches, makes a card for each new ticket, and refreshes the status of every ticket that has a card. |

Nothing is ever written to Claude's files, to Jira or to GitHub. The board's own database and configuration file are the only things it writes.

## Where each kind of data comes from

### Sessions

The session list comes from the Agent SDK's `listSessions()`: id, title, first prompt, folder, branch and last-modified time. The board does not start, stop or talk to sessions.

A session is linked to a card in one of two ways. The indexer links it automatically when its branch, title, first prompt or folder names exactly one Jira key that has a card. Otherwise it waits in the Inbox, if it was modified recently enough, until you link it by hand. A link made by hand is never changed automatically.

### Pull requests

The SDK's session list does not carry pull requests, so the server reads them from the transcript files under `~/.claude/projects` (or under `CLAUDE_CONFIG_DIR`, if that is set). Claude Code writes a `pr-link` record there when a session creates or works on a pull request, and repeats it many times, so the reader collapses them by address. It reads every transcript once after start, then only those whose modified time changes.

The records hold no state, so the server asks GitHub through the GitHub CLI. The board handles no GitHub token itself: it sees what your signed-in `gh` account can see. It only asks about pull requests on cards, rechecks open and draft ones every 5 minutes and closed ones hourly, and never rechecks a merged one. A pull request it cannot read keeps its last known state, or none.

### Jira tickets

The Jira client makes two kinds of read: a JQL search, and a fetch of tickets by key. It signs in with the email and API token from the environment. If Jira cannot be reached, the board keeps showing the last data it read and says so in a banner.

A ticket's status decides its card's column: first a mapping for that status in that project, then a mapping for the status in any project, then the status's category, in which case the card is marked "unmapped status".

### Opening a session in the desktop app

"Open in Claude" is a `claude://resume?session=<id>` link, where the id is the session's transcript id. Anthropic does not document this link. It was read from the desktop app's own code and tested on build 19.56994.1.0 on 2026-12-24: for a session started in the CLI it imports the session into the app, once; for one started in the app it opens it. An app update could change it, which is why each session also shows its `claude --resume` command.

## The clients

Both clients poll the server every 15 seconds and hold no data of their own beyond what is on screen. Each remembers its own filter and settings: the web client in the browser's local storage, the native client in its own settings file.

The web client is React, built by Vite and served by the server from `web/dist`. The native client is a single exe that draws its own window with egui; it makes each request on a background thread so the window never waits on the network.

## Where the code lives

| Path | Purpose |
| :- | :- |
| `server/src/main.ts` | Wiring, timers, and serving the web client |
| `server/src/config.ts` | Load and validate the configuration |
| `server/src/sessionSource.ts`, `indexer.ts` | Read sessions through the Agent SDK, store them, auto-link |
| `server/src/linker.ts` | Session to card decisions |
| `server/src/prLinks.ts` | Read pull requests from transcripts |
| `server/src/prStatus.ts` | Read pull request state through `gh` |
| `server/src/jira.ts`, `jiraSync.ts` | Read-only Jira client and the sync pass |
| `server/src/columns.ts` | Jira status to column |
| `server/src/board.ts`, `api.ts` | What the clients are sent, and the HTTP API |
| `server/src/db.ts`, `repos.ts` | SQLite schema and queries |
| `server/scripts/` | One-off checks, and the demo board's seed script |
| `web/src` | The web client |
| `native/src` | The native client |
| `.github/workflows/native-client.yml` | Builds the native client and publishes a release |

## The HTTP API

| Request | Purpose |
| :- | :- |
| `GET /api/board` | Columns, cards, the project list and Jira's state |
| `GET /api/inbox?q=&limit=` | Recent sessions with no card |
| `GET /api/search?q=` | Cards by title or key, including archived ones |
| `GET /api/cards/:id` | One card and its sessions |
| `POST /api/cards` | Make a card |
| `PATCH /api/cards/:id` | Rename, move, link to a ticket, archive |
| `POST /api/inbox/hide` | Hide sessions from the Inbox |
| `PUT /api/sessions/:id/link`, `DELETE` | Link a session to a card, or unlink it |
