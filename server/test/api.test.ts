import type { FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp } from '../src/api.ts';
import type { BoardView } from '../src/board.ts';
import { defaultConfig, validateConfig, type BoardConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { Store, type JiraIssue, type SessionInput } from '../src/repos.ts';

const DAY = 86_400_000;
const now = Date.UTC(2026, 11, 21);
const HOST = { host: '127.0.0.1:4317' };

const issue = (key: string, status: string, category: JiraIssue['statusCategory'], over: Partial<JiraIssue> = {}): JiraIssue => ({
  key,
  project: key.split('-')[0]!,
  summary: `Summary ${key}`,
  status,
  statusCategory: category,
  issueType: 'Task',
  sprint: 'Sprint 42',
  assignee: 'A Person',
  statusChangedAt: now - DAY,
  fetchedAt: now,
  ...over,
});
const session = (id: string, over: Partial<SessionInput> = {}): SessionInput => ({
  sessionId: id,
  title: `session ${id}`,
  firstPrompt: null,
  gitBranch: null,
  cwd: "C:\\dev\\it's here",
  lastModified: now - 1000,
  createdAt: now - 5000,
  ...over,
});

let store: Store;
let app: FastifyInstance;
let refreshed: string[];
const start = (cfg: BoardConfig = defaultConfig) => {
  store = new Store(openDb(':memory:'));
  refreshed = [];
  app = buildApp({ store, cfg, now: () => now, jiraState: () => ({ state: 'unconfigured' }), refreshIssues: (keys) => refreshed.push(...keys) });
};
beforeEach(() => start());
afterEach(() => app.close());

const call = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method, url, headers: { ...HOST, ...headers }, ...(payload === undefined ? {} : { payload: payload as object }) });
const board = async (): Promise<BoardView> => (await call('GET', '/api/board')).json();
const column = (b: BoardView, id: string) => b.columns.find((c) => c.id === id)!.cards.map((c) => c.jiraKey ?? c.title);

describe('GET /api/board', () => {
  it('places linked cards by Jira status and unlinked cards by their stored column', async () => {
    for (const [key, status, cat] of [['ABC-1', 'To Do', 'new'], ['ABC-2', 'In Progress', 'indeterminate'], ['XYZ-3', 'In Review', 'indeterminate'], ['ABC-4', 'Done', 'done']] as const) {
      store.createCard({ title: key, jiraKey: key, now });
      store.upsertIssues([issue(key, status, cat)]);
    }
    store.createCard({ title: 'ad hoc', manualColumnId: 'in-review', now });
    store.createCard({ title: 'new idea', now });

    const b = await board();
    expect(b.columns.map((c) => c.name)).toEqual(['Todo', 'In Progress', 'In Review', 'Done']);
    expect(column(b, 'todo')).toEqual(['ABC-1', 'new idea']);
    expect(column(b, 'in-progress')).toEqual(['ABC-2']);
    expect(column(b, 'in-review')).toEqual(['XYZ-3', 'ad hoc']);
    expect(column(b, 'done')).toEqual(['ABC-4']);
    const linked = b.columns[0]!.cards[0]!;
    expect(linked).toMatchObject({ title: 'Summary ABC-1', followsJira: true, jiraUrl: 'https://your-site.atlassian.net/browse/ABC-1', sprint: 'Sprint 42' });
  });

  it('hides Removed tickets, hand-archived cards, and cards done longer ago than the window', async () => {
    store.createCard({ title: 'r', jiraKey: 'ABC-1', now });
    store.upsertIssues([issue('ABC-1', 'Removed', 'done')]);
    store.createCard({ title: 'old', jiraKey: 'ABC-2', now });
    store.upsertIssues([issue('ABC-2', 'Done', 'done', { statusChangedAt: now - 15 * DAY })]);
    store.createCard({ title: 'recent', jiraKey: 'ABC-3', now });
    store.upsertIssues([issue('ABC-3', 'Done', 'done', { statusChangedAt: now - 13 * DAY })]);
    const manual = store.createCard({ title: 'gone', now });
    store.updateCard(manual.id, { archivedAt: now });
    const oldManual = store.createCard({ title: 'old manual', manualColumnId: 'done', now: now - 30 * DAY });
    store.updateCard(oldManual.id, { columnChangedAt: now - 20 * DAY });

    const b = await board();
    expect(b.columns.flatMap((c) => c.cards.map((x) => x.jiraKey ?? x.title))).toEqual(['ABC-3']);
  });

  it('marks an unmapped status and lets a linked card with no Jira data be placed by hand', async () => {
    store.createCard({ title: 'x', jiraKey: 'DEV-1', now });
    store.upsertIssues([issue('DEV-1', 'Code Review', 'indeterminate')]);
    store.createCard({ title: 'not fetched yet', jiraKey: 'DEV-2', manualColumnId: 'in-review', now });
    const b = await board();
    expect(b.columns[1]!.cards[0]).toMatchObject({ jiraKey: 'DEV-1', unmapped: true });
    expect(b.columns[2]!.cards[0]).toMatchObject({ jiraKey: 'DEV-2', followsJira: false, status: null });
  });

  it('redraws for a three-column configuration, sending cards from a removed column to todo', async () => {
    const three = validateConfig({
      ...defaultConfig,
      columns: [
        { id: 'backlog', name: 'Backlog', role: 'todo' },
        { id: 'doing', name: 'Doing', role: 'active' },
        { id: 'shipped', name: 'Shipped', role: 'done' },
      ],
      statusMappings: [{ status: 'In Progress', column: 'doing' }],
    });
    start(three);
    store.createCard({ title: 'was in review', manualColumnId: 'in-review', now });
    store.createCard({ title: 'j', jiraKey: 'ABC-9', now });
    store.upsertIssues([issue('ABC-9', 'In Progress', 'indeterminate')]);
    const b = await board();
    expect(b.columns.map((c) => c.name)).toEqual(['Backlog', 'Doing', 'Shipped']);
    expect(column(b, 'backlog')).toEqual(['was in review']);
    expect(column(b, 'doing')).toEqual(['ABC-9']);
  });

  it('lists the projects to filter by: configured ones first, then any others on the board', async () => {
    start(validateConfig({ ...defaultConfig, projects: ['ABC', 'XYZ'] }));
    store.createCard({ title: 'd', jiraKey: 'DEV-1', now });
    store.createCard({ title: 's', jiraKey: 'XYZ-1', now });
    store.createCard({ title: 'ad hoc', now });
    const archived = store.createCard({ title: 'gone', jiraKey: 'OLD-1', now });
    store.updateCard(archived.id, { archivedAt: now });
    const b = await board();
    expect(b.projects).toEqual(['ABC', 'XYZ', 'DEV']);
    expect(b.columns[0]!.cards.map((c) => c.project)).toEqual(['DEV', 'XYZ', null]);
  });

  it('counts sessions per card and in the inbox', async () => {
    const card = store.createCard({ title: 'c', now });
    store.upsertSessions([session('a'), session('b'), session('old', { lastModified: now - 15 * DAY })]);
    store.setLink('a', card.id, 'manual');
    const b = await board();
    expect(b.columns[0]!.cards[0]).toMatchObject({ sessionCount: 1, lastActivity: now - 1000 });
    expect(b).toMatchObject({ inboxCount: 1, sessionCount: 3, jira: { state: 'unconfigured' } });
  });
});

