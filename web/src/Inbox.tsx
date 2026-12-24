import { useEffect, useState } from 'react';
import { api } from './api.ts';
import { SESSION_MIME } from './Board.tsx';
import { ago, sessionLabel, shortPath } from './format.ts';
import type { BoardView, Inbox as InboxData, InboxItem } from './types.ts';

interface InboxProps {
  board: BoardView;
  /** Changes whenever the board data may have changed, so the tray refetches. */
  version: number;
  run: (action: () => Promise<unknown>) => Promise<void>;
  onOpenCard: (id: number) => void;
}

const PAGE = 50;

export function Inbox({ board, version, run, onOpenCard }: InboxProps) {
  const [query, setQuery] = useState('');
  const [limit, setLimit] = useState(PAGE);
  const [data, setData] = useState<InboxData | null>(null);

  useEffect(() => {
    let current = true;
    const timer = setTimeout(() => {
      api.inbox(query, limit).then((d) => current && setData(d)).catch(() => undefined);
    }, 150);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query, limit, version]);

  const cards = board.columns.flatMap((c) => c.cards);

  return (
    <aside className="inbox" aria-label="Inbox">
      <header className="inbox-head">
        <h2>Inbox</h2>
        <span className="count">{data?.total ?? board.inboxCount}</span>
      </header>
      <p className="hint">Recent sessions with no card. Drag one onto a card, or use the buttons.</p>
      <input
        type="search"
        className="field"
        placeholder="Filter sessions"
        aria-label="Filter sessions"
        value={query}
        onChange={(e) => {
          setQuery(e.target.value);
          setLimit(PAGE);
        }}
      />
      {data && data.items.length > 0 && (
        <button
          type="button"
          className="link-button"
          onClick={() => {
            if (window.confirm(`Hide these ${data.items.length} sessions from the Inbox? They stay on disk and can still be linked later.`)) {
              void run(() => api.hide(data.items.map((i) => i.sessionId)));
            }
          }}
        >
          Hide the {data.items.length} listed
        </button>
      )}
      <ul className="inbox-list">
        {data?.items.map((item) => (
          <InboxRow key={item.sessionId} item={item} cards={cards} run={run} onOpenCard={onOpenCard} />
        ))}
        {data && data.items.length === 0 && <li className="empty">No unlinked sessions</li>}
      </ul>
      {data && data.total > data.items.length && (
        <button type="button" className="link-button" onClick={() => setLimit(limit + PAGE)}>
          Show more ({data.total - data.items.length} left)
        </button>
      )}
    </aside>
  );
}

function InboxRow({ item, cards, run, onOpenCard }: { item: InboxItem; cards: BoardView['columns'][number]['cards']; run: InboxProps['run']; onOpenCard: (id: number) => void }) {
  const label = sessionLabel(item);
  return (
    <li
      className="inbox-item"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData(SESSION_MIME, item.sessionId);
        e.dataTransfer.effectAllowed = 'link';
      }}
    >
      <div className="inbox-title" title={label}>
        {label}
      </div>
      <div className="meta">
        <span title={item.cwd ?? ''}>{shortPath(item.cwd)}</span>
        {item.gitBranch && item.gitBranch !== 'HEAD' && <span className="branch">{item.gitBranch}</span>}
        <span>{ago(item.lastModified)}</span>
      </div>
      <div className="actions">
        {item.suggestions.map((s) =>
          s.cardId !== null ? (
            <button key={s.key} type="button" className="chip" onClick={() => void run(() => api.link(item.sessionId, s.cardId!))}>
              Link to {s.key}
            </button>
          ) : (
            <button key={s.key} type="button" className="chip" onClick={() => void run(() => api.createCard({ jiraKey: s.key, sessionId: item.sessionId }))}>
              New card for {s.key}
            </button>
          ),
        )}
        <select
          className="chip"
          aria-label={`Link "${label}" to a card`}
          value=""
          onChange={(e) => {
            const id = Number(e.target.value);
            if (id) void run(() => api.link(item.sessionId, id));
          }}
        >
          <option value="">Link to…</option>
          {cards.map((c) => (
            <option key={c.id} value={c.id}>
              {c.jiraKey ? `${c.jiraKey} · ` : ''}
              {c.title.slice(0, 60)}
            </option>
          ))}
        </select>
        <button
          type="button"
          className="chip"
          onClick={() =>
            void run(async () => {
              const created = await api.createCard({ title: label.slice(0, 120), sessionId: item.sessionId });
              onOpenCard(created.card.id);
            })
          }
        >
          New card
        </button>
        {item.openUrl && (
          <a className="chip" href={item.openUrl} draggable={false} title="Open in the Claude desktop app">
            Open
          </a>
        )}
        <button type="button" className="chip quiet" onClick={() => void run(() => api.hide([item.sessionId]))}>
          Hide
        </button>
      </div>
    </li>
  );
}
