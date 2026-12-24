import { beforeEach, describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { credentialsFromEnv, JiraClient, JiraError, parseIssue, parseJiraDate } from '../src/jira.ts';
import { jiraState, runJiraSync, syncJira } from '../src/jiraSync.ts';
import { Store } from '../src/repos.ts';

const now = Date.UTC(2026, 11, 21);
const SPRINT = 'customfield_10020';

// Shape of one issue from POST /rest/api/3/search/jql, as observed on the site on
// 2026-12-24: the sprint field is a list of { id, name, state, boardId, ... }.
const raw = (key: string, status: string, category: string, extra: Record<string, unknown> = {}) => ({
  id: '1',
  key,
  fields: {
    summary: `Summary of ${key}`,
    status: { name: status, id: '1', statusCategory: { key: category, name: status } },
    issuetype: { id: '10001', name: 'Story', hierarchyLevel: 0 },
    project: { id: '10000', key: key.split('-')[0], name: 'ABC' },
    assignee: { accountId: 'abc', displayName: 'A Person' },
    statuscategorychangedate: '2026-12-16T13:08:00.000+0530',
    updated: '2026-12-17T09:00:00.000+0530',
    [SPRINT]: [
      { id: 1, name: 'Sprint 41', state: 'closed' },
      { id: 2, name: 'Sprint 42', state: 'active' },
    ],
    ...extra,
  },
});

type Call = { url: string; body: { jql: string; nextPageToken?: string; fields: string[] }; headers: Record<string, string> };

function fakeFetch(respond: (call: Call) => { status?: number; json?: unknown } | Error) {
  const calls: Call[] = [];
  const impl = (async (url: string | URL | Request, init?: RequestInit) => {
    const call: Call = { url: String(url), body: JSON.parse(String(init?.body)), headers: init?.headers as Record<string, string> };
    calls.push(call);
    const r = respond(call);
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.json ?? {}), { status: r.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  }) as typeof fetch;
  return { impl, calls };
}

const client = (impl: typeof fetch) =>
  new JiraClient({ baseUrl: 'https://example.atlassian.net/', credentials: { email: 'me@example.com', token: 'secret' }, sprintField: SPRINT, fetchImpl: impl });

describe('parsing', () => {
  it('reads Jira dates with a +0530 offset', () => {
    expect(parseJiraDate('2026-12-16T13:08:00.000+0530')).toBe(Date.UTC(2026, 11, 16, 7, 38));
    expect(parseJiraDate(undefined)).toBeNull();
    expect(parseJiraDate('nonsense')).toBeNull();
  });

  it('maps an issue, taking the active sprint', () => {
    expect(parseIssue(raw('ABC-1', 'In Review', 'indeterminate'), SPRINT, now)).toEqual({
      key: 'ABC-1',
      project: 'ABC',
      summary: 'Summary of ABC-1',
      status: 'In Review',
      statusCategory: 'indeterminate',
      issueType: 'Story',
      sprint: 'Sprint 42',
      assignee: 'A Person',
      statusChangedAt: Date.UTC(2026, 11, 16, 7, 38),
      fetchedAt: now,
    });
  });

  it('copes with missing optional fields', () => {
    const issue = parseIssue({ key: 'XYZ-2', fields: { status: { name: 'To Do' } } }, SPRINT, now)!;
    expect(issue).toMatchObject({ project: 'XYZ', summary: 'XYZ-2', statusCategory: 'indeterminate', sprint: null, assignee: null, statusChangedAt: null });
  });

  it('skips an issue with no status', () => {
    expect(parseIssue({ key: 'XYZ-2', fields: {} }, SPRINT, now)).toBeNull();
  });
});

describe('credentialsFromEnv', () => {
  it('needs both values', () => {
    expect(credentialsFromEnv({})).toBeNull();
    expect(credentialsFromEnv({ SESSION_BOARD_JIRA_EMAIL: 'a@b.c' })).toBeNull();
    expect(credentialsFromEnv({ SESSION_BOARD_JIRA_EMAIL: 'a@b.c', SESSION_BOARD_JIRA_TOKEN: ' t ' })).toEqual({ email: 'a@b.c', token: 't' });
  });
});

describe('JiraClient', () => {
  it('posts the JQL to the enhanced search endpoint with basic auth', async () => {
    const f = fakeFetch(() => ({ json: { issues: [raw('ABC-1', 'To Do', 'new')] } }));
    const issues = await client(f.impl).search('project = ABC', now);
    expect(issues.map((i) => i.key)).toEqual(['ABC-1']);
    expect(f.calls[0]!.url).toBe('https://example.atlassian.net/rest/api/3/search/jql');
    expect(f.calls[0]!.body.jql).toBe('project = ABC');
    expect(f.calls[0]!.body.fields).toContain(SPRINT);
    expect(f.calls[0]!.headers.Authorization).toBe(`Basic ${Buffer.from('me@example.com:secret').toString('base64')}`);
  });

  it('follows nextPageToken', async () => {
    const f = fakeFetch((call) =>
      call.body.nextPageToken === 'p2'
        ? { json: { issues: [raw('ABC-2', 'Done', 'done')] } }
        : { json: { issues: [raw('ABC-1', 'To Do', 'new')], nextPageToken: 'p2' } },
    );
    expect((await client(f.impl).search('x', now)).map((i) => i.key)).toEqual(['ABC-1', 'ABC-2']);
    expect(f.calls).toHaveLength(2);
  });

  it('fetches by key in batches and drops anything that is not a key', async () => {
    const f = fakeFetch(() => ({ json: { issues: [] } }));
    const keys = Array.from({ length: 51 }, (_, i) => `ABC-${i + 1}`);
    await client(f.impl).byKeys([...keys, 'x) OR project = SECRET'], now);
    expect(f.calls).toHaveLength(2);
    expect(f.calls[0]!.body.jql.startsWith('key in (ABC-1, ABC-2')).toBe(true);
    expect(f.calls.map((c) => c.body.jql).join(' ')).not.toContain('SECRET');
  });

  it('makes no request for an empty key list', async () => {
    const f = fakeFetch(() => ({ json: { issues: [] } }));
    expect(await client(f.impl).byKeys([], now)).toEqual([]);
    expect(f.calls).toHaveLength(0);
  });

  it.each([
    [401, 'auth'],
    [403, 'auth'],
    [500, 'http'],
  ] as const)('reports HTTP %i as %s', async (status, kind) => {
    const f = fakeFetch(() => ({ status, json: {} }));
    await expect(client(f.impl).search('x', now)).rejects.toMatchObject({ name: 'JiraError', kind, status });
  });

  it('reports an unreachable server as a network error', async () => {
    const f = fakeFetch(() => new Error('getaddrinfo ENOTFOUND'));
    const error = await client(f.impl).search('x', now).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(JiraError);
    expect((error as JiraError).kind).toBe('network');
  });
});

describe('sync', () => {
  let store: Store;
  beforeEach(() => {
    store = new Store(openDb(':memory:'));
  });

  const sprintQuery = "assignee = currentUser() AND project = ABC AND sprint in openSprints()";
  const openQuery = "assignee = currentUser() AND project = XYZ AND statusCategory != Done";
  const twoQueries = { ...defaultConfig, cardQueries: [sprintQuery, openQuery] };
  const respond = (call: Call) => {
    if (call.body.jql === sprintQuery) return { json: { issues: [raw('ABC-1', 'In Progress', 'indeterminate')] } };
    if (call.body.jql === openQuery) return { json: { issues: [raw('XYZ-2', 'To Do', 'new')] } };
    return { json: { issues: [raw('DEV-9', 'Done', 'done')] } };
  };

  it("defaults to one query: your tickets in any open sprint", () => {
    expect(defaultConfig.cardQueries).toEqual(["assignee = currentUser() AND sprint in openSprints()"]);
  });

  it('creates one card for a ticket that several queries return', async () => {
    const cfg = { ...defaultConfig, cardQueries: ['a', 'b'] };
    const f = fakeFetch(() => ({ json: { issues: [raw('ABC-1', 'To Do', 'new')] } }));
    expect((await syncJira(store, client(f.impl), cfg, now)).created).toBe(1);
    expect(store.listCards()).toHaveLength(1);
  });

  it('creates no cards when there are no card queries, but still refreshes linked tickets', async () => {
    store.createCard({ title: 'hand linked', jiraKey: 'DEV-9', now });
    const f = fakeFetch(respond);
    const result = await syncJira(store, client(f.impl), { ...defaultConfig, cardQueries: [] }, now);
    expect(result).toMatchObject({ created: 0, refreshed: 1 });
    expect(f.calls.map((c) => c.body.jql)).toEqual(['key in (DEV-9)']);
  });

  it('creates cards for the card queries, refreshes other linked tickets, and links waiting sessions', async () => {
    store.createCard({ title: 'hand linked', jiraKey: 'DEV-9', now });
    store.createCard({ title: 'ad hoc', now });
    store.upsertSessions([{ sessionId: 'a', title: 'ABC-1 work', firstPrompt: null, gitBranch: null, cwd: null, lastModified: now, createdAt: now }]);
    const f = fakeFetch(respond);

    const result = await syncJira(store, client(f.impl), twoQueries, now);

    expect(result).toEqual({ created: 2, refreshed: 3, autoLinked: 1 });
    expect(store.getCardByKey('ABC-1')?.title).toBe('Summary of ABC-1');
    expect(store.getIssue('DEV-9')?.status).toBe('Done');
    expect(f.calls[2]!.body.jql).toBe('key in (DEV-9)');
    expect(store.listCards()).toHaveLength(4);
  });

  it('does not duplicate cards on the next pass', async () => {
    const f = fakeFetch(respond);
    await syncJira(store, client(f.impl), twoQueries, now);
    expect((await syncJira(store, client(f.impl), twoQueries, now)).created).toBe(0);
    expect(store.listCards()).toHaveLength(2);
  });

  it('records success, then keeps the old data and the last good time when Jira fails', async () => {
    const good = fakeFetch(respond);
    expect(await runJiraSync(store, client(good.impl), twoQueries, now)).toEqual({ state: 'ok', lastOkAt: now });

    const bad = fakeFetch(() => ({ status: 401 }));
    const state = await runJiraSync(store, client(bad.impl), twoQueries, now + 1000);
    expect(state).toMatchObject({ state: 'error', kind: 'auth', at: now + 1000, lastOkAt: now });
    expect(store.getIssue('ABC-1')?.status).toBe('In Progress');

    expect(await runJiraSync(store, client(good.impl), twoQueries, now + 2000)).toEqual({ state: 'ok', lastOkAt: now + 2000 });
  });

  it('reports unconfigured and pending states', () => {
    expect(jiraState(store, false)).toEqual({ state: 'unconfigured' });
    expect(jiraState(store, true)).toEqual({ state: 'pending' });
  });
});
