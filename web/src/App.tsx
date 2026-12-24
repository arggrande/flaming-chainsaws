import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { api, ApiError } from './api.ts';
import { Board } from './Board.tsx';
import { CardDialog } from './CardDialog.tsx';
import { ago, dateTime } from './format.ts';
import { Inbox } from './Inbox.tsx';
import { Logo } from './Logo.tsx';
import { CogIcon, readChainsawMode, saveChainsawMode, SettingsDialog } from './Settings.tsx';
import type { BoardView, DescribedCard, JiraState } from './types.ts';

const REFRESH_MS = 15_000;
const JIRA_KEY = /^[A-Za-z][A-Za-z0-9]+-\d+$/;

/**
 * The filter is a set of values: Jira project keys, and NO_TICKET for cards with no ticket.
 * An empty set shows every card, which is what the "All" button selects.
 */
const NO_TICKET = '(none)';
const FILTER_KEY = 'session-board.project-filter';

const matches = (value: string, project: string | null): boolean => (value === NO_TICKET ? project === null : project === value);

/** A card's Jira project, taken from its key so the page also works against a server that does not send it. */
const projectOf = (card: { jiraKey: string | null }): string | null => (card.jiraKey ? card.jiraKey.replace(/-\d+$/, '') : null);

function readFilter(): string[] {
  try {
    const stored = localStorage.getItem(FILTER_KEY);
    if (!stored) return [];
    // Before the filter took several values it was stored as one plain string.
    if (!stored.startsWith('[')) return [stored];
    const parsed: unknown = JSON.parse(stored);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === 'string') : [];
  } catch {
    return [];
  }
}

export function App() {
  const [board, setBoard] = useState<BoardView | null>(null);
  const [version, setVersion] = useState(0);
  const [offline, setOffline] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [inboxOpen, setInboxOpen] = useState(true);
  const [openCard, setOpenCard] = useState<number | null>(null);
  const [filter, setFilterState] = useState(readFilter);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [chainsawMode, setChainsawModeState] = useState(readChainsawMode);

  const setChainsawMode = (on: boolean) => {
    setChainsawModeState(on);
    saveChainsawMode(on);
  };

  const setFilter = (values: string[]) => {
    setFilterState(values);
    try {
      localStorage.setItem(FILTER_KEY, JSON.stringify(values));
    } catch {
      // The choice just won't survive a reload.
    }
  };

  const refresh = useCallback(async () => {
    try {
      setBoard(await api.board());
      setOffline(false);
    } catch {
      setOffline(true);
    }
    setVersion((v) => v + 1);
  }, []);

  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  /** Runs a change, shows any error the server gave, then reloads the board. */
  const run = useCallback(
    async (action: () => Promise<unknown>) => {
      try {
        await action();
        setMessage(null);
      } catch (e) {
        setMessage(e instanceof ApiError ? e.message : 'That did not work. Is the board server running?');
      }
      await refresh();
    },
    [refresh],
  );

  if (!board) {
    return <p className="loading">{offline ? 'Cannot reach the board server. Start it with "npm start".' : 'Loading…'}</p>;
  }

  const allCards = board.columns.flatMap((c) => c.cards);
  // A server started before this page was rebuilt does not send the project list yet.
  const projects: string[] = board.projects ?? [...new Set(allCards.map(projectOf).filter((p): p is string => p !== null))];
  const options = [
    ...projects.map((p) => ({ value: p, label: p })),
    ...(allCards.some((c) => projectOf(c) === null) ? [{ value: NO_TICKET, label: 'No ticket' }] : []),
  ];
  // Drop saved values that are no longer offered: a filter on a project that has left the board
  // would show an empty board with no button lit to explain why.
  const active = filter.filter((v) => options.some((o) => o.value === v));
  const visible = (card: { jiraKey: string | null }) => active.length === 0 || active.some((v) => matches(v, projectOf(card)));
  const shown: BoardView = active.length === 0 ? board : { ...board, columns: board.columns.map((c) => ({ ...c, cards: c.cards.filter(visible) })) };
  const toggle = (value: string) => {
    const next = active.includes(value) ? active.filter((v) => v !== value) : [...active, value];
    // Every option selected is the same as none: go back to "All".
    setFilter(next.length === options.length ? [] : next);
  };

  return (
    <div className={`app${inboxOpen ? ' with-inbox' : ''}`}>
      <header className="top">
        <h1 className="brand">
          <Logo />
          Flaming chainsaws
        </h1>
        <div className="filter" role="group" aria-label="Filter cards by project">
          <button type="button" className="button" aria-pressed={active.length === 0} onClick={() => setFilter([])}>
            All <span className="count">{allCards.length}</span>
          </button>
          {options.map((o) => (
            <button key={o.value} type="button" className="button" aria-pressed={active.includes(o.value)} title="Click to add or remove from the filter" onClick={() => toggle(o.value)}>
              {o.label} <span className="count">{allCards.filter((c) => matches(o.value, projectOf(c))).length}</span>
            </button>
          ))}
        </div>
        <span className="muted">
          {board.sessionCount} sessions · updated {ago(board.generatedAt)}
        </span>
        <Search onOpen={setOpenCard} />
        <NewCard run={run} />
        <button type="button" className="button" aria-pressed={inboxOpen} onClick={() => setInboxOpen(!inboxOpen)}>
          Inbox <span className="count">{board.inboxCount}</span>
        </button>
        <button type="button" className="button icon-button" aria-label="Settings" title="Settings" onClick={() => setSettingsOpen(true)}>
          <CogIcon />
        </button>
      </header>

      {offline && <p className="banner error">Cannot reach the board server. Showing the last data loaded.</p>}
      <JiraBanner jira={board.jira} />
      {message && (
        <p className="banner error" role="alert">
          {message}{' '}
          <button type="button" className="link-button" onClick={() => setMessage(null)}>
            Dismiss
          </button>
        </p>
      )}

      <main className="layout">
        <Board
          board={shown}
          chainsawMode={chainsawMode}
          onOpenCard={setOpenCard}
          onMoveCard={(cardId, columnId) => void run(() => api.updateCard(cardId, { columnId }))}
          onLinkSession={(sessionId, cardId) => void run(() => api.link(sessionId, cardId))}
        />
        {inboxOpen && <Inbox board={board} version={version} run={run} onOpenCard={setOpenCard} />}
      </main>

      {settingsOpen && <SettingsDialog chainsawMode={chainsawMode} onChainsawMode={setChainsawMode} onClose={() => setSettingsOpen(false)} />}
      {openCard !== null && <CardDialog key={openCard} cardId={openCard} board={board} version={version} run={run} onClose={() => setOpenCard(null)} />}
    </div>
  );
}

