import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';

export type ColumnRole = 'todo' | 'active' | 'done';
const ROLES: readonly ColumnRole[] = ['todo', 'active', 'done'];

export interface ColumnConfig {
  id: string;
  name: string;
  role: ColumnRole;
}

export interface StatusMapping {
  /** Jira status name, matched without regard to case. */
  status: string;
  /** Jira project key. When set, the mapping applies to that project only and beats an unscoped one. */
  project?: string;
  /** Column id. */
  column: string;
}

export interface BoardConfig {
  port: number;
  jiraBaseUrl: string;
  /** Id of the Jira custom field that holds an issue's sprints. */
  sprintField: string;
  /** Jira project keys recognised in session branches, titles, prompts and folders. */
  projects: string[];
  /** JQL searches, run on every sync. Each ticket they return gets a card if it has none. */
  cardQueries: string[];
  columns: ColumnConfig[];
  statusMappings: StatusMapping[];
  /** Jira statuses that archive a card instead of placing it. */
  archiveStatuses: string[];
  /** The done column shows cards that reached it within this many days. */
  doneWindowDays: number;
  /** Unlinked sessions modified within this many days appear in the Inbox. */
  inboxWindowDays: number;
}

export const defaultConfig: BoardConfig = {
  port: 4317,
  // Placeholders: set these for your own Jira site in board.config.json.
  jiraBaseUrl: 'https://your-site.atlassian.net',
  // The Sprint field's id differs between sites. GET /rest/api/3/field lists it under the name "Sprint".
  sprintField: 'customfield_10020',
  projects: [],
  cardQueries: [
    // A project that does not run sprints never matches this. Give it its own query,
    // for example: assignee = currentUser() AND project = ABC AND statusCategory != Done
    'assignee = currentUser() AND sprint in openSprints()',
  ],
  columns: [
    { id: 'todo', name: 'Todo', role: 'todo' },
    { id: 'in-progress', name: 'In Progress', role: 'active' },
    { id: 'in-review', name: 'In Review', role: 'active' },
    { id: 'done', name: 'Done', role: 'done' },
  ],
  statusMappings: [
    { status: 'To Do', column: 'todo' },
    { status: 'In Progress', column: 'in-progress' },
    { status: 'In Review', column: 'in-review' },
    { status: 'Done', column: 'done' },
  ],
  archiveStatuses: ['Removed'],
  doneWindowDays: 14,
  inboxWindowDays: 14,
};

export const dataDir = (): string => process.env.SESSION_BOARD_HOME ?? join(homedir(), '.session-board');
export const defaultConfigPath = (): string => join(dataDir(), 'board.config.json');

export class ConfigError extends Error {
  readonly faults: string[];
  constructor(faults: string[], source?: string) {
    super(`Invalid board configuration${source ? ` in ${source}` : ''}:\n- ${faults.join('\n- ')}`);
    this.name = 'ConfigError';
    this.faults = faults;
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNonEmptyString = (v: unknown): v is string => typeof v === 'string' && v.trim().length > 0;

/** Validates a parsed configuration. Throws a ConfigError that lists every fault found. */
export function validateConfig(raw: unknown, source?: string): BoardConfig {
  if (!isRecord(raw)) throw new ConfigError(['the configuration must be a JSON object'], source);
  const faults: string[] = [];
  const merged = { ...defaultConfig, ...raw } as Record<string, unknown>;

  const positiveInt = (key: string): number => {
    const v = merged[key];
    if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
      faults.push(`${key} must be a positive whole number`);
      return 0;
    }
    return v;
  };
  const stringList = (key: string): string[] => {
    const v = merged[key];
    if (!Array.isArray(v) || !v.every(isNonEmptyString)) {
      faults.push(`${key} must be a list of non-empty strings`);
      return [];
    }
    return v;
  };

  const port = positiveInt('port');
  const doneWindowDays = positiveInt('doneWindowDays');
  const inboxWindowDays = positiveInt('inboxWindowDays');
  const projects = stringList('projects').map((p) => p.toUpperCase());
  const archiveStatuses = stringList('archiveStatuses');
  const cardQueries = stringList('cardQueries').map((q) => q.trim());

  let jiraBaseUrl = '';
  if (!isNonEmptyString(merged.jiraBaseUrl) || !/^https:\/\//i.test(merged.jiraBaseUrl)) {
    faults.push('jiraBaseUrl must be an https URL');
  } else {
    jiraBaseUrl = merged.jiraBaseUrl.replace(/\/+$/, '');
  }

  let sprintField = '';
  if (!isNonEmptyString(merged.sprintField)) faults.push('sprintField must be a non-empty string');
  else sprintField = merged.sprintField;

  const columns: ColumnConfig[] = [];
  if (!Array.isArray(merged.columns) || merged.columns.length === 0) {
    faults.push('columns must be a non-empty list');
  } else {
    const seen = new Set<string>();
    merged.columns.forEach((c: unknown, i: number) => {
      if (!isRecord(c) || !isNonEmptyString(c.id) || !isNonEmptyString(c.name)) {
        faults.push(`columns[${i}] needs a non-empty id and name`);
        return;
      }
      if (!ROLES.includes(c.role as ColumnRole)) {
        faults.push(`column "${c.id}": role must be one of ${ROLES.join(', ')}`);
        return;
      }
      if (seen.has(c.id)) {
        faults.push(`duplicate column id "${c.id}"`);
        return;
      }
      seen.add(c.id);
      columns.push({ id: c.id, name: c.name, role: c.role as ColumnRole });
    });
    for (const role of ['todo', 'done'] as const) {
      const count = merged.columns.filter((c: unknown) => isRecord(c) && c.role === role).length;
      if (count !== 1) faults.push(`there must be exactly one column with role "${role}", found ${count}`);
    }
  }

  const statusMappings: StatusMapping[] = [];
  if (!Array.isArray(merged.statusMappings)) {
    faults.push('statusMappings must be a list');
  } else {
    const ids = new Set(columns.map((c) => c.id));
    merged.statusMappings.forEach((m: unknown, i: number) => {
      if (!isRecord(m) || !isNonEmptyString(m.status) || !isNonEmptyString(m.column)) {
        faults.push(`statusMappings[${i}] needs a status and a column`);
        return;
      }
      if (m.project !== undefined && !isNonEmptyString(m.project)) {
        faults.push(`statusMappings[${i}]: project must be a non-empty string when given`);
        return;
      }
      if (!ids.has(m.column)) {
        faults.push(`status "${m.status}" maps to unknown column "${m.column}"`);
        return;
      }
      const mapping: StatusMapping = { status: m.status, column: m.column };
      if (m.project !== undefined) mapping.project = (m.project as string).toUpperCase();
      statusMappings.push(mapping);
    });
  }

  if (faults.length > 0) throw new ConfigError(faults, source);
  return { port, jiraBaseUrl, sprintField, projects, cardQueries, columns, statusMappings, archiveStatuses, doneWindowDays, inboxWindowDays };
}

/** Reads the configuration file, writing the default first if the file does not exist. */
export function loadConfig(path: string = defaultConfigPath()): BoardConfig {
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(defaultConfig, null, 2)}\n`, 'utf8');
    return structuredClone(defaultConfig);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new ConfigError([`the file is not valid JSON (${(e as Error).message})`], path);
  }
  return validateConfig(raw, path);
}
