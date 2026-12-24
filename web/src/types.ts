// Shapes returned by the board server. Kept in step with server/src/board.ts by hand.

export type ColumnRole = 'todo' | 'active' | 'done';

export interface PrView {
  url: string;
  number: number;
  repository: string | null;
  state: 'open' | 'draft' | 'merged' | 'closed' | null;
}

export interface CardView {
  id: number;
  title: string;
  jiraKey: string | null;
  project: string | null;
  jiraUrl: string | null;
  columnId: string;
  followsJira: boolean;
  unmapped: boolean;
  status: string | null;
  issueType: string | null;
  sprint: string | null;
  assignee: string | null;
  sessionCount: number;
  prs: PrView[];
  lastActivity: number | null;
  sortOrder: number;
}

export type DescribedCard = CardView & { hidden: 'archived' | 'old-done' | null };

export interface ColumnView {
  id: string;
  name: string;
  role: ColumnRole;
  cards: CardView[];
}

export type JiraState =
  | { state: 'ok'; lastOkAt: number }
  | { state: 'unconfigured' }
  | { state: 'pending' }
  | { state: 'error'; kind: 'auth' | 'http' | 'network'; message: string; at: number; lastOkAt: number | null };

export interface BoardView {
  columns: ColumnView[];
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
  linkSource: 'auto' | 'manual' | null;
  prs: PrView[];
  resumeCommand: string;
  openUrl: string | null;
}

export interface InboxItem extends SessionView {
  suggestions: { key: string; cardId: number | null }[];
}

export interface Inbox {
  total: number;
  items: InboxItem[];
}

export interface CardDetail {
  card: DescribedCard;
  sessions: SessionView[];
}