describe('inbox', () => {
  it('lists recent unlinked sessions with suggestions and a resume command', async () => {
    const card = store.createCard({ title: 'ABC-1', jiraKey: 'ABC-1', now });
    store.upsertSessions([session('a', { firstPrompt: 'compare ABC-1 and ABC-2' }), session('old', { lastModified: now - 15 * DAY })]);
    const inbox = (await call('GET', '/api/inbox')).json();
    expect(inbox.total).toBe(1);
    expect(inbox.items[0]).toMatchObject({
      sessionId: 'a',
      suggestions: [{ key: 'ABC-1', cardId: card.id }, { key: 'ABC-2', cardId: null }],
      resumeCommand: "Set-Location 'C:\\dev\\it''s here'; claude --resume a",
    });
  });

  it('gives a link that opens the session in the Claude desktop app, only for well-formed session ids', async () => {
    const id = '0a1b2c3d-1111-4222-8333-444455556666';
    store.upsertSessions([session(id), session('not-a-uuid&x=1')]);
    const items: { sessionId: string; openUrl: string | null }[] = (await call('GET', '/api/inbox')).json().items;
    expect(items.find((i) => i.sessionId === id)!.openUrl).toBe(`claude://resume?session=${id}`);
    expect(items.find((i) => i.sessionId !== id)!.openUrl).toBeNull();
  });

  it('filters, limits, and hides', async () => {
    store.upsertSessions([session('a', { title: 'log probe' }), session('b', { title: 'other' }), session('c', { title: 'another' })]);
    expect((await call('GET', '/api/inbox?q=PROBE')).json().items.map((i: { sessionId: string }) => i.sessionId)).toEqual(['a']);
    const limited = (await call('GET', '/api/inbox?limit=2')).json();
    expect(limited.total).toBe(3);
    expect(limited.items).toHaveLength(2);
    expect((await call('POST', '/api/inbox/hide', { sessionIds: ['a', 'b'] })).statusCode).toBe(200);
    expect((await call('GET', '/api/inbox')).json().total).toBe(1);
  });
});

