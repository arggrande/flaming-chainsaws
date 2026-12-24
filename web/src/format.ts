const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** "5 min ago", "3 h ago", "2 d ago", then a date. */
export function ago(ms: number | null, now: number = Date.now()): string {
  if (ms === null) return '';
  const diff = Math.max(0, now - ms);
  if (diff < MINUTE) return 'just now';
  if (diff < HOUR) return `${Math.floor(diff / MINUTE)} min ago`;
  if (diff < DAY) return `${Math.floor(diff / HOUR)} h ago`;
  if (diff < 14 * DAY) return `${Math.floor(diff / DAY)} d ago`;
  return new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export const dateTime = (ms: number): string =>
  new Date(ms).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

/** The last two folders of a path, which is usually enough to recognise a repo or worktree. */
export function shortPath(path: string | null): string {
  if (!path) return '';
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts.length <= 2 ? path : `…\\${parts.slice(-2).join('\\')}`;
}

/** How heavy a card is by session count: none, 1 to 3 is low, 4 to 7 is mid, 8 or more is high. */
export const sessionLevel = (count: number): 'none' | 'low' | 'mid' | 'high' =>
  count >= 8 ? 'high' : count >= 4 ? 'mid' : count >= 1 ? 'low' : 'none';

/** The text of a card's session badge. In chainsaw mode each session is a chainsaw. */
export function sessionCountLabel(count: number, chainsawMode: boolean): string {
  const noun = chainsawMode ? 'chainsaw' : 'session';
  return `${count} ${count === 1 ? noun : `${noun}s`}`;
}

export const sessionLabel = (s: { title: string | null; firstPrompt: string | null; sessionId: string }): string =>
  s.title?.trim() || s.firstPrompt?.trim() || s.sessionId;
