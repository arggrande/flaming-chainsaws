import { useState, type DragEvent } from 'react';
import { ago, sessionCountLabel, sessionLevel } from './format.ts';
import { PrLinks } from './Prs.tsx';
import type { BoardView, CardView, ColumnView } from './types.ts';

export const CARD_MIME = 'application/x-session-board-card';
export const SESSION_MIME = 'application/x-session-board-session';

const carries = (e: DragEvent, mime: string): boolean => e.dataTransfer.types.includes(mime);

interface BoardProps {
  board: BoardView;
  /** Count sessions as chainsaws on the cards. */
  chainsawMode: boolean;
  onOpenCard: (id: number) => void;
  onMoveCard: (cardId: number, columnId: string) => void;
  onLinkSession: (sessionId: string, cardId: number) => void;
}

export function Board({ board, chainsawMode, onOpenCard, onMoveCard, onLinkSession }: BoardProps) {
  return (
    <div className="board" style={{ gridTemplateColumns: `repeat(${board.columns.length}, minmax(190px, 1fr))` }}>
      {board.columns.map((column) => (
        <Column key={column.id} column={column} chainsawMode={chainsawMode} onOpenCard={onOpenCard} onMoveCard={onMoveCard} onLinkSession={onLinkSession} />
      ))}
    </div>
  );
}

function Column({ column, chainsawMode, onOpenCard, onMoveCard, onLinkSession }: Omit<BoardProps, 'board'> & { column: ColumnView }) {
  const [over, setOver] = useState(false);
  return (
    <section
      className={`column role-${column.role}${over ? ' drop-target' : ''}`}
      aria-label={column.name}
      onDragOver={(e) => {
        if (!carries(e, CARD_MIME)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        setOver(false);
        const id = Number(e.dataTransfer.getData(CARD_MIME));
        if (!id) return;
        e.preventDefault();
        onMoveCard(id, column.id);
      }}
    >
      <header className="column-head">
        <h2>{column.name}</h2>
        <span className="count">{column.cards.length}</span>
      </header>
      <ul className="cards">
        {column.cards.map((card) => (
          <CardTile key={card.id} card={card} chainsawMode={chainsawMode} onOpen={() => onOpenCard(card.id)} onLinkSession={onLinkSession} />
        ))}
        {column.cards.length === 0 && <li className="empty">Nothing here</li>}
      </ul>
    </section>
  );
}

function CardTile({ card, chainsawMode, onOpen, onLinkSession }: { card: CardView; chainsawMode: boolean; onOpen: () => void; onLinkSession: (sessionId: string, cardId: number) => void }) {
  const [over, setOver] = useState(false);
  const canDrag = !card.followsJira;
  return (
    <li>
      {/* The card is a plain element because browsers do not reliably drag a <button>. The title button inside it gives keyboard access. */}
      <article
        className={`card${over ? ' drop-target' : ''}${canDrag ? ' movable' : ''}`}
        draggable={canDrag}
        data-card-id={card.id}
        title={canDrag ? 'Drag to another column' : 'Follows its Jira status'}
        onClick={onOpen}
        onDragStart={(e) => {
          e.dataTransfer.setData(CARD_MIME, String(card.id));
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragOver={(e) => {
          if (!carries(e, SESSION_MIME)) return;
          e.preventDefault();
          e.stopPropagation();
          e.dataTransfer.dropEffect = 'link';
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          setOver(false);
          const sessionId = e.dataTransfer.getData(SESSION_MIME);
          if (!sessionId) return;
          e.preventDefault();
          e.stopPropagation();
          onLinkSession(sessionId, card.id);
        }}
      >
        <span className="card-top">
          {card.jiraKey ? <span className="key">{card.jiraKey}</span> : <span className="key adhoc">ad hoc</span>}
          {card.issueType && <span className="type">{card.issueType}</span>}
          {card.unmapped && (
            <span className="warn" title={`"${card.status}" has no column mapping; placed by its Jira category`}>
              unmapped status
            </span>
          )}
        </span>
        <button type="button" className="card-title" title={card.title} onClick={(e) => { e.stopPropagation(); onOpen(); }}>
          {card.title}
        </button>
        <span className="card-foot">
          <span className="card-counts">
            <span className={`sessions ${sessionLevel(card.sessionCount)}`}>
              {sessionCountLabel(card.sessionCount, chainsawMode)}
            </span>
            <PrLinks prs={card.prs} limit={3} />
          </span>
          {card.lastActivity !== null && <span className="muted">{ago(card.lastActivity)}</span>}
        </span>
      </article>
    </li>
  );
}
