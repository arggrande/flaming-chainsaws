import type { DatabaseSync } from 'node:sqlite';
import type { StatusCategory } from './columns.ts';
import type { LinkSource, SessionMeta } from './linker.ts';
import type { PrLink } from './prLinks.ts';
import type { PrState } from './prStatus.ts';

export interface SessionRow extends SessionMeta {
  createdAt: number | null;
  inboxHidden: boolean;
}

export type SessionInput = SessionMeta & { createdAt: number | null };

export interface Card {
  id: number;
  title: string;
  jiraKey: string | null;
  manualColumnId: string | null;
  columnChangedAt: number | null;
  sortOrder: number;
  archivedAt: number | null;
  createdAt: number;
}

export interface CardPatch {
  title?: string;
  jiraKey?: string | null;
  manualColumnId?: string | null;
  columnChangedAt?: number | null;
  sortOrder?: number;
  archivedAt?: number | null;
}

export interface JiraIssue {
  key: string;
  project: string;
  summary: string;
  status: string;
  statusCategory: StatusCategory;
  issueType: string | null;
  sprint: string | null;
  assignee: string | null;
  statusChangedAt: number | null;
  fetchedAt: number;
}

type Row = Record<string, unknown>;

const toSession = (r: Row): SessionRow => ({
  sessionId: r.session_id as string,
  title: r.title as string | null,
  firstPrompt: r.first_prompt as string | null,
  cwd: r.cwd as string | null,
  gitBranch: r.git_branch as string | null,
  createdAt: r.created_at as number | null,
  lastModified: r.last_modified as number,
  inboxHidden: r.inbox_hidden === 1,
});

const toCard = (r: Row): Card => ({
  id: r.id as number,
  title: r.title as string,
  jiraKey: r.jira_key as string | null,
  manualColumnId: r.manual_column_id as string | null,
  columnChangedAt: r.column_changed_at as number | null,
  sortOrder: r.sort_order as number,
  archivedAt: r.archived_at as number | null,
  createdAt: r.created_at as number,
});

const toIssue = (r: Row): JiraIssue => ({
  key: r.key as string,
  project: r.project as string,
  summary: r.summary as string,
  status: r.status as string,
  statusCategory: r.status_category as StatusCategory,
  issueType: r.issue_type as string | null,
  sprint: r.sprint as string | null,
  assignee: r.assignee as string | null,
  statusChangedAt: r.status_changed_at as number | null,
  fetchedAt: r.fetched_at as number,
});

const toPr = (r: Row): PrLink => ({
  url: r.url as string,
  number: r.number as number,
  repository: r.repository as string | null,
  linkedAt: r.linked_at as number | null,
});

const CARD_COLUMNS: Record<keyof CardPatch, string> = {
  title: 'title',
  jiraKey: 'jira_key',
  manualColumnId: 'manual_column_id',
  columnChangedAt: 'column_changed_at',
  sortOrder: 'sort_order',
  archivedAt: 'archived_at',
};

/** All reads and writes of the board database. */
export class Store {
  readonly db: DatabaseSync;
  constructor(db: DatabaseSync) {
    this.db = db;
  }

