import type { StatusCategory } from './columns.ts';
import { projectOfKey } from './linker.ts';
import type { JiraIssue } from './repos.ts';

export interface JiraCredentials {
  email: string;
  token: string;
}

export type JiraErrorKind = 'auth' | 'http' | 'network';

export class JiraError extends Error {
  readonly kind: JiraErrorKind;
  readonly status: number | null;
  constructor(kind: JiraErrorKind, message: string, status: number | null = null) {
    super(message);
    this.name = 'JiraError';
    this.kind = kind;
    this.status = status;
  }
}

/** Reads the credentials from the environment. Returns null when either is missing. */
export function credentialsFromEnv(env: NodeJS.ProcessEnv = process.env): JiraCredentials | null {
  const email = env.SESSION_BOARD_JIRA_EMAIL?.trim();
  const token = env.SESSION_BOARD_JIRA_TOKEN?.trim();
  return email && token ? { email, token } : null;
}

type Raw = Record<string, unknown>;
const rec = (v: unknown): Raw | null => (typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Raw) : null);
const str = (v: unknown): string | null => (typeof v === 'string' && v.length > 0 ? v : null);

/** Jira writes offsets as +0530; Date.parse wants +05:30. */
export function parseJiraDate(v: unknown): number | null {
  const s = str(v);
  if (!s) return null;
  const ms = Date.parse(s.replace(/([+-]\d{2})(\d{2})$/, '$1:$2'));
  return Number.isNaN(ms) ? null : ms;
}

const CATEGORIES: readonly StatusCategory[] = ['new', 'indeterminate', 'done'];

/** The sprint field is a list of sprints the issue has been in. Prefer the active one, then the latest. */
function sprintName(v: unknown): string | null {
  if (!Array.isArray(v) || v.length === 0) return null;
  const sprints = v.map(rec).filter((s): s is Raw => s !== null);
  const pick = sprints.find((s) => s.state === 'active') ?? sprints.at(-1);
  return pick ? str(pick.name) : null;
}

/** Turns one issue from a search response into the board's shape. Returns null if it has no key or status. */
export function parseIssue(raw: unknown, sprintField: string, now: number): JiraIssue | null {
  const issue = rec(raw);
  const key = str(issue?.key);
  const fields = rec(issue?.fields);
  const status = rec(fields?.status);
  const statusName = str(status?.name);
  if (!key || !fields || !statusName) return null;

  const categoryKey = str(rec(status?.statusCategory)?.key);
  const statusCategory = CATEGORIES.includes(categoryKey as StatusCategory) ? (categoryKey as StatusCategory) : 'indeterminate';

  return {
    key: key.toUpperCase(),
    project: str(rec(fields.project)?.key)?.toUpperCase() ?? projectOfKey(key),
    summary: str(fields.summary) ?? key,
    status: statusName,
    statusCategory,
    issueType: str(rec(fields.issuetype)?.name),
    sprint: sprintName(fields[sprintField]),
    assignee: str(rec(fields.assignee)?.displayName),
    statusChangedAt:
      parseJiraDate(fields.statuscategorychangedate) ?? parseJiraDate(fields.resolutiondate) ?? parseJiraDate(fields.updated),
    fetchedAt: now,
  };
}

const MAX_PAGES = 20;

/**
 * Read-only Jira Cloud client. It can search by JQL and nothing else: there is no
 * method here that creates, edits or transitions an issue.
 */
export class JiraClient {
  private readonly baseUrl: string;
  private readonly auth: string;
  private readonly sprintField: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { baseUrl: string; credentials: JiraCredentials; sprintField: string; fetchImpl?: typeof fetch }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.auth = `Basic ${Buffer.from(`${options.credentials.email}:${options.credentials.token}`).toString('base64')}`;
    this.sprintField = options.sprintField;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  /** Every issue matching the JQL. */
  async search(jql: string, now: number): Promise<JiraIssue[]> {
    const fields = ['summary', 'status', 'issuetype', 'assignee', 'project', 'statuscategorychangedate', 'resolutiondate', 'updated', this.sprintField];
    const issues: JiraIssue[] = [];
    let nextPageToken: string | undefined;

    for (let page = 0; page < MAX_PAGES; page++) {
      const body = await this.post('/rest/api/3/search/jql', { jql, fields, maxResults: 100, ...(nextPageToken ? { nextPageToken } : {}) });
      const list = Array.isArray(body.issues) ? body.issues : [];
      for (const raw of list) {
        const parsed = parseIssue(raw, this.sprintField, now);
        if (parsed) issues.push(parsed);
      }
      nextPageToken = str(body.nextPageToken) ?? undefined;
      if (!nextPageToken || list.length === 0) break;
    }
    return issues;
  }

  /** The issues with these keys. Keys Jira does not return (deleted, or not visible) are simply absent. */
  async byKeys(keys: string[], now: number): Promise<JiraIssue[]> {
    const safe = keys.filter((k) => /^[A-Z][A-Z0-9]+-\d+$/.test(k));
    const issues: JiraIssue[] = [];
    for (let i = 0; i < safe.length; i += 50) {
      issues.push(...(await this.search(`key in (${safe.slice(i, i + 50).join(', ')})`, now)));
    }
    return issues;
  }

  private async post(path: string, payload: unknown): Promise<Raw> {
    let response: Response;
    try {
      response = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method: 'POST',
        headers: { Authorization: this.auth, Accept: 'application/json', 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new JiraError('network', `Could not reach Jira: ${(e as Error).message}`);
    }
    if (response.status === 401 || response.status === 403) {
      throw new JiraError('auth', `Jira rejected the credentials (HTTP ${response.status})`, response.status);
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw new JiraError('http', `Jira returned HTTP ${response.status}: ${text.slice(0, 200)}`, response.status);
    }
    return rec(await response.json()) ?? {};
  }
}
