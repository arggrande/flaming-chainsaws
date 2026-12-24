import { beforeEach, describe, expect, it } from 'vitest';
import { openDb } from '../src/db.ts';
import { Store, type JiraIssue } from '../src/repos.ts';
import type { SessionMeta } from '../src/linker.ts';

const session = (id: string, over: Partial<SessionMeta> = {}): SessionMeta & { createdAt: number | null } => ({
  sessionId: id,
  title: `title ${id}`,
  firstPrompt: null,
  gitBranch: null,
  cwd: 'C:\\dev',
  lastModified: 1000,
  createdAt: 500,
  ...over,
});

const issue = (key: string, over: Partial<JiraIssue> = {}): JiraIssue => ({
  key,
  project: key.split('-')[0]!,
  summary: `summary ${key}`,
  status: 'In Progress',
  statusCategory: 'indeterminate',
  issueType: 'Task',
  sprint: 'Sprint 1',
  assignee: 'Someone',
  statusChangedAt: 100,
  fetchedAt: 200,
  ...over,
});

let store: Store;
beforeEach(() => {
  store = new Store(openDb(':memory:'));
});

describe('sessions', () => {
  it('inserts then updates on the same id without losing inbox_hidden', () => {
    store.upsertSessions([session('a')]);
    store.setInboxHidden('a', true);
    store.upsertSessions([session('a', { title: 'renamed', lastModified: 2000 })]);
    const s = store.getSession('a')!;
    expect(s.title).toBe('renamed');
    expect(s.lastModified).toBe(2000);
    expect(s.inboxHidden).toBe(true);
    expect(store.countSessions()).toBe(1);
  });

  it('lists unlinked, unhidden sessions newest first', () => {
    store.upsertSessions([session('a', { lastModified: 1 }), session('b', { lastModified: 3 }), session('c', { lastModified: 2 })]);
    const card = store.createCard({ title: 'x', now: 1 });
    store.setLink('c', card.id, 'manual');
    store.setInboxHidden('a', true);
    expect(store.unlinkedSessions().map((s) => s.sessionId)).toEqual(['b']);
  });
});

describe('cards and links', () => {
  it('creates a card and finds it by Jira key, whatever the case', () => {
    const card = store.createCard({ title: 'T', jiraKey: 'abc-1', now: 10 });
    expect(card.jiraKey).toBe('ABC-1');
    expect(store.getCardByKey('ABC-1')?.id).toBe(card.id);
  });

  it('refuses a second card for the same Jira key', () => {
    store.createCard({ title: 'T', jiraKey: 'ABC-1', now: 10 });
    expect(() => store.createCard({ title: 'U', jiraKey: 'ABC-1', now: 11 })).toThrow();
  });

  it('updates only the fields given', () => {
    const card = store.createCard({ title: 'T', now: 10 });
    store.updateCard(card.id, { manualColumnId: 'in-review', columnChangedAt: 20 });
    const after = store.getCard(card.id)!;
    expect(after.title).toBe('T');
    expect(after.manualColumnId).toBe('in-review');
    expect(after.columnChangedAt).toBe(20);
  });

  it('moves a session between cards and reports the link source', () => {
    store.upsertSessions([session('a')]);
    const one = store.createCard({ title: '1', now: 1 });
    const two = store.createCard({ title: '2', now: 1 });
    store.setLink('a', one.id, 'auto');
    store.setLink('a', two.id, 'manual');
    expect(store.sessionsForCard(one.id)).toEqual([]);
    expect(store.sessionsForCard(two.id).map((s) => s.sessionId)).toEqual(['a']);
    expect(store.linkSources().get('a')).toBe('manual');
    store.removeLink('a');
    expect(store.linkSources().has('a')).toBe(false);
  });

  it('counts sessions and latest activity per card', () => {
    store.upsertSessions([session('a', { lastModified: 5 }), session('b', { lastModified: 9 })]);
    const card = store.createCard({ title: '1', now: 1 });
    store.setLink('a', card.id, 'auto');
    store.setLink('b', card.id, 'auto');
    expect(store.sessionStatsByCard().get(card.id)).toEqual({ count: 2, lastActivity: 9 });
  });

  it('searches cards by title, key and Jira summary', () => {
    store.createCard({ title: 'Log probe', now: 1 });
    store.createCard({ title: 'ABC-7', jiraKey: 'ABC-7', now: 1 });
    store.upsertIssues([issue('ABC-7', { summary: 'Rotate the certificates' })]);
    expect(store.searchCards('probe').map((c) => c.title)).toEqual(['Log probe']);
    expect(store.searchCards('abc-7')).toHaveLength(1);
    expect(store.searchCards('certif')).toHaveLength(1);
    expect(store.searchCards('100%')).toEqual([]);
  });
});

describe('jira issues and meta', () => {
  it('upserts issues', () => {
    store.upsertIssues([issue('ABC-1')]);
    store.upsertIssues([issue('ABC-1', { status: 'Done', statusCategory: 'done', fetchedAt: 300 })]);
    expect(store.getIssue('ABC-1')).toMatchObject({ status: 'Done', statusCategory: 'done', fetchedAt: 300 });
    expect(store.listIssues()).toHaveLength(1);
  });

  it('stores and clears meta values', () => {
    expect(store.getMeta('k')).toBeNull();
    store.setMeta('k', 'v');
    expect(store.getMeta('k')).toBe('v');
    store.setMeta('k', null);
    expect(store.getMeta('k')).toBeNull();
  });
});
