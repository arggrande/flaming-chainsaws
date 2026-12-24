import type { BoardConfig } from './config.ts';

export type StatusCategory = 'new' | 'indeterminate' | 'done';

export interface IssueStatus {
  project: string;
  status: string;
  category: StatusCategory;
}

export type Placement = { kind: 'archived' } | { kind: 'column'; columnId: string; unmapped: boolean };

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

const columnForRole = (cfg: BoardConfig, role: 'todo' | 'active' | 'done'): string => {
  // validateConfig guarantees one todo and one done column; a board may have no active column.
  const found = cfg.columns.find((c) => c.role === role) ?? cfg.columns.find((c) => c.role === 'todo');
  return found!.id;
};

/**
 * Where a Jira-linked card sits. Order: archive statuses, a mapping scoped to the
 * issue's project, an unscoped mapping, then the status category (marked unmapped).
 */
export function placeIssue(cfg: BoardConfig, issue: IssueStatus): Placement {
  if (cfg.archiveStatuses.some((s) => same(s, issue.status))) return { kind: 'archived' };

  const matches = cfg.statusMappings.filter((m) => same(m.status, issue.status));
  const scoped = matches.find((m) => m.project !== undefined && same(m.project, issue.project));
  const mapping = scoped ?? matches.find((m) => m.project === undefined);
  if (mapping) return { kind: 'column', columnId: mapping.column, unmapped: false };

  const role = issue.category === 'new' ? 'todo' : issue.category === 'done' ? 'done' : 'active';
  return { kind: 'column', columnId: columnForRole(cfg, role), unmapped: true };
}

/** Where an unlinked card sits: its stored column if that still exists, otherwise the todo column. */
export function placeManual(cfg: BoardConfig, manualColumnId: string | null): string {
  if (manualColumnId !== null && cfg.columns.some((c) => c.id === manualColumnId)) return manualColumnId;
  return columnForRole(cfg, 'todo');
}

export const doneColumnId = (cfg: BoardConfig): string => columnForRole(cfg, 'done');
