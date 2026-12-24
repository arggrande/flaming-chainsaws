import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS card (
  id                INTEGER PRIMARY KEY,
  title             TEXT NOT NULL,
  jira_key          TEXT UNIQUE,
  manual_column_id  TEXT,
  column_changed_at INTEGER,
  sort_order        REAL NOT NULL DEFAULT 0,
  flag              TEXT,
  flag_note         TEXT,
  archived_at       INTEGER,
  created_at        INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS jira_issue (
  key               TEXT PRIMARY KEY,
  project           TEXT NOT NULL,
  summary           TEXT NOT NULL,
  status            TEXT NOT NULL,
  status_category   TEXT NOT NULL,
  issue_type        TEXT,
  sprint            TEXT,
  assignee          TEXT,
  status_changed_at INTEGER,
  fetched_at        INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS session (
  session_id    TEXT PRIMARY KEY,
  title         TEXT,
  first_prompt  TEXT,
  cwd           TEXT,
  git_branch    TEXT,
  created_at    INTEGER,
  last_modified INTEGER NOT NULL,
  inbox_hidden  INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE IF NOT EXISTS session_link (
  session_id TEXT PRIMARY KEY REFERENCES session(session_id) ON DELETE CASCADE,
  card_id    INTEGER NOT NULL REFERENCES card(id) ON DELETE CASCADE,
  source     TEXT NOT NULL CHECK (source IN ('auto', 'manual'))
) STRICT;
CREATE INDEX IF NOT EXISTS session_link_card ON session_link(card_id);

-- Milestone 2 (live state from hooks). Created now so that milestone needs no migration.
CREATE TABLE IF NOT EXISTS session_state (
  session_id             TEXT PRIMARY KEY,
  activity               TEXT,
  last_event_at          INTEGER,
  last_assistant_message TEXT,
  dismissed_at           INTEGER
) STRICT;

-- Pull requests a session recorded in its transcript, and the transcript time they were read at.
CREATE TABLE IF NOT EXISTS session_pr (
  session_id TEXT NOT NULL,
  url        TEXT NOT NULL,
  number     INTEGER NOT NULL,
  repository TEXT,
  linked_at  INTEGER,
  PRIMARY KEY (session_id, url)
) STRICT;

CREATE TABLE IF NOT EXISTS session_pr_scan (
  session_id    TEXT PRIMARY KEY,
  scanned_mtime INTEGER NOT NULL
) STRICT;

-- The last state read from GitHub for a pull request. A null state means the read failed.
CREATE TABLE IF NOT EXISTS pr_status (
  url        TEXT PRIMARY KEY,
  state      TEXT,
  checked_at INTEGER NOT NULL
) STRICT;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;
`;

/** Opens the board database and creates any missing tables. Pass ':memory:' in tests. */
export function openDb(path: string): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path, { timeout: 5000 });
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  return db;
}
