import type { PrView } from './types.ts';

function PrIcon() {
  return (
    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <circle cx="4" cy="3.5" r="1.75" />
      <circle cx="4" cy="12.5" r="1.75" />
      <circle cx="12" cy="12.5" r="1.75" />
      <path d="M4 5.25v5.5M12 10.75V7a2 2 0 0 0-2-2H7.5M9.25 3.25 7.5 5l1.75 1.75" />
    </svg>
  );
}

const label = (pr: PrView): string => `Pull request ${pr.repository ?? ''}#${pr.number}${pr.state ? ` (${pr.state})` : ''}`;

/** Pull requests as small links. With `limit`, the rest are summed up as "+n". */
export function PrLinks({ prs, limit }: { prs: PrView[]; limit?: number }) {
  if (prs.length === 0) return null;
  const shown = limit === undefined ? prs : prs.slice(0, limit);
  const rest = prs.slice(shown.length);
  return (
    <span className="prs">
      {shown.map((pr) => (
        <a key={pr.url} className={`pr ${pr.state ?? 'unknown'}`} href={pr.url} target="_blank" rel="noreferrer" title={label(pr)} aria-label={label(pr)} onClick={(e) => e.stopPropagation()}>
          <PrIcon />
          {pr.number}
        </a>
      ))}
      {rest.length > 0 && (
        <span className="pr more" title={rest.map(label).join('\n')}>
          +{rest.length}
        </span>
      )}
    </span>
  );
}