  private transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
  }

  // sessions

  upsertSessions(sessions: SessionInput[]): void {
    const stmt = this.db.prepare(`
      INSERT INTO session (session_id, title, first_prompt, cwd, git_branch, created_at, last_modified)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        title = excluded.title, first_prompt = excluded.first_prompt, cwd = excluded.cwd,
        git_branch = excluded.git_branch, created_at = excluded.created_at, last_modified = excluded.last_modified`);
    this.transaction(() => {
      for (const s of sessions) {
        stmt.run(s.sessionId, s.title, s.firstPrompt, s.cwd, s.gitBranch, s.createdAt, s.lastModified);
      }
    });
  }

  getSession(sessionId: string): SessionRow | null {
    const r = this.db.prepare('SELECT * FROM session WHERE session_id = ?').get(sessionId);
    return r ? toSession(r) : null;
  }

  allSessions(): SessionRow[] {
    return this.db.prepare('SELECT * FROM session').all().map(toSession);
  }

  countSessions(): number {
    return this.db.prepare('SELECT count(*) AS n FROM session').get()!.n as number;
  }

  /** Sessions with no card that have not been hidden from the Inbox, newest first. */
  unlinkedSessions(): SessionRow[] {
    return this.db
      .prepare(
        `SELECT s.* FROM session s LEFT JOIN session_link l ON l.session_id = s.session_id
         WHERE l.session_id IS NULL AND s.inbox_hidden = 0 ORDER BY s.last_modified DESC`,
      )
      .all()
      .map(toSession);
  }

  setInboxHidden(sessionId: string, hidden: boolean): void {
    this.db.prepare('UPDATE session SET inbox_hidden = ? WHERE session_id = ?').run(hidden ? 1 : 0, sessionId);
  }

  // cards

  createCard(input: { title: string; jiraKey?: string | null; manualColumnId?: string | null; now: number }): Card {
    const key = input.jiraKey ? input.jiraKey.trim().toUpperCase() : null;
    const result = this.db
      .prepare('INSERT INTO card (title, jira_key, manual_column_id, sort_order, created_at) VALUES (?, ?, ?, ?, ?)')
      .run(input.title, key, input.manualColumnId ?? null, input.now, input.now);
    return this.getCard(Number(result.lastInsertRowid))!;
  }

  getCard(id: number): Card | null {
    const r = this.db.prepare('SELECT * FROM card WHERE id = ?').get(id);
    return r ? toCard(r) : null;
  }

  getCardByKey(key: string): Card | null {
    const r = this.db.prepare('SELECT * FROM card WHERE jira_key = ?').get(key.trim().toUpperCase());
    return r ? toCard(r) : null;
  }

  listCards(): Card[] {
    return this.db.prepare('SELECT * FROM card ORDER BY sort_order, id').all().map(toCard);
  }

  updateCard(id: number, patch: CardPatch): void {
    const sets: string[] = [];
    const values: (string | number | null)[] = [];
    for (const [field, column] of Object.entries(CARD_COLUMNS) as [keyof CardPatch, string][]) {
      const value = patch[field];
      if (value === undefined) continue;
      sets.push(`${column} = ?`);
      values.push(field === 'jiraKey' && typeof value === 'string' ? value.trim().toUpperCase() : value);
    }
    if (sets.length === 0) return;
    this.db.prepare(`UPDATE card SET ${sets.join(', ')} WHERE id = ?`).run(...values, id);
  }

  searchCards(query: string): Card[] {
    const like = `%${query.trim().replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
    return this.db
      .prepare(
        `SELECT c.* FROM card c LEFT JOIN jira_issue j ON j.key = c.jira_key
         WHERE c.title LIKE ?1 ESCAPE '\\' OR c.jira_key LIKE ?1 ESCAPE '\\' OR j.summary LIKE ?1 ESCAPE '\\'
         ORDER BY c.created_at DESC LIMIT 50`,
      )
      .all(like)
      .map(toCard);
  }

  // links

  setLink(sessionId: string, cardId: number, source: LinkSource): void {
    this.db
      .prepare(
        `INSERT INTO session_link (session_id, card_id, source) VALUES (?, ?, ?)
         ON CONFLICT(session_id) DO UPDATE SET card_id = excluded.card_id, source = excluded.source`,
      )
      .run(sessionId, cardId, source);
  }

  removeLink(sessionId: string): void {
    this.db.prepare('DELETE FROM session_link WHERE session_id = ?').run(sessionId);
  }

  linkSources(): Map<string, LinkSource> {
    const rows = this.db.prepare('SELECT session_id, source FROM session_link').all();
    return new Map(rows.map((r) => [r.session_id as string, r.source as LinkSource]));
  }

  sessionsForCard(cardId: number): SessionRow[] {
    return this.db
      .prepare(
        `SELECT s.* FROM session s JOIN session_link l ON l.session_id = s.session_id
         WHERE l.card_id = ? ORDER BY s.last_modified DESC`,
      )
      .all(cardId)
      .map(toSession);
  }

  sessionStatsByCard(): Map<number, { count: number; lastActivity: number }> {
    const rows = this.db
      .prepare(
        `SELECT l.card_id, count(*) AS n, max(s.last_modified) AS last
         FROM session_link l JOIN session s ON s.session_id = l.session_id GROUP BY l.card_id`,
      )
      .all();
    return new Map(rows.map((r) => [r.card_id as number, { count: r.n as number, lastActivity: r.last as number }]));
  }

  // pull requests

  /** The transcript time each session's pull requests were last read at. */
  prScanState(): Map<string, number> {
    const rows = this.db.prepare('SELECT session_id, scanned_mtime FROM session_pr_scan').all();
    return new Map(rows.map((r) => [r.session_id as string, r.scanned_mtime as number]));
  }

  replacePrs(sessionId: string, prs: PrLink[], scannedMtime: number): void {
    const insert = this.db.prepare('INSERT OR REPLACE INTO session_pr (session_id, url, number, repository, linked_at) VALUES (?, ?, ?, ?, ?)');
    this.transaction(() => {
      this.db.prepare('DELETE FROM session_pr WHERE session_id = ?').run(sessionId);
      for (const pr of prs) insert.run(sessionId, pr.url, pr.number, pr.repository, pr.linkedAt);
      this.db
        .prepare('INSERT INTO session_pr_scan (session_id, scanned_mtime) VALUES (?, ?) ON CONFLICT(session_id) DO UPDATE SET scanned_mtime = excluded.scanned_mtime')
        .run(sessionId, scannedMtime);
    });
  }

  /** Every session's pull requests, oldest first. */
  prsBySession(): Map<string, PrLink[]> {
    const rows = this.db.prepare('SELECT * FROM session_pr ORDER BY linked_at, number').all();
    const out = new Map<string, PrLink[]>();
    for (const r of rows) {
      const list = out.get(r.session_id as string) ?? [];
      list.push(toPr(r));
      out.set(r.session_id as string, list);
    }
    return out;
  }

  /** The distinct pull requests across each card's sessions, oldest first. */
  prsByCard(): Map<number, PrLink[]> {
    const rows = this.db
      .prepare(
        `SELECT l.card_id, p.url, p.number, p.repository, max(p.linked_at) AS linked_at
         FROM session_pr p JOIN session_link l ON l.session_id = p.session_id
         GROUP BY l.card_id, p.url ORDER BY linked_at, p.number`,
      )
      .all();
    const out = new Map<number, PrLink[]>();
    for (const r of rows) {
      const list = out.get(r.card_id as number) ?? [];
      list.push(toPr(r));
      out.set(r.card_id as number, list);
    }
    return out;
  }

  /** Each distinct pull request on a card's sessions, with the state last read for it. */
  cardPrStatuses(): { url: string; state: PrState | null; checkedAt: number | null }[] {
    return this.db
      .prepare(
        `SELECT DISTINCT p.url, s.state, s.checked_at
         FROM session_pr p JOIN session_link l ON l.session_id = p.session_id
         LEFT JOIN pr_status s ON s.url = p.url`,
      )
      .all()
      .map((r) => ({ url: r.url as string, state: r.state as PrState | null, checkedAt: r.checked_at as number | null }));
  }

  setPrStatus(url: string, state: PrState | null, checkedAt: number): void {
    this.db
      .prepare(
        `INSERT INTO pr_status (url, state, checked_at) VALUES (?, ?, ?)
         ON CONFLICT(url) DO UPDATE SET state = excluded.state, checked_at = excluded.checked_at`,
      )
      .run(url, state, checkedAt);
  }

  /** The known state of every pull request that has one. */
  prStates(): Map<string, PrState> {
    const rows = this.db.prepare('SELECT url, state FROM pr_status WHERE state IS NOT NULL').all();
    return new Map(rows.map((r) => [r.url as string, r.state as PrState]));
  }

  // jira

  upsertIssues(issues: JiraIssue[]): void {
    const stmt = this.db.prepare(`
      INSERT INTO jira_issue (key, project, summary, status, status_category, issue_type, sprint, assignee, status_changed_at, fetched_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET
        project = excluded.project, summary = excluded.summary, status = excluded.status,
        status_category = excluded.status_category, issue_type = excluded.issue_type, sprint = excluded.sprint,
        assignee = excluded.assignee, status_changed_at = excluded.status_changed_at, fetched_at = excluded.fetched_at`);
    this.transaction(() => {
      for (const i of issues) {
        stmt.run(i.key, i.project, i.summary, i.status, i.statusCategory, i.issueType, i.sprint, i.assignee, i.statusChangedAt, i.fetchedAt);
      }
    });
  }

  getIssue(key: string): JiraIssue | null {
    const r = this.db.prepare('SELECT * FROM jira_issue WHERE key = ?').get(key);
    return r ? toIssue(r) : null;
  }

  listIssues(): JiraIssue[] {
    return this.db.prepare('SELECT * FROM jira_issue').all().map(toIssue);
  }

  // meta

  getMeta(key: string): string | null {
    const r = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return r ? (r.value as string) : null;
  }

  setMeta(key: string, value: string | null): void {
    if (value === null) {
      this.db.prepare('DELETE FROM meta WHERE key = ?').run(key);
      return;
    }
    this.db
      .prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
      .run(key, value);
  }
}
