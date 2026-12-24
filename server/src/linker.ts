export interface SessionMeta {
  sessionId: string;
  title: string | null;
  firstPrompt: string | null;
  gitBranch: string | null;
  cwd: string | null;
  /** Milliseconds since epoch. */
  lastModified: number;
}

export type LinkSource = 'auto' | 'manual';

export type LinkDecision =
  | { kind: 'keep' }
  | { kind: 'auto'; key: string }
  | { kind: 'inbox'; suggestions: string[] }
  | { kind: 'ignore' };

export interface LinkOptions {
  /** Jira keys that already have a card. */
  cardKeys: ReadonlySet<string>;
  /** Project prefixes that count as Jira keys. Anything else (UTF-8, CVE-2024) is ignored. */
  knownProjects: ReadonlySet<string>;
  existingLink?: LinkSource | null;
  now: number;
  inboxWindowDays: number;
}

const KEY = /(?<![A-Za-z0-9])([A-Za-z][A-Za-z0-9]+)-(\d+)(?![A-Za-z0-9])/g;

/** Distinct Jira keys found in the session's branch, title, first prompt and folder, in that order. */
export function extractKeys(meta: SessionMeta, knownProjects: ReadonlySet<string>): string[] {
  const keys: string[] = [];
  for (const text of [meta.gitBranch, meta.title, meta.firstPrompt, meta.cwd]) {
    if (!text) continue;
    for (const m of text.matchAll(KEY)) {
      const project = m[1]!.toUpperCase();
      if (!knownProjects.has(project)) continue;
      const key = `${project}-${Number(m[2])}`;
      if (!keys.includes(key)) keys.push(key);
    }
  }
  return keys;
}

/**
 * Decides what to do with a session. An existing link is never changed. A session
 * with exactly one key whose card exists is linked automatically, whatever its age.
 * Anything else goes to the Inbox if it is recent, and is otherwise ignored.
 */
export function decideLink(meta: SessionMeta, opts: LinkOptions): LinkDecision {
  if (opts.existingLink) return { kind: 'keep' };

  const keys = extractKeys(meta, opts.knownProjects);
  if (keys.length === 1 && opts.cardKeys.has(keys[0]!)) return { kind: 'auto', key: keys[0]! };

  const windowMs = opts.inboxWindowDays * 24 * 60 * 60 * 1000;
  if (opts.now - meta.lastModified > windowMs) return { kind: 'ignore' };
  return { kind: 'inbox', suggestions: keys };
}

export const projectOfKey = (key: string): string => key.slice(0, key.lastIndexOf('-')).toUpperCase();
