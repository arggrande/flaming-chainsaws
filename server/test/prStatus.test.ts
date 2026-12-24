import { beforeEach, describe, expect, it } from 'vitest';
import { buildBoard, cardSessions } from '../src/board.ts';
import { defaultConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { isDue, parsePrUrl, refreshPrStatuses, stateOf, type PrRef, type PrState, type PrStatusSource } from '../src/prStatus.ts';
import { Store } from '../src/repos.ts';

const now = Date.UTC(2026, 11, 24);
const MINUTE = 60_000;
const url = (n: number): string => `https://github.com/example/widgets/pull/${n}`;

describe('parsePrUrl', () => {
  it('reads owner, repository and number', () => {
    expect(parsePrUrl(url(12))).toEqual({ owner: 'example', repo: 'widgets', number: 12 });
    expect(parsePrUrl(`${url(12)}/files`)).toEqual({ owner: 'example', repo: 'widgets', number: 12 });
  });

  it('rejects anything that is not a github.com pull request', () => {
    for (const bad of [
      'not a url',
      'http://github.com/example/widgets/pull/1',
      'https://example.com/example/widgets/pull/1',
      'https://github.com/example/widgets/issues/1',
      'https://github.com/example/widgets/pull/abc',
      'https://github.com/example/pull/1',
      'https://github.com/exa$mple/widgets/pull/1',
    ]) {
      expect(parsePrUrl(bad), bad).toBeNull();
    }
  });
});

describe('stateOf', () => {
  it('maps GitHub fields to one state', () => {
    expect(stateOf({ state: 'open', merged: false, draft: false })).toBe('open');
    expect(stateOf({ state: 'open', merged: false, draft: true })).toBe('draft');
    expect(stateOf({ state: 'closed', merged: true, draft: false })).toBe('merged');
    expect(stateOf({ state: 'closed', merged: false, draft: false })).toBe('closed');
    expect(stateOf({ message: 'Not Found' } as never)).toBeNull();
  });
});

describe('isDue', () => {
  it('reads a never-read pull request at once and a merged one never again', () => {
    expect(isDue({ state: null, checkedAt: null }, now)).toBe(true);
    expect(isDue({ state: 'merged', checkedAt: 0 }, now)).toBe(false);
  });

  it('rechecks open and draft after 5 minutes, closed and failed after an hour', () => {
    const at = (ms: number) => now - ms;
    expect(isDue({ state: 'open', checkedAt: at(4 * MINUTE) }, now)).toBe(false);
    expect(isDue({ state: 'open', checkedAt: at(5 * MINUTE) }, now)).toBe(true);
    expect(isDue({ state: 'draft', checkedAt: at(5 * MINUTE) }, now)).toBe(true);
    expect(isDue({ state: 'closed', checkedAt: at(59 * MINUTE) }, now)).toBe(false);
    expect(isDue({ state: 'closed', checkedAt: at(60 * MINUTE) }, now)).toBe(true);
    expect(isDue({ state: null, checkedAt: at(59 * MINUTE) }, now)).toBe(false);
    expect(isDue({ state: null, checkedAt: at(60 * MINUTE) }, now)).toBe(true);
  });
});

class FakeStatus implements PrStatusSource {
  fetched: number[] = [];
  private readonly states: Record<number, PrState | null>;
  constructor(states: Record<number, PrState | null>) {
    this.states = states;
  }
  async fetch(pr: PrRef): Promise<PrState | null> {
    this.fetched.push(pr.number);
    return this.states[pr.number] ?? null;
  }
}

let store: Store;
let cardId: number;
beforeEach(() => {
  store = new Store(openDb(':memory:'));
  const session = { title: null, firstPrompt: null, gitBranch: null, cwd: 'C:\\dev', lastModified: now, createdAt: now };
  store.upsertSessions([{ sessionId: 'a', ...session }, { sessionId: 'loose', ...session }]);
  cardId = store.createCard({ title: 'Widgets', manualColumnId: 'todo', now }).id;
  store.setLink('a', cardId, 'manual');
  const pr = (n: number) => ({ url: url(n), number: n, repository: 'example/widgets', linkedAt: now + n });
  store.replacePrs('a', [pr(1), pr(2), pr(3)], now);
  store.replacePrs('loose', [pr(9)], now);
});

describe('refreshPrStatuses', () => {
  it('reads only pull requests on cards and shows the state on the card and its sessions', async () => {
    const source = new FakeStatus({ 1: 'open', 2: 'merged', 3: null });
    expect(await refreshPrStatuses(store, source, now)).toBe(3);
    expect(source.fetched.sort()).toEqual([1, 2, 3]);

    const board = buildBoard(store, defaultConfig, now, { state: 'unconfigured' });
    const tile = board.columns.flatMap((c) => c.cards).find((c) => c.id === cardId)!;
    expect(tile.prs.map((p) => p.state)).toEqual(['open', 'merged', null]);
    expect(cardSessions(store, cardId)[0]!.prs.map((p) => p.state)).toEqual(['open', 'merged', null]);
  });

  it('reads again only what is due', async () => {
    await refreshPrStatuses(store, new FakeStatus({ 1: 'open', 2: 'merged', 3: 'closed' }), now);
    const later = new FakeStatus({ 1: 'merged' });
    expect(await refreshPrStatuses(store, later, now + 5 * MINUTE)).toBe(1);
    expect(later.fetched).toEqual([1]);
    expect(store.prStates().get(url(1))).toBe('merged');
  });

  it('keeps the last known state when a read fails', async () => {
    await refreshPrStatuses(store, new FakeStatus({ 1: 'open', 2: 'merged', 3: 'closed' }), now);
    await refreshPrStatuses(store, new FakeStatus({}), now + 5 * MINUTE);
    expect(store.prStates().get(url(1))).toBe('open');
  });

  it('reads at most the limit in one pass, never-read first', async () => {
    const source = new FakeStatus({ 1: 'open', 2: 'open', 3: 'open' });
    expect(await refreshPrStatuses(store, source, now, 2)).toBe(2);
    expect(await refreshPrStatuses(store, source, now, 2)).toBe(1);
    expect(source.fetched.sort()).toEqual([1, 2, 3]);
  });
});
