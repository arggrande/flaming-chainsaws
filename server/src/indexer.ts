import type { BoardConfig } from './config.ts';
import { decideLink, projectOfKey } from './linker.ts';
import type { Store } from './repos.ts';
import type { SessionSource } from './sessionSource.ts';

/** Project prefixes treated as Jira keys: the configured projects plus the project of every linked card. */
export function knownProjects(store: Store, cfg: BoardConfig): Set<string> {
  const projects = new Set(cfg.projects);
  for (const card of store.listCards()) {
    if (card.jiraKey) projects.add(projectOfKey(card.jiraKey));
  }
  return projects;
}

/** Links every unlinked session that names exactly one Jira key with a card. Returns how many it linked. */
export function applyAutoLinks(store: Store, cfg: BoardConfig, now: number): number {
  const cards = store.listCards().filter((c) => c.jiraKey !== null);
  const cardIdByKey = new Map(cards.map((c) => [c.jiraKey!, c.id]));
  const cardKeys = new Set(cardIdByKey.keys());
  const projects = knownProjects(store, cfg);
  const links = store.linkSources();

  let linked = 0;
  for (const session of store.allSessions()) {
    const decision = decideLink(session, {
      cardKeys,
      knownProjects: projects,
      existingLink: links.get(session.sessionId) ?? null,
      now,
      inboxWindowDays: cfg.inboxWindowDays,
    });
    if (decision.kind !== 'auto') continue;
    store.setLink(session.sessionId, cardIdByKey.get(decision.key)!, 'auto');
    linked++;
  }
  return linked;
}

/** One indexing pass: refresh the session list from the source, then auto-link. */
export async function runIndex(
  store: Store,
  source: SessionSource,
  cfg: BoardConfig,
  now: number,
): Promise<{ sessions: number; autoLinked: number }> {
  const sessions = await source.list();
  store.upsertSessions(sessions);
  return { sessions: sessions.length, autoLinked: applyAutoLinks(store, cfg, now) };
}
