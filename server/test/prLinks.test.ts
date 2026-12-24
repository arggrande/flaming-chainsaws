import { beforeEach, describe, expect, it } from 'vitest';
import { buildBoard, cardSessions } from '../src/board.ts';
import { defaultConfig } from '../src/config.ts';
import { openDb } from '../src/db.ts';
import { parsePrLinks, scanPrLinks, type PrLink, type PrSource } from '../src/prLinks.ts';
import { Store, type SessionInput } from '../src/repos.ts';

const now = Date.UTC(2026, 11, 24);
const URL_1 = 'https://github.com/example/widgets/pull/1';
const URL_2 = 'https://github.com/example/widgets/pull/2';

const record = (over: Record<string, unknown> = {}): string =>
  JSON.stringify({
    type: 'pr-link',
    sessionId: 's1',
    prNumber: 1,
    prUrl: URL_1,
    prRepository: 'example/widgets',
    timestamp: '2026-12-10T02:29:29.000Z',
    ...over,
  });
const transcript = (...lines: string[]): Buffer => Buffer.from(lines.join('\n') + '\n');

describe('parsePrLinks', () => {
  it('reads a record', () => {
    expect(parsePrLinks(transcript('{"type":"user"}', record()))).toEqual([
      { url: URL_1, number: 1, repository: 'example/widgets', linkedAt: Date.UTC(2026, 11, 10, 2, 29, 29) },
    ]);
  });

  it('collapses repeats of one pull request and keeps the latest time', () => {
    const prs = parsePrLinks(transcript(record(), record({ timestamp: '2026-12-10T03:00:00.000Z' }), record()));
    expect(prs).toHaveLength(1);
    expect(prs[0]!.linkedAt).toBe(Date.UTC(2026, 11, 10, 3));
  });

  it('keeps distinct pull requests in the order first seen', () => {
    const prs = parsePrLinks(transcript(record(), record({ prNumber: 2, prUrl: URL_2 })));
    expect(prs.map((p) => p.number)).toEqual([1, 2]);
  });

  it('ignores a record quoted inside another message', () => {
    const quoted = JSON.stringify({ type: 'user', message: { content: record() } });
    const raw = JSON.stringify({ type: 'user', content: 'x' }).replace('"x"', '{"type":"pr-link"}');
    expect(parsePrLinks(transcript(quoted, raw))).toEqual([]);
  });

  it('ignores records with a missing number, a bad address or one that is not https', () => {
    const lines = [
      record({ prNumber: undefined }),
      record({ prNumber: '1' }),
      record({ prUrl: 'not a url' }),
      record({ prUrl: 'javascript:alert(1)' }),
      record({ prUrl: 'http://github.com/example/widgets/pull/1' }),
      '{"type":"pr-link", broken',
    ];
    expect(parsePrLinks(transcript(...lines))).toEqual([]);
  });

  it('reads a last line with no newline and tolerates a missing repository and time', () => {
    const prs = parsePrLinks(Buffer.from(record({ prRepository: undefined, timestamp: undefined })));
    expect(prs).toEqual([{ url: URL_1, number: 1, repository: null, linkedAt: null }]);
  });
});

const pr = (number: number, linkedAt = now): PrLink => ({
  url: `https://github.com/example/widgets/pull/${number}`,
  number,
  repository: 'example/widgets',
  linkedAt,
});
const session = (id: string, lastModified = now): SessionInput => ({
  sessionId: id,
  title: null,
  firstPrompt: null,
  gitBranch: null,
  cwd: 'C:\\dev',
  lastModified,
  createdAt: now,
});

class FakeSource implements PrSource {
  reads: string[] = [];
  private readonly data: Record<string, PrLink[] | null>;
  constructor(data: Record<string, PrLink[] | null>) {
    this.data = data;
  }
  async read(sessionId: string): Promise<PrLink[] | null> {
    this.reads.push(sessionId);
    return this.data[sessionId] ?? null;
  }
}

let store: Store;
beforeEach(() => {
  store = new Store(openDb(':memory:'));
});

describe('scanPrLinks', () => {
  it('stores pull requests and reads a transcript again only when it changes', async () => {
    const source = new FakeSource({ a: [pr(1)], b: [] });
    expect(await scanPrLinks(store, source, [session('a'), session('b')])).toBe(2);
    expect(store.prsBySession().get('a')).toEqual([pr(1)]);
    expect(store.prsBySession().has('b')).toBe(false);

    expect(await scanPrLinks(store, source, [session('a'), session('b')])).toBe(0);
    expect(source.reads).toEqual(['a', 'b']);

    expect(await scanPrLinks(store, source, [session('a', now + 1), session('b')])).toBe(1);
    expect(source.reads).toEqual(['a', 'b', 'a']);
  });

  it('replaces what a session had', async () => {
    await scanPrLinks(store, new FakeSource({ a: [pr(1), pr(2)] }), [session('a')]);
    await scanPrLinks(store, new FakeSource({ a: [pr(2)] }), [session('a', now + 1)]);
    expect(store.prsBySession().get('a')).toEqual([pr(2)]);
  });

  it('keeps what was known when a transcript cannot be found, and tries again', async () => {
    await scanPrLinks(store, new FakeSource({ a: [pr(1)] }), [session('a')]);
    const missing = new FakeSource({ a: null });
    expect(await scanPrLinks(store, missing, [session('a', now + 1)])).toBe(0);
    expect(store.prsBySession().get('a')).toEqual([pr(1)]);
    await scanPrLinks(store, missing, [session('a', now + 1)]);
    expect(missing.reads).toEqual(['a', 'a']);
  });
});

describe('pull requests on the board', () => {
  it('lists each session’s own and the distinct set on the card', async () => {
    store.upsertSessions([session('a'), session('b'), session('c')]);
    const card = store.createCard({ title: 'Widgets', manualColumnId: 'todo', now });
    store.setLink('a', card.id, 'manual');
    store.setLink('b', card.id, 'manual');
    await scanPrLinks(store, new FakeSource({ a: [pr(1, now - 2000)], b: [pr(1, now - 1000), pr(2, now)], c: [pr(3)] }), [
      session('a'),
      session('b'),
      session('c'),
    ]);

    const view = (n: number) => ({ url: pr(n).url, number: n, repository: 'example/widgets', state: null });
    const board = buildBoard(store, defaultConfig, now, { state: 'unconfigured' });
    const tile = board.columns.flatMap((c) => c.cards).find((c) => c.id === card.id)!;
    expect(tile.prs).toEqual([view(1), view(2)]);

    const sessions = cardSessions(store, card.id);
    expect(Object.fromEntries(sessions.map((s) => [s.sessionId, s.prs]))).toEqual({ a: [view(1)], b: [view(1), view(2)] });
  });

  it('gives a card with none an empty list', () => {
    const card = store.createCard({ title: 'Empty', manualColumnId: 'todo', now });
    const board = buildBoard(store, defaultConfig, now, { state: 'unconfigured' });
    expect(board.columns.flatMap((c) => c.cards).find((c) => c.id === card.id)!.prs).toEqual([]);
  });
});
