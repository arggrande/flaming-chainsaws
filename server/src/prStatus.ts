import { execFile } from 'node:child_process';
import type { Store } from './repos.ts';

export type PrState = 'open' | 'draft' | 'merged' | 'closed';

export interface PrRef {
  owner: string;
  repo: string;
  number: number;
}

const NAME = /^[A-Za-z0-9_.-]+$/;

/** The repository and number in a github.com pull request address, or null for any other address. */
export function parsePrUrl(url: string): PrRef | null {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return null;
  const [owner, repo, kind, number] = parsed.pathname.split('/').filter(Boolean);
  if (!owner || !repo || kind !== 'pull' || !number || !/^\d+$/.test(number)) return null;
  if (!NAME.test(owner) || !NAME.test(repo)) return null;
  return { owner, repo, number: Number(number) };
}

/** Turns GitHub's pull request fields into one state. */
export function stateOf(pr: { state?: unknown; merged?: unknown; draft?: unknown }): PrState | null {
  if (pr.merged === true) return 'merged';
  if (pr.state === 'closed') return 'closed';
  if (pr.state === 'open') return pr.draft === true ? 'draft' : 'open';
  return null;
}

/** Thrown when status cannot be read at all, so a pass stops instead of failing once per pull request. */
export class PrStatusUnavailable extends Error {}

/** Where the board learns whether a pull request is open, merged or closed. */
export interface PrStatusSource {
  /** The state, or null if this pull request cannot be read (no access, or it is gone). */
  fetch(pr: PrRef): Promise<PrState | null>;
}

/**
 * Reads status with the GitHub CLI, so the board handles no GitHub token of its own: it sees
 * whatever the signed-in `gh` account can see.
 */
export class GhPrStatusSource implements PrStatusSource {
  fetch(pr: PrRef): Promise<PrState | null> {
    const args = ['api', `repos/${pr.owner}/${pr.repo}/pulls/${pr.number}`, '--jq', '{state: .state, merged: .merged, draft: .draft}'];
    return new Promise((resolve, reject) => {
      execFile('gh', args, { timeout: 20_000, windowsHide: true }, (error, stdout) => {
        if (error && (error as NodeJS.ErrnoException).code === 'ENOENT') {
          reject(new PrStatusUnavailable('the GitHub CLI (gh) is not installed, so pull request status is not shown'));
          return;
        }
        if (error) {
          resolve(null);
          return;
        }
        try {
          resolve(stateOf(JSON.parse(stdout) as Record<string, unknown>));
        } catch {
          resolve(null);
        }
      });
    });
  }
}

const MINUTE = 60_000;
/** How long a known state is trusted. A merged pull request never changes, so it is never read again. */
const RECHECK_AFTER_MS: Record<PrState | 'unknown', number> = {
  open: 5 * MINUTE,
  draft: 5 * MINUTE,
  closed: 60 * MINUTE,
  unknown: 60 * MINUTE,
  merged: Infinity,
};

export function isDue(row: { state: PrState | null; checkedAt: number | null }, now: number): boolean {
  if (row.checkedAt === null) return true;
  return now - row.checkedAt >= RECHECK_AFTER_MS[row.state ?? 'unknown'];
}

/**
 * Reads the status of pull requests on cards that are due a check, at most `limit` in one pass.
 * Returns how many it read.
 */
export async function refreshPrStatuses(store: Store, source: PrStatusSource, now: number, limit = 60): Promise<number> {
  const due = store
    .cardPrStatuses()
    .filter((row) => isDue(row, now))
    // Never-read first, then the longest unread.
    .sort((a, b) => (a.checkedAt ?? 0) - (b.checkedAt ?? 0))
    .slice(0, limit);

  let read = 0;
  for (const row of due) {
    const ref = parsePrUrl(row.url);
    const state = ref ? await source.fetch(ref) : null;
    // A failed read keeps the last known state and waits for the next check.
    store.setPrStatus(row.url, state ?? row.state, now);
    read++;
  }
  return read;
}
