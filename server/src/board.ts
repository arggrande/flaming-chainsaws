import { doneColumnId, placeIssue, placeManual } from './columns.ts';
import type { BoardConfig, ColumnRole } from './config.ts';
import { knownProjects } from './indexer.ts';
import type { JiraState } from './jiraSync.ts';
import { decideLink, projectOfKey, type LinkSource } from './linker.ts';
import type { PrLink } from './prLinks.ts';
import type { PrState } from './prStatus.ts';
import type { Card, JiraIssue, SessionRow, Store } from './repos.ts';

const DAY = 24 * 60 * 60 * 1000;

/** A pull request shown on a card or a session. */
export interface PrView {
  url: string;
  number: number;
  repository: string | null;
  /** Open, draft, merged or closed as last read from GitHub; null when it has not been or cannot be read. */
  state: PrState | null;
}

const viewPrs = (prs: PrLink[] | undefined, states: Map<string, PrState>): PrView[] =>
  (prs ?? []).map(({ url, number, repository }) => ({ url, number, repository, state: states.get(url) ?? null }));

export interface CardView {
  id: number;
  title: string;
  jiraKey: string | null;
  /** Jira project of the card's ticket, or null for a card with no ticket. */
  project: string | null;
  jiraUrl: string | null;
  columnId: string;
  /** True when Jira decides the column, so the card cannot be dragged. */
  followsJira: boolean;
  /** The Jira status had no mapping and was placed by its category. */
  unmapped: boolean;
  status: string | null;
  issueType: string | null;
  sprint: string | null;
  assignee: string | null;
  sessionCount: number;
  /** Distinct pull requests across the card's sessions, oldest first. */
  prs: PrView[];
  lastActivity: number | null;
  sortOrder: number;
}

export interface ColumnView {
  id: string;
  name: string;
  role: ColumnRole;
  cards: CardView[];
}

export interface BoardView {
  columns: ColumnView[];
  /** Projects the board can be filtered by: the configured ones, then any others with a visible card. */
  projects: string[];
  jira: JiraState;
  inboxCount: number;
  sessionCount: number;
  generatedAt: number;
}

export interface SessionView {
  sessionId: string;
  title: string | null;
  firstPrompt: string | null;
  cwd: string | null;
  gitBranch: string | null;
  createdAt: number | null;
  lastModified: number;
  linkSource: LinkSource | null;
  /** Pull requests the session created or worked on, oldest first. */
  prs: PrView[];
  resumeCommand: string;
  /** Opens the session in the Claude desktop app, or null if the id is not one the app accepts. */
  openUrl: string | null;
}

const SESSION_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The desktop app's link for a session, by transcript id. It is not documented: it was read from
 * the app's own code and tested on 2026-12-24 (app build 19.56994.1.0). For a session started in
 * the CLI it imports the session into the app, once; for one started in the app it opens it.
 */
export const desktopOpenUrl = (sessionId: string): string | null =>
  SESSION_UUID.test(sessionId) ? `claude://resume?session=${sessionId}` : null;

export interface InboxItem extends SessionView {
  suggestions: { key: string; cardId: number | null }[];
}

export type HiddenReason = 'archived' | 'old-done';
export type DescribedCard = CardView & { hidden: HiddenReason | null };

/** Describes a card and says whether, and why, the board hides it. */
function viewCard(
  card: Card,
  issue: JiraIssue | null,
  stats: { count: number; lastActivity: number } | undefined,
  prs: PrLink[] | undefined,
  prStates: Map<string, PrState>,
  cfg: BoardConfig,
  now: number,
): DescribedCard {
  let hidden: HiddenReason | null = card.archivedAt !== null ? 'archived' : null;
  let columnId: string;
  let unmapped = false;

  if (issue) {
    const placement = placeIssue(cfg, { project: issue.project, status: issue.status, category: issue.statusCategory });
    if (placement.kind === 'archived') {
      hidden = 'archived';
      columnId = doneColumnId(cfg);
    } else {
      columnId = placement.columnId;
      unmapped = placement.unmapped;
    }
  } else {
    columnId = placeManual(cfg, card.manualColumnId);
  }

  if (hidden === null && columnId === doneColumnId(cfg)) {
    const reachedAt = issue ? issue.statusChangedAt : (card.columnChangedAt ?? card.createdAt);
    if (reachedAt !== null && now - reachedAt > cfg.doneWindowDays * DAY) hidden = 'old-done';
  }

  return {
    hidden,
      id: card.id,
      title: issue?.summary ?? card.title,
      jiraKey: card.jiraKey,
      project: card.jiraKey ? projectOfKey(card.jiraKey) : null,
      jiraUrl: card.jiraKey ? `${cfg.jiraBaseUrl}/browse/${card.jiraKey}` : null,
      columnId,
      followsJira: issue !== null,
      unmapped,
      status: issue?.status ?? null,
      issueType: issue?.issueType ?? null,
      sprint: issue?.sprint ?? null,
      assignee: issue?.assignee ?? null,
      sessionCount: stats?.count ?? 0,
      prs: viewPrs(prs, prStates),
      lastActivity: stats?.lastActivity ?? null,
      sortOrder: card.sortOrder,
  };
}

