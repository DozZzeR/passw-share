/** Inline, decorative icons: always aria-hidden, the owning control carries the accessible name. */
export function EyeIcon({ crossed = false }: { crossed?: boolean }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
      <circle cx="12" cy="12" r="3" />
      {crossed ? <path d="M4 4l16 16" /> : null}
    </svg>
  );
}

function StrokeIcon({ paths }: { paths: readonly string[] }) {
  return (
    <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true" focusable="false"
      fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
      {paths.map((d) => <path key={d} d={d} />)}
    </svg>
  );
}

/** Arrow up and right: goes to an external page. */
export function GoIcon() {
  return <StrokeIcon paths={['M7 17L17 7', 'M8 7h9v9']} />;
}

/** Circled "i": shows details. */
export function InfoIcon() {
  return <StrokeIcon paths={['M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z', 'M12 11v6', 'M12 7.5v.5']} />;
}

export function PencilIcon() {
  return <StrokeIcon paths={['M4 20h4L19 9l-4-4L4 16v4Z', 'M13.5 6.5l4 4']} />;
}

export function CopyIcon() {
  return <StrokeIcon paths={['M9 9h10v11H9z', 'M5 15V4h10']} />;
}
