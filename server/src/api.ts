import Fastify, { type FastifyInstance } from 'fastify';
import { buildBoard, buildInbox, cardSessions, describeCard } from './board.ts';
import type { BoardConfig } from './config.ts';
import { applyAutoLinks } from './indexer.ts';
import type { JiraState } from './jiraSync.ts';
import type { CardPatch, Store } from './repos.ts';

export interface ApiDeps {
  store: Store;
  cfg: BoardConfig;
  now: () => number;
  jiraState: () => JiraState;
  /** Fetches these Jira keys soon. Called after a card is linked to a ticket by hand. */
  refreshIssues?: (keys: string[]) => void;
}

const JIRA_KEY = /^[A-Za-z][A-Za-z0-9]+-\d+$/;
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]']);

class HttpError extends Error {
  readonly statusCode: number;
  readonly extra: Record<string, unknown>;
  constructor(statusCode: number, message: string, extra: Record<string, unknown> = {}) {
    super(message);
    this.statusCode = statusCode;
    this.extra = extra;
  }
}

const hostName = (value: string): string => {
  try {
    return new URL(value.includes('://') ? value : `http://${value}`).hostname;
  } catch {
    return '';
  }
};

export function buildApp(deps: ApiDeps): FastifyInstance {
  const { store, cfg } = deps;
  const app = Fastify({ logger: false });

  // The board is for this machine only. Refuse anything addressed to another host name
  // (DNS rebinding) and any request a page on another site made (cross-site writes).
  app.addHook('onRequest', async (request) => {
    if (!LOCAL_HOSTS.has(hostName(request.headers.host ?? ''))) throw new HttpError(403, 'This board only answers on localhost');
    const origin = request.headers.origin;
    if (origin !== undefined && !LOCAL_HOSTS.has(hostName(origin))) throw new HttpError(403, 'Cross-site requests are refused');
  });

  app.setErrorHandler((error: Error & { statusCode?: number; extra?: Record<string, unknown> }, _request, reply) => {
    const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
    reply.code(status).send({ error: status === 500 ? 'Internal error' : error.message, ...(error.extra ?? {}) });
  });

  const cardOr404 = (idText: string) => {
    const card = /^\d+$/.test(idText) ? store.getCard(Number(idText)) : null;
    if (!card) throw new HttpError(404, 'No such card');
    return card;
  };
  const sessionOr404 = (id: string) => {
    const session = store.getSession(id);
    if (!session) throw new HttpError(404, 'No such session');
    return session;
  };
  const body = (value: unknown): Record<string, unknown> => {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new HttpError(400, 'Expected a JSON object');
    return value as Record<string, unknown>;
  };
  const columnOr400 = (id: unknown): string => {
    if (typeof id !== 'string' || !cfg.columns.some((c) => c.id === id)) throw new HttpError(400, `Unknown column "${String(id)}"`);
    return id;
  };
  const keyOr400 = (key: unknown): string => {
    if (typeof key !== 'string' || !JIRA_KEY.test(key.trim())) throw new HttpError(400, 'jiraKey must look like ABC-123');
    return key.trim().toUpperCase();
  };
  const assertKeyFree = (key: string, exceptCardId?: number) => {
    const existing = store.getCardByKey(key);
    if (existing && existing.id !== exceptCardId) throw new HttpError(409, `${key} already has a card`, { cardId: existing.id });
  };

  app.get('/api/board', async () => buildBoard(store, cfg, deps.now(), deps.jiraState()));

  app.get<{ Querystring: { q?: string; limit?: string } }>('/api/inbox', async (request) => {
    const limit = Math.min(Math.max(Number(request.query.limit) || 50, 1), 500);
    return buildInbox(store, cfg, deps.now(), { query: request.query.q, limit });
  });

  app.post('/api/inbox/hide', async (request) => {
    const ids = body(request.body).sessionIds;
    if (!Array.isArray(ids) || !ids.every((i) => typeof i === 'string')) throw new HttpError(400, 'sessionIds must be a list of strings');
    for (const id of ids) store.setInboxHidden(id, true);
    return { hidden: ids.length };
  });

  app.get<{ Querystring: { q?: string } }>('/api/search', async (request) => {
    const q = request.query.q?.trim() ?? '';
    if (q.length < 2) return { cards: [] };
    return { cards: store.searchCards(q).map((c) => describeCard(store, cfg, c, deps.now())) };
  });

  app.get<{ Params: { id: string } }>('/api/cards/:id', async (request) => {
    const card = cardOr404(request.params.id);
    return { card: describeCard(store, cfg, card, deps.now()), sessions: cardSessions(store, card.id) };
  });

  app.post('/api/cards', async (request, reply) => {
    const input = body(request.body);
    const jiraKey = input.jiraKey === undefined || input.jiraKey === null || input.jiraKey === '' ? null : keyOr400(input.jiraKey);
    const title = typeof input.title === 'string' && input.title.trim() !== '' ? input.title.trim() : jiraKey;
    if (!title) throw new HttpError(400, 'A card needs a title or a jiraKey');
    if (jiraKey) assertKeyFree(jiraKey);
    const manualColumnId = input.columnId === undefined ? null : columnOr400(input.columnId);
    const sessionId = input.sessionId === undefined ? null : sessionOr404(String(input.sessionId)).sessionId;

    const now = deps.now();
    const card = store.createCard({ title, jiraKey, manualColumnId, now });
    if (sessionId) store.setLink(sessionId, card.id, 'manual');
    if (jiraKey) {
      applyAutoLinks(store, cfg, now);
      deps.refreshIssues?.([jiraKey]);
    }
    reply.code(201);
    return { card: describeCard(store, cfg, card, now) };
  });

  app.patch<{ Params: { id: string } }>('/api/cards/:id', async (request) => {
    const card = cardOr404(request.params.id);
    const input = body(request.body);
    const now = deps.now();
    const patch: CardPatch = {};
    let newKey: string | null = null;

    if (input.title !== undefined) {
      if (typeof input.title !== 'string' || input.title.trim() === '') throw new HttpError(400, 'title must be a non-empty string');
      patch.title = input.title.trim();
    }
    if (input.jiraKey !== undefined) {
      if (input.jiraKey === null || input.jiraKey === '') {
        patch.jiraKey = null;
      } else {
        newKey = keyOr400(input.jiraKey);
        assertKeyFree(newKey, card.id);
        patch.jiraKey = newKey;
      }
    }
    if (input.columnId !== undefined) {
      const columnId = columnOr400(input.columnId);
      if (describeCard(store, cfg, card, now).followsJira) throw new HttpError(409, 'This card follows its Jira status. Change the status in Jira.');
      if (columnId !== card.manualColumnId) patch.columnChangedAt = now;
      patch.manualColumnId = columnId;
    }
    if (input.sortOrder !== undefined) {
      if (typeof input.sortOrder !== 'number' || !Number.isFinite(input.sortOrder)) throw new HttpError(400, 'sortOrder must be a number');
      patch.sortOrder = input.sortOrder;
    }
    if (input.archived !== undefined) {
      if (typeof input.archived !== 'boolean') throw new HttpError(400, 'archived must be true or false');
      patch.archivedAt = input.archived ? now : null;
    }

    store.updateCard(card.id, patch);
    if (newKey) {
      applyAutoLinks(store, cfg, now);
      deps.refreshIssues?.([newKey]);
    }
    return { card: describeCard(store, cfg, store.getCard(card.id)!, now) };
  });

  app.put<{ Params: { id: string } }>('/api/sessions/:id/link', async (request) => {
    const session = sessionOr404(request.params.id);
    const card = cardOr404(String(body(request.body).cardId));
    store.setLink(session.sessionId, card.id, 'manual');
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/sessions/:id/link', async (request) => {
    store.removeLink(sessionOr404(request.params.id).sessionId);
    return { ok: true };
  });

  return app;
}