const issuesByKey = (store: Store): Map<string, JiraIssue> => new Map(store.listIssues().map((i) => [i.key, i]));

/** One card, whether or not the board would show it. Used by card detail and search. */
export function describeCard(store: Store, cfg: BoardConfig, card: Card, now: number): DescribedCard {
  const issue = card.jiraKey ? store.getIssue(card.jiraKey) : null;
  return viewCard(card, issue, store.sessionStatsByCard().get(card.id), store.prsByCard().get(card.id), store.prStates(), cfg, now);
}

export function buildBoard(store: Store, cfg: BoardConfig, now: number, jira: JiraState): BoardView {
  const issues = issuesByKey(store);
  const stats = store.sessionStatsByCard();
  const prs = store.prsByCard();
  const prStates = store.prStates();
  const columns: ColumnView[] = cfg.columns.map((c) => ({ ...c, cards: [] }));
  const byId = new Map(columns.map((c) => [c.id, c]));

  for (const card of store.listCards()) {
    const { hidden, ...view } = viewCard(card, card.jiraKey ? (issues.get(card.jiraKey) ?? null) : null, stats.get(card.id), prs.get(card.id), prStates, cfg, now);
    if (hidden === null) byId.get(view.columnId)!.cards.push(view);
  }
  for (const column of columns) column.cards.sort((a, b) => a.sortOrder - b.sortOrder || a.id - b.id);

  const onBoard = new Set(columns.flatMap((c) => c.cards.map((card) => card.project)).filter((p): p is string => p !== null));
  const projects = [...cfg.projects, ...[...onBoard].filter((p) => !cfg.projects.includes(p)).sort()];

  return {
    columns,
    projects,
    jira,
    inboxCount: inboxSessions(store, cfg, now).length,
    sessionCount: store.countSessions(),
    generatedAt: now,
  };
}

/** Quotes a path for PowerShell. */
const quote = (path: string): string => `'${path.replace(/'/g, "''")}'`;

export function viewSession(
  session: SessionRow,
  linkSource: LinkSource | null,
  prs?: PrLink[],
  prStates: Map<string, PrState> = new Map(),
): SessionView {
  const resume = `claude --resume ${session.sessionId}`;
  return {
    sessionId: session.sessionId,
    title: session.title,
    firstPrompt: session.firstPrompt,
    cwd: session.cwd,
    gitBranch: session.gitBranch,
    createdAt: session.createdAt,
    lastModified: session.lastModified,
    linkSource,
    prs: viewPrs(prs, prStates),
    resumeCommand: session.cwd ? `Set-Location ${quote(session.cwd)}; ${resume}` : resume,
    openUrl: desktopOpenUrl(session.sessionId),
  };
}

function inboxSessions(store: Store, cfg: BoardConfig, now: number): SessionRow[] {
  const cutoff = now - cfg.inboxWindowDays * DAY;
  return store.unlinkedSessions().filter((s) => s.lastModified >= cutoff);
}

/** Recent sessions with no card, newest first, each with the Jira keys found in it. */
export function buildInbox(
  store: Store,
  cfg: BoardConfig,
  now: number,
  options: { query?: string; limit?: number } = {},
): { total: number; items: InboxItem[] } {
  const cards = store.listCards();
  const cardIdByKey = new Map(cards.filter((c) => c.jiraKey).map((c) => [c.jiraKey!, c.id]));
  const projects = knownProjects(store, cfg);
  const prs = store.prsBySession();
  const prStates = store.prStates();
  const q = options.query?.trim().toLowerCase() ?? '';

  const matching = inboxSessions(store, cfg, now).filter(
    (s) => q === '' || [s.title, s.firstPrompt, s.cwd, s.gitBranch, s.sessionId].some((t) => t?.toLowerCase().includes(q)),
  );

  const items = matching.slice(0, options.limit ?? 50).map((s) => {
    const decision = decideLink(s, { cardKeys: new Set(cardIdByKey.keys()), knownProjects: projects, now, inboxWindowDays: cfg.inboxWindowDays });
    const keys = decision.kind === 'inbox' ? decision.suggestions : decision.kind === 'auto' ? [decision.key] : [];
    return { ...viewSession(s, null, prs.get(s.sessionId), prStates), suggestions: keys.map((key) => ({ key, cardId: cardIdByKey.get(key) ?? null })) };
  });
  return { total: matching.length, items };
}

export function cardSessions(store: Store, cardId: number): SessionView[] {
  const sources = store.linkSources();
  const prs = store.prsBySession();
  const prStates = store.prStates();
  return store.sessionsForCard(cardId).map((s) => viewSession(s, sources.get(s.sessionId) ?? null, prs.get(s.sessionId), prStates));
}
