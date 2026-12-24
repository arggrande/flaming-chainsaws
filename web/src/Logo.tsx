const TONGUE = 'M18.5 19c-2.2 0-2.8-2.2-1.7-3.8.3 1 .9 1 1.1.3-.3-2.2 1.1-3.8 1.7-6.3 1.1 2.2 2.7 3.8 2.7 6.5 0 2.2-1.6 3.3-3.8 3.3z';

/** A chainsaw with its bar on fire. Drawn for this project; the saw takes the text colour, the flame its own. */
export function Logo() {
  return (
    <svg className="logo" viewBox="0 0 32 32" width="30" height="30" aria-hidden="true">
      {/* three flame tongues, behind the bar; the middle one is the tallest */}
      <g fill="#e24b4a">
        <path d={TONGUE} />
        <path d={TONGUE} transform="translate(23.5 19) scale(1.5) translate(-18.5 -19)" />
        <path d={TONGUE} transform="translate(28.5 19) scale(0.9) translate(-18.5 -19)" />
      </g>
      <path fill="#ef9f27" d="M23.8 19c-1.8 0-2.5-1.8-1.8-3.3.6-1.3 1.7-2.3 1.9-4.2 1.3 1.7 2.6 3 2.3 5-.2 1.5-1.1 2.5-2.4 2.5z" />
      {/* guide bar and chain */}
      <rect x="14" y="19" width="17" height="5" rx="2.5" fill="currentColor" opacity="0.3" />
      <rect x="14" y="19" width="17" height="5" rx="2.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="1.4 1.2" />
      {/* engine, rear handle, top handle and hand guard */}
      <path fill="currentColor" d="M6 18l2.5-3h5.5l2.5 3v7.5a1.5 1.5 0 0 1-1.5 1.5H7.5A1.5 1.5 0 0 1 6 25.5z" />
      <g fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
        <path d="M6 19.5H3.5A1.5 1.5 0 0 0 2 21v3.5A1.5 1.5 0 0 0 3.5 26H6" />
        <path d="M8.5 15c.3-3 4.2-3.5 5.5-.5" />
        <path d="M15 16l2.2-4" />
      </g>
      <circle cx="11.2" cy="21.5" r="1.8" fill="var(--surface)" />
    </svg>
  );
}
