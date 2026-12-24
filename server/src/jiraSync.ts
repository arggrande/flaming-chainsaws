import type { BoardConfig } from './config.ts';
import { applyAutoLinks } from './indexer.ts';
import { JiraError, type JiraClient } from './jira.ts';
import type { JiraIssue, Store } from './repos.ts';

export type JiraState =
  | { state: 'ok'; lastOkAt: number }
  | { state: 'unconfigured' }
  | { state: 'error'; kind: 'auth' | 'http' | 'network'; message: string; at: number; lastOkAt: number | null }
  | { state: 'pending' };

const META_OK = 'jira_last_ok_at';
const META_ERROR = 'jira_error';

/** What the UI should say about Jira: fine, never configured, or failing since when. */
export function jiraState(store: Store, configured: boolean): JiraState {
  if (!configured) return { state: 'unconfigured' };
  const ok = store.getMeta(META_OK);
  const lastOkAt = ok === null ? null : Number(ok);
  const error = store.getMeta(META_ERROR);
  if (error !== null) {
    const e = JSON.parse(error) as { kind: 'auth' | 'http' | 'network'; message: string; at: number };
    return { state: 'error', ...e, lastOkAt };
  }
  return lastOkAt === null ? { state: 'pending' } : { state: 'ok', lastOkAt };
}

/**
 * One sync pass. Runs each configured card query and creates a card for every
 * ticket returned that has none, then refreshes every other linked ticket. Reads only.
 */
export async function syncJira(
  store: Store,
  client: JiraClient,
  cfg: BoardConfig,
  now: number,
): Promise<{ created: number; refreshed: number; autoLinked: number }> {
  const found = new Map<string, JiraIssue>();
  for (const jql of cfg.cardQueries) {
    for (const issue of await client.search(jql, now)) found.set(issue.key, issue);
  }
  const queried = [...found.values()];
  store.upsertIssues(queried);

  let created = 0;
  for (const issue of queried) {
    if (store.getCardByKey(issue.key)) continue;
    store.createCard({ title: issue.summary, jiraKey: issue.key, now });
    created++;
  }

  const fetched = new Set(found.keys());
  const others = store
    .listCards()
    .filter((c) => c.jiraKey !== null && c.archivedAt === null && !fetched.has(c.jiraKey))
    .map((c) => c.jiraKey!);
  const refreshed = await client.byKeys(others, now);
  store.upsertIssues(refreshed);

  return { created, refreshed: queried.length + refreshed.length, autoLinked: applyAutoLinks(store, cfg, now) };
}

/** Runs a sync and records the outcome. Never throws: a failure leaves the last known data in place. */
export async function runJiraSync(store: Store, client: JiraClient, cfg: BoardConfig, now: number): Promise<JiraState> {
  try {
    await syncJira(store, client, cfg, now);
    store.setMeta(META_OK, String(now));
    store.setMeta(META_ERROR, null);
  } catch (e) {
    const kind = e instanceof JiraError ? e.kind : 'http';
    store.setMeta(META_ERROR, JSON.stringify({ kind, message: (e as Error).message, at: now }));
  }
  return jiraState(store, true);
}
