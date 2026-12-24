// One-off check: run a single Jira sync against the real site and show what the board would do with it.
// Uses SESSION_BOARD_HOME if set. Prints ticket keys, statuses and sprint names; never the credentials.
import { join } from 'node:path';
import { placeIssue } from '../src/columns.ts';
import { dataDir, defaultConfigPath, loadConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { credentialsFromEnv, JiraClient } from '../src/jira.ts';
import { runJiraSync } from '../src/jiraSync.ts';
import { Store } from '../src/repos.ts';

const cfg = loadConfig(defaultConfigPath());
const credentials = credentialsFromEnv();
if (!credentials) {
  console.error('SESSION_BOARD_JIRA_EMAIL and SESSION_BOARD_JIRA_TOKEN are not both set in this process.');
  process.exit(2);
}

// Raw look at one issue, to confirm the response shape the parser assumes.
const auth = `Basic ${Buffer.from(`${credentials.email}:${credentials.token}`).toString('base64')}`;
const raw = await fetch(`${cfg.jiraBaseUrl}/rest/api/3/search/jql`, {
  method: 'POST',
  headers: { Authorization: auth, Accept: 'application/json', 'Content-Type': 'application/json' },
  body: JSON.stringify({ jql: cfg.cardQueries[0] ?? 'assignee = currentUser()', maxResults: 1, fields: ['status', 'statuscategorychangedate', cfg.sprintField] }),
});
console.log('raw status:', raw.status);
const rawBody = (await raw.json()) as { issues?: { key: string; fields: Record<string, unknown> }[]; nextPageToken?: string; isLast?: boolean };
const first = rawBody.issues?.[0];
console.log('raw top-level keys:', Object.keys(rawBody));
console.log('raw first issue:', JSON.stringify(first ? { key: first.key, fields: first.fields } : null, null, 2));

const store = new Store(openDb(join(dataDir(), 'board.db')));
const before = store.listCards().length;
const client = new JiraClient({ baseUrl: cfg.jiraBaseUrl, credentials, sprintField: cfg.sprintField });
const state = await runJiraSync(store, client, cfg, Date.now());
console.log('sync state:', JSON.stringify(state));
console.log(`cards before: ${before}, after: ${store.listCards().length}`);

const day = (ms: number | null) => (ms === null ? '-' : new Date(ms).toISOString().slice(0, 10));
for (const issue of store.listIssues().sort((a, b) => a.key.localeCompare(b.key, undefined, { numeric: true }))) {
  const placement = placeIssue(cfg, { project: issue.project, status: issue.status, category: issue.statusCategory });
  const where = placement.kind === 'archived' ? 'ARCHIVED' : `${placement.columnId}${placement.unmapped ? ' (unmapped)' : ''}`;
  console.log([issue.key.padEnd(9), issue.status.padEnd(12), where.padEnd(12), (issue.issueType ?? '-').padEnd(8), (issue.sprint ?? '-').padEnd(22), day(issue.statusChangedAt)].join(' | '));
}
store.db.close();
