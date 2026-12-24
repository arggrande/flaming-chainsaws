import type { BoardView, CardDetail, DescribedCard, Inbox } from './types.ts';

export class ApiError extends Error {
  readonly status: number;
  readonly cardId: number | null;
  constructor(status: number, message: string, cardId: number | null) {
    super(message);
    this.status = status;
    this.cardId = cardId;
  }
}

async function request<T>(method: string, url: string, payload?: unknown): Promise<T> {
  const response = await fetch(url, {
    method,
    ...(payload === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) }),
  });
  const data = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    throw new ApiError(response.status, typeof data.error === 'string' ? data.error : `Request failed (${response.status})`, typeof data.cardId === 'number' ? data.cardId : null);
  }
  return data as T;
}

export interface NewCard {
  title?: string;
  jiraKey?: string;
  columnId?: string;
  sessionId?: string;
}

export interface CardChange {
  title?: string;
  jiraKey?: string | null;
  columnId?: string;
  archived?: boolean;
}

export const api = {
  board: () => request<BoardView>('GET', '/api/board'),
  inbox: (q: string, limit: number) => request<Inbox>('GET', `/api/inbox?q=${encodeURIComponent(q)}&limit=${limit}`),
  hide: (sessionIds: string[]) => request<{ hidden: number }>('POST', '/api/inbox/hide', { sessionIds }),
  search: (q: string) => request<{ cards: DescribedCard[] }>('GET', `/api/search?q=${encodeURIComponent(q)}`),
  card: (id: number) => request<CardDetail>('GET', `/api/cards/${id}`),
  createCard: (card: NewCard) => request<{ card: DescribedCard }>('POST', '/api/cards', card),
  updateCard: (id: number, change: CardChange) => request<{ card: DescribedCard }>('PATCH', `/api/cards/${id}`, change),
  link: (sessionId: string, cardId: number) => request<{ ok: true }>('PUT', `/api/sessions/${encodeURIComponent(sessionId)}/link`, { cardId }),
  unlink: (sessionId: string) => request<{ ok: true }>('DELETE', `/api/sessions/${encodeURIComponent(sessionId)}/link`),
};
