import { describe, expect, it } from 'vitest';
import { decideLink, extractKeys, type SessionMeta } from '../src/linker.ts';

const DAY = 24 * 60 * 60 * 1000;
const now = Date.UTC(2026, 11, 21);
const projects = new Set(['ABC', 'XYZ']);

const meta = (over: Partial<SessionMeta> = {}): SessionMeta => ({
  sessionId: 's1',
  title: null,
  firstPrompt: null,
  gitBranch: null,
  cwd: 'C:\\dev',
  lastModified: now - DAY,
  ...over,
});

const opts = (cardKeys: string[] = []) => ({
  cardKeys: new Set(cardKeys),
  knownProjects: projects,
  now,
  inboxWindowDays: 14,
});

describe('extractKeys', () => {
  it('finds a key in the branch', () => {
    expect(extractKeys(meta({ gitBranch: 'feature/ABC-101-fix' }), projects)).toEqual(['ABC-101']);
  });

  it('finds a lower-case key in a worktree folder name', () => {
    const cwd = 'C:\\dev\\repos\\app\\.claude\\worktrees\\abc-102-review-0a1b2c';
    expect(extractKeys(meta({ cwd }), projects)).toEqual(['ABC-102']);
  });

  it('finds keys in the title and first prompt, without duplicates', () => {
    const m = meta({ title: 'XYZ-104 audit', firstPrompt: 'look at xyz-104 and ABC-103 please' });
    expect(extractKeys(m, projects)).toEqual(['XYZ-104', 'ABC-103']);
  });

  it('ignores look-alikes from unknown projects', () => {
    const m = meta({ firstPrompt: 'convert to UTF-8, check CVE-2024 and sha-256, on node-24' });
    expect(extractKeys(m, projects)).toEqual([]);
  });

  it('does not match a key embedded in a longer word', () => {
    expect(extractKeys(meta({ firstPrompt: 'the XABC-12 thing and ABC-12abc' }), projects)).toEqual([]);
  });
});

describe('decideLink', () => {
  it('auto-links when exactly one key is found and its card exists', () => {
    expect(decideLink(meta({ gitBranch: 'ABC-101' }), opts(['ABC-101']))).toEqual({ kind: 'auto', key: 'ABC-101' });
  });

  it('auto-links an old session too', () => {
    const m = meta({ gitBranch: 'ABC-101', lastModified: now - 90 * DAY });
    expect(decideLink(m, opts(['ABC-101']))).toEqual({ kind: 'auto', key: 'ABC-101' });
  });

  it('sends a session with several keys to the inbox with suggestions', () => {
    const m = meta({ firstPrompt: 'compare ABC-1 with ABC-2' });
    expect(decideLink(m, opts(['ABC-1', 'ABC-2']))).toEqual({ kind: 'inbox', suggestions: ['ABC-1', 'ABC-2'] });
  });

  it('sends a session whose key has no card to the inbox, suggesting the key', () => {
    expect(decideLink(meta({ gitBranch: 'ABC-9' }), opts([]))).toEqual({ kind: 'inbox', suggestions: ['ABC-9'] });
  });

  it('sends a session with no key to the inbox with no suggestions', () => {
    expect(decideLink(meta(), opts(['ABC-1']))).toEqual({ kind: 'inbox', suggestions: [] });
  });

  it('ignores an unlinked session older than the inbox window', () => {
    expect(decideLink(meta({ lastModified: now - 15 * DAY }), opts())).toEqual({ kind: 'ignore' });
  });

  it('keeps an existing manual link whatever the keys say', () => {
    const m = meta({ gitBranch: 'ABC-101' });
    expect(decideLink(m, { ...opts(['ABC-101']), existingLink: 'manual' })).toEqual({ kind: 'keep' });
  });

  it('keeps an existing auto link', () => {
    const m = meta({ gitBranch: 'ABC-101' });
    expect(decideLink(m, { ...opts(['ABC-101']), existingLink: 'auto' })).toEqual({ kind: 'keep' });
  });
});