describe('cards', () => {
  it('creates an unlinked card from a session and shows it in the detail', async () => {
    store.upsertSessions([session('a')]);
    const created = await call('POST', '/api/cards', { title: '  Log probe ', sessionId: 'a' });
    expect(created.statusCode).toBe(201);
    const id = created.json().card.id;
    const detail = (await call('GET', `/api/cards/${id}`)).json();
    expect(detail.card).toMatchObject({ title: 'Log probe', columnId: 'todo', hidden: null });
    expect(detail.sessions).toHaveLength(1);
    expect(detail.sessions[0]).toMatchObject({ sessionId: 'a', linkSource: 'manual' });
  });

  it('creates a Jira card, asks for a refresh, and links sessions that name the key', async () => {
    store.upsertSessions([session('a', { gitBranch: 'abc-77-thing' })]);
    const created = await call('POST', '/api/cards', { jiraKey: 'abc-77' });
    expect(created.json().card).toMatchObject({ jiraKey: 'ABC-77', title: 'ABC-77', sessionCount: 1 });
    expect(refreshed).toEqual(['ABC-77']);
  });

  it('refuses a duplicate key, pointing at the existing card', async () => {
    const first = (await call('POST', '/api/cards', { jiraKey: 'ABC-1' })).json().card.id;
    const second = await call('POST', '/api/cards', { jiraKey: 'ABC-1' });
    expect(second.statusCode).toBe(409);
    expect(second.json().cardId).toBe(first);
  });

  it.each([
    [{}, /title or a jiraKey/],
    [{ jiraKey: 'not a key' }, /ABC-123/],
    [{ title: 't', columnId: 'nope' }, /Unknown column/],
  ])('rejects %j', async (payload, message) => {
    const r = await call('POST', '/api/cards', payload);
    expect(r.statusCode).toBe(400);
    expect(r.json().error).toMatch(message);
  });

  it('moves an unlinked card and records when', async () => {
    const card = store.createCard({ title: 'c', now: now - DAY });
    const r = await call('PATCH', `/api/cards/${card.id}`, { columnId: 'done' });
    expect(r.json().card.columnId).toBe('done');
    expect(store.getCard(card.id)).toMatchObject({ manualColumnId: 'done', columnChangedAt: now });
  });

  it('refuses to move a card that follows Jira', async () => {
    const card = store.createCard({ title: 'c', jiraKey: 'ABC-1', now });
    store.upsertIssues([issue('ABC-1', 'To Do', 'new')]);
    const r = await call('PATCH', `/api/cards/${card.id}`, { columnId: 'done' });
    expect(r.statusCode).toBe(409);
    expect((await board()).columns[0]!.cards).toHaveLength(1);
  });

  it('renames, links to a ticket, archives and restores', async () => {
    const card = store.createCard({ title: 'c', now });
    await call('PATCH', `/api/cards/${card.id}`, { title: 'renamed', jiraKey: 'XYZ-5' });
    expect(store.getCard(card.id)).toMatchObject({ title: 'renamed', jiraKey: 'XYZ-5' });
    expect(refreshed).toEqual(['XYZ-5']);
    expect((await call('PATCH', `/api/cards/${card.id}`, { archived: true })).json().card.hidden).toBe('archived');
    expect((await call('PATCH', `/api/cards/${card.id}`, { archived: false, jiraKey: null })).json().card).toMatchObject({ hidden: null, jiraKey: null });
  });

  it('answers 404 for a card that does not exist', async () => {
    expect((await call('GET', '/api/cards/999')).statusCode).toBe(404);
    expect((await call('GET', '/api/cards/abc')).statusCode).toBe(404);
  });

  it('finds archived cards by search', async () => {
    const card = store.createCard({ title: 'Log probe', now });
    store.updateCard(card.id, { archivedAt: now });
    const found = (await call('GET', '/api/search?q=probe')).json().cards;
    expect(found).toHaveLength(1);
    expect(found[0].hidden).toBe('archived');
    expect((await call('GET', '/api/search?q=p')).json().cards).toEqual([]);
  });
});

describe('session links', () => {
  it('links, moves and unlinks a session', async () => {
    store.upsertSessions([session('a')]);
    const one = store.createCard({ title: '1', now });
    const two = store.createCard({ title: '2', now });
    expect((await call('PUT', '/api/sessions/a/link', { cardId: one.id })).statusCode).toBe(200);
    await call('PUT', '/api/sessions/a/link', { cardId: two.id });
    expect(store.sessionsForCard(one.id)).toHaveLength(0);
    expect(store.linkSources().get('a')).toBe('manual');
    await call('DELETE', '/api/sessions/a/link');
    expect(store.unlinkedSessions()).toHaveLength(1);
  });

  it('answers 404 for an unknown session or card', async () => {
    store.upsertSessions([session('a')]);
    expect((await call('PUT', '/api/sessions/zzz/link', { cardId: 1 })).statusCode).toBe(404);
    expect((await call('PUT', '/api/sessions/a/link', { cardId: 999 })).statusCode).toBe(404);
  });
});

describe('local-only guard', () => {
  it('refuses a request addressed to another host name', async () => {
    expect((await call('GET', '/api/board', undefined, { host: 'evil.example:4317' })).statusCode).toBe(403);
  });
  it('refuses a write that another site made', async () => {
    const r = await call('POST', '/api/cards', { title: 'x' }, { origin: 'https://evil.example' });
    expect(r.statusCode).toBe(403);
    expect(store.listCards()).toHaveLength(0);
  });
  it('accepts the board page itself', async () => {
    expect((await call('POST', '/api/cards', { title: 'x' }, { origin: 'http://127.0.0.1:4317' })).statusCode).toBe(201);
    expect((await call('GET', '/api/board', undefined, { host: 'localhost:4317' })).statusCode).toBe(200);
  });
});
