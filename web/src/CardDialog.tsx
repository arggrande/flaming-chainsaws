import { useEffect, useRef, useState, type FormEvent, type MouseEvent } from 'react';
import { api } from './api.ts';
import { ago, dateTime, sessionLabel, sessionLevel } from './format.ts';
import { PrLinks } from './Prs.tsx';
import type { BoardView, CardDetail, SessionView } from './types.ts';

interface CardDialogProps {
  cardId: number;
  board: BoardView;
  version: number;
  run: (action: () => Promise<unknown>) => Promise<void>;
  onClose: () => void;
}

/** True when the pointer is on the dialog's backdrop, which reports the dialog itself as the target. */
function isOutside(e: MouseEvent<HTMLDialogElement>): boolean {
  if (e.target !== e.currentTarget) return false;
  const box = e.currentTarget.getBoundingClientRect();
  return e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom;
}

export function CardDialog({ cardId, board, version, run, onClose }: CardDialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const pressedOutside = useRef(false);
  const [detail, setDetail] = useState<CardDetail | null>(null);
  const [missing, setMissing] = useState(false);
  const [title, setTitle] = useState('');
  const [jiraKey, setJiraKey] = useState('');

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => {
    let current = true;
    api
      .card(cardId)
      .then((d) => {
        if (!current) return;
        setDetail(d);
        setTitle(d.card.title);
      })
      .catch(() => current && setMissing(true));
    return () => {
      current = false;
    };
  }, [cardId, version]);

  const card = detail?.card;
  const column = card ? board.columns.find((c) => c.id === card.columnId) : undefined;

  const saveTitle = (e: FormEvent) => {
    e.preventDefault();
    if (card && title.trim() && title.trim() !== card.title) void run(() => api.updateCard(card.id, { title: title.trim() }));
  };
  const linkJira = (e: FormEvent) => {
    e.preventDefault();
    if (card && jiraKey.trim()) void run(() => api.updateCard(card.id, { jiraKey: jiraKey.trim() })).then(() => setJiraKey(''));
  };

  return (
    <dialog
      ref={ref}
      className="card-dialog"
      onClose={onClose}
      aria-labelledby="card-dialog-title"
      // A click on the dimmed area around the card closes it. The press must start there too, so
      // selecting text and letting go outside the card does not close it.
      onMouseDown={(e) => {
        pressedOutside.current = isOutside(e);
      }}
      onClick={(e) => {
        if (pressedOutside.current && isOutside(e)) ref.current?.close();
        pressedOutside.current = false;
      }}
    >
      <button type="button" className="close" aria-label="Close" onClick={() => ref.current?.close()}>
        ×
      </button>
      {missing && <p>This card no longer exists.</p>}
      {card && (
        <>
          <div className="card-top">
            {card.jiraKey ? (
              <a className="key" href={card.jiraUrl ?? '#'} target="_blank" rel="noreferrer">
                {card.jiraKey}
              </a>
            ) : (
              <span className="key adhoc">ad hoc</span>
            )}
            {card.issueType && <span className="type">{card.issueType}</span>}
            {card.hidden === 'archived' && <span className="warn">archived</span>}
            {card.hidden === 'old-done' && <span className="warn">done, off the board</span>}
          </div>

          {card.followsJira ? (
            <h2 id="card-dialog-title">{card.title}</h2>
          ) : (
            <form onSubmit={saveTitle} className="row">
              <input id="card-dialog-title" className="field title-field" aria-label="Card title" value={title} onChange={(e) => setTitle(e.target.value)} />
              <button type="submit" className="button" disabled={!title.trim() || title.trim() === card.title}>
                Rename
              </button>
            </form>
          )}

          <dl className="facts">
            <dt>Column</dt>
            <dd>
              {card.followsJira ? (
                <>
                  {column?.name ?? card.columnId} <span className="muted">· follows Jira status “{card.status}”</span>
                </>
              ) : (
                <select className="field" aria-label="Column" value={card.columnId} onChange={(e) => void run(() => api.updateCard(card.id, { columnId: e.target.value }))}>
                  {board.columns.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              )}
            </dd>
            {card.sprint && (
              <>
                <dt>Sprint</dt>
                <dd>{card.sprint}</dd>
              </>
            )}
            {card.assignee && (
              <>
                <dt>Assignee</dt>
                <dd>{card.assignee}</dd>
              </>
            )}
            {card.jiraKey && !card.followsJira && (
              <>
                <dt>Jira</dt>
                <dd className="muted">No data for {card.jiraKey} yet. It will follow Jira once the ticket has been read.</dd>
              </>
            )}
          </dl>

          {!card.jiraKey && (
            <form onSubmit={linkJira} className="row">
              <input className="field" placeholder="Jira key, e.g. ABC-123" aria-label="Jira key" value={jiraKey} onChange={(e) => setJiraKey(e.target.value)} />
              <button type="submit" className="button" disabled={!jiraKey.trim()}>
                Link to ticket
              </button>
            </form>
          )}

          <h3>
            Sessions <span className={`sessions ${sessionLevel(detail.sessions.length)}`}>{detail.sessions.length}</span>
          </h3>
          <ul className="session-list">
            {detail.sessions.map((s) => (
              <SessionRow key={s.sessionId} session={s} run={run} />
            ))}
            {detail.sessions.length === 0 && <li className="empty">No sessions yet. Drag one here from the Inbox.</li>}
          </ul>

          <div className="row end">
            {card.jiraKey && !card.followsJira && (
              <button type="button" className="button quiet" onClick={() => void run(() => api.updateCard(card.id, { jiraKey: null }))}>
                Remove Jira key
              </button>
            )}
            <button type="button" className="button quiet" onClick={() => void run(() => api.updateCard(card.id, { archived: card.hidden !== 'archived' }))}>
              {card.hidden === 'archived' ? 'Restore card' : 'Archive card'}
            </button>
          </div>
        </>
      )}
    </dialog>
  );
}

function SessionRow({ session, run }: { session: SessionView; run: CardDialogProps['run'] }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(session.resumeCommand);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <li className="session">
      {session.openUrl ? (
        <a className="session-title" href={session.openUrl} title="Open in the Claude desktop app">
          {sessionLabel(session)}
        </a>
      ) : (
        <div className="session-title" title={sessionLabel(session)}>
          {sessionLabel(session)}
        </div>
      )}
      <div className="meta">
        <span>{session.cwd}</span>
        {session.gitBranch && session.gitBranch !== 'HEAD' && <span className="branch">{session.gitBranch}</span>}
        <span title={dateTime(session.lastModified)}>{ago(session.lastModified)}</span>
        <span>{session.linkSource === 'auto' ? 'linked automatically' : 'linked by hand'}</span>
      </div>
      <PrLinks prs={session.prs} />
      <code className="command">{session.resumeCommand}</code>
      <div className="actions">
        {session.openUrl && (
          <a className="chip" href={session.openUrl}>
            Open in Claude
          </a>
        )}
        <button type="button" className="chip" onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy resume command'}
        </button>
        <button type="button" className="chip quiet" onClick={() => void run(() => api.unlink(session.sessionId))}>
          Unlink
        </button>
      </div>
    </li>
  );
}
