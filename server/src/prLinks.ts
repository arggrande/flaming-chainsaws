import { readdir, readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { Store } from './repos.ts';

/** A pull request a session created or worked on, as Claude Code recorded it in the transcript. */
export interface PrLink {
  url: string;
  number: number;
  repository: string | null;
  /** When the session last recorded this pull request. */
  linkedAt: number | null;
}

const MARKER = Buffer.from('"type":"pr-link"');
const NEWLINE = 0x0a;

function toPrLink(line: string): PrLink | null {
  let record: Record<string, unknown>;
  try {
    record = JSON.parse(line) as Record<string, unknown>;
  } catch {
    return null;
  }
  if (record === null || typeof record !== 'object' || record.type !== 'pr-link') return null;
  const { prUrl, prNumber, prRepository, timestamp } = record;
  if (typeof prUrl !== 'string' || !Number.isInteger(prNumber)) return null;
  let url: URL;
  try {
    url = new URL(prUrl);
  } catch {
    return null;
  }
  // The address becomes a link on the board, so only a web address is accepted.
  if (url.protocol !== 'https:') return null;
  const at = typeof timestamp === 'string' ? Date.parse(timestamp) : NaN;
  return {
    url: url.href,
    number: prNumber as number,
    repository: typeof prRepository === 'string' ? prRepository : null,
    linkedAt: Number.isNaN(at) ? null : at,
  };
}

/**
 * The distinct pull requests recorded in a transcript, oldest first. A transcript repeats the same
 * record many times, so they are collapsed by address, keeping the latest time.
 */
export function parsePrLinks(transcript: Buffer): PrLink[] {
  const byUrl = new Map<string, PrLink>();
  let from = 0;
  for (;;) {
    const hit = transcript.indexOf(MARKER, from);
    if (hit === -1) break;
    const start = transcript.lastIndexOf(NEWLINE, hit) + 1;
    let end = transcript.indexOf(NEWLINE, hit);
    if (end === -1) end = transcript.length;
    from = end + 1;
    // Only a whole line that is itself a pr-link record counts, not the text quoted inside a message.
    const link = toPrLink(transcript.toString('utf8', start, end));
    if (!link) continue;
    const seen = byUrl.get(link.url);
    if (!seen) byUrl.set(link.url, link);
    else if (link.linkedAt !== null && (seen.linkedAt === null || link.linkedAt > seen.linkedAt)) seen.linkedAt = link.linkedAt;
  }
  return [...byUrl.values()];
}

/** Where the board learns which pull requests a session touched. */
export interface PrSource {
  /** The session's pull requests, or null if its transcript cannot be found. */
  read(sessionId: string): Promise<PrLink[] | null>;
}

const REINDEX_AFTER_MS = 30_000;

/** Reads pull request records straight from Claude Code's transcript files; the Agent SDK's session list does not carry them. */
export class TranscriptPrSource implements PrSource {
  private readonly projectsDir: string;
  private paths = new Map<string, string>();
  private indexedAt = 0;

  constructor(projectsDir = join(process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), '.claude'), 'projects')) {
    this.projectsDir = projectsDir;
  }

  private async indexPaths(): Promise<void> {
    const paths = new Map<string, string>();
    const projects = await readdir(this.projectsDir, { withFileTypes: true }).catch(() => []);
    for (const project of projects) {
      if (!project.isDirectory()) continue;
      const dir = join(this.projectsDir, project.name);
      for (const file of await readdir(dir).catch(() => [])) {
        if (file.endsWith('.jsonl')) paths.set(file.slice(0, -'.jsonl'.length), join(dir, file));
      }
    }
    this.paths = paths;
    this.indexedAt = Date.now();
  }

  async read(sessionId: string): Promise<PrLink[] | null> {
    if (!this.paths.has(sessionId) && Date.now() - this.indexedAt > REINDEX_AFTER_MS) await this.indexPaths();
    const path = this.paths.get(sessionId);
    if (!path) return null;
    try {
      return parsePrLinks(await readFile(path));
    } catch {
      return null;
    }
  }
}

/**
 * Reads pull requests for every session whose transcript changed since it was last read.
 * Returns how many transcripts it read.
 */
export async function scanPrLinks(
  store: Store,
  source: PrSource,
  sessions: { sessionId: string; lastModified: number }[],
): Promise<number> {
  const scanned = store.prScanState();
  let read = 0;
  for (const session of sessions) {
    if (scanned.get(session.sessionId) === session.lastModified) continue;
    const prs = await source.read(session.sessionId);
    // A missing transcript keeps what was known and is tried again on the next pass.
    if (prs === null) continue;
    store.replacePrs(session.sessionId, prs, session.lastModified);
    read++;
  }
  return read;
}