function JiraBanner({ jira }: { jira: JiraState }) {
  if (jira.state === 'unconfigured') {
    return (
      <p className="banner">
        Jira is not connected, so cards do not follow ticket status. Set <code>SESSION_BOARD_JIRA_EMAIL</code> and <code>SESSION_BOARD_JIRA_TOKEN</code>, then restart the server.
      </p>
    );
  }
  if (jira.state !== 'error') return null;
  const since = jira.lastOkAt === null ? 'No ticket data has been read yet.' : `Showing ticket data from ${dateTime(jira.lastOkAt)}.`;
  return (
    <p className="banner error" role="alert">
      {jira.kind === 'auth' ? 'Jira rejected the credentials. Check the email and API token.' : 'Jira could not be reached.'} {since}
    </p>
  );
}

function NewCard({ run }: { run: (action: () => Promise<unknown>) => Promise<void> }) {
  const [text, setText] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const value = text.trim();
    if (!value) return;
    void run(() => api.createCard(JIRA_KEY.test(value) ? { jiraKey: value } : { title: value })).then(() => setText(''));
  };
  return (
    <form onSubmit={submit} className="row">
      <input className="field" placeholder="New card: title or Jira key" aria-label="New card title or Jira key" value={text} onChange={(e) => setText(e.target.value)} />
      <button type="submit" className="button" disabled={!text.trim()}>
        Add
      </button>
    </form>
  );
}

function Search({ onOpen }: { onOpen: (id: number) => void }) {
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<DescribedCard[] | null>(null);

  useEffect(() => {
    if (query.trim().length < 2) {
      setResults(null);
      return;
    }
    let current = true;
    const timer = setTimeout(() => {
      api.search(query).then((r) => current && setResults(r.cards)).catch(() => undefined);
    }, 200);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [query]);

  return (
    <div className="search">
      <input type="search" className="field" placeholder="Search cards, including archived" aria-label="Search cards" value={query} onChange={(e) => setQuery(e.target.value)} />
      {results && (
        <ul className="search-results">
          {results.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                onClick={() => {
                  onOpen(c.id);
                  setQuery('');
                }}
              >
                {c.jiraKey && <span className="key">{c.jiraKey}</span>} {c.title}
                {c.hidden && <span className="muted"> · {c.hidden === 'archived' ? 'archived' : 'done'}</span>}
              </button>
            </li>
          ))}
          {results.length === 0 && <li className="empty">No cards match</li>}
        </ul>
      )}
    </div>
  );
}
