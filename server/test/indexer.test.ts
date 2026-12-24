import { beforeEach, describe, expect, it } from 'vitest';
import { defaultConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { applyAutoLinks, knownProjects, runIndex } from '../src/indexer.ts';
import { Store, type SessionInput } from '../src/repos.ts';
import type { SessionSource } from '../src/sessionSource.ts';

const now = Date.UTC(2026, 11, 21);
const s = (id: string, over: Partial<SessionInput> = {}): SessionInput => ({
  sessionId: id,
  title: null,
  firstPrompt: null,
  gitBranch: null,
  cwd: 'C:\\dev',
  lastModified: now - 1000,
  createdAt: now - 2000,
  ...over,
});
const fake = (sessions: SessionInput[]): SessionSource => ({ list: async () => sessions });

let store: Store;
beforeEach(() => {
  store = new Store(openDb(':memory:'));
});

describe('runIndex', () => {
  it('stores sessions and auto-links those naming a card', async () => {
    const card = store.createCard({ title: 'ABC-5', jiraKey: 'ABC-5', now });
    const result = await runIndex(store, fake([s('a', { gitBranch: 'abc-5-fix' }), s('b')]), defaultConfig, now);
    expect(result).toEqual({ sessions: 2, autoLinked: 1 });
    expect(store.sessionsForCard(card.id).map((x) => x.sessionId)).toEqual(['a']);
    expect(store.unlinkedSessions().map((x) => x.sessionId)).toEqual(['b']);
  });

  it('is idempotent across passes', async () => {
    store.createCard({ title: 'ABC-5', jiraKey: 'ABC-5', now });
    const source = fake([s('a', { gitBranch: 'ABC-5' })]);
    await runIndex(store, source, defaultConfig, now);
    expect(await runIndex(store, source, defaultConfig, now)).toEqual({ sessions: 1, autoLinked: 0 });
    expect(store.countSessions()).toBe(1);
  });

  it('never moves a manual link', async () => {
    const jira = store.createCard({ title: 'ABC-5', jiraKey: 'ABC-5', now });
    const other = store.createCard({ title: 'ad hoc', now });
    store.upsertSessions([s('a', { gitBranch: 'ABC-5' })]);
    store.setLink('a', other.id, 'manual');
    await runIndex(store, fake([s('a', { gitBranch: 'ABC-5' })]), defaultConfig, now);
    expect(store.sessionsForCard(jira.id)).toEqual([]);
    expect(store.sessionsForCard(other.id)).toHaveLength(1);
  });
});

describe('applyAutoLinks', () => {
  it('picks up sessions indexed before their card existed', () => {
    store.upsertSessions([s('a', { title: 'XYZ-9 review' })]);
    expect(applyAutoLinks(store, defaultConfig, now)).toBe(0);
    store.createCard({ title: 'XYZ-9', jiraKey: 'XYZ-9', now });
    expect(applyAutoLinks(store, defaultConfig, now)).toBe(1);
  });
});

describe('knownProjects', () => {
  it('adds the project of a hand-linked card from outside the configured projects', () => {
    store.createCard({ title: 'x', jiraKey: 'DEV-12', now });
    expect([...knownProjects(store, { ...defaultConfig, projects: ['ABC', 'XYZ'] })].sort()).toEqual(['ABC', 'DEV', 'XYZ']);
  });
});
