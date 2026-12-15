import React from 'react';

/** Stroke icons shared by the web app and the popup (16px, currentColor). */
const PATHS = {
  tri: ['M8 9.5h8l-4 5Z'],
  folder: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z'],
  more: ['M5 12h.01', 'M12 12h.01', 'M19 12h.01'],
  grip: ['M9 6h.01', 'M15 6h.01', 'M9 12h.01', 'M15 12h.01', 'M9 18h.01', 'M15 18h.01'],
  pencil: ['M4 20h4L19 9l-4-4L4 16v4Z', 'M13.5 6.5l4 4'],
  plus: ['M12 5v14', 'M5 12h14'],
  up: ['M12 19V5', 'M6 11l6-6 6 6'],
  down: ['M12 5v14', 'M6 13l6 6 6-6'],
  trash: ['M4 7h16', 'M10 11v6', 'M14 11v6', 'M6 7l1 12a1 1 0 0 0 1 1h8a1 1 0 0 0 1-1l1-12', 'M9 7V4h6v3'],
  lock: ['M7 11V8a5 5 0 0 1 10 0v3', 'M5 11h14v9H5Z'],
  chevron: ['M9 6l6 6-6 6'],
  close: ['M6 6l12 12', 'M18 6L6 18'],
  download: ['M12 4v12', 'M7 11l5 5 5-5', 'M5 20h14'],
  upload: ['M12 16V4', 'M7 9l5-5 5 5', 'M5 20h14'],
  shield: ['M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6Z'],
  check: ['M5 12l5 5 9-10'],
  layers: ['M12 3l9 5-9 5-9-5Z', 'M3 13l9 5 9-5'],
  user: ['M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Z', 'M4 21a8 8 0 0 1 16 0'],
  users: ['M9 11a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7Z', 'M2.5 20a6.5 6.5 0 0 1 13 0', 'M16 4.5a3.5 3.5 0 0 1 0 6.5', 'M18 14a6.5 6.5 0 0 1 3.5 6'],
  monitor: ['M3 5h18v11H3Z', 'M8 20h8', 'M12 16v4'],
  bot: ['M5 9h14v10H5Z', 'M12 4v5', 'M9 14h.01', 'M15 14h.01'],
  list: ['M8 6h12', 'M8 12h12', 'M8 18h12', 'M4 6h.01', 'M4 12h.01', 'M4 18h.01'],
  menu: ['M4 6h16', 'M4 12h16', 'M4 18h16'],
  logout: ['M15 4h4v16h-4', 'M10 8l-4 4 4 4', 'M6 12h10'],
};

export function SharedIcon({ name, filled = false }) {
  const wide = name === 'more' || name === 'grip';
  return <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"
    fill={filled ? 'currentColor' : 'none'} stroke="currentColor" strokeWidth={wide ? 3 : 1.8}
    strokeLinecap="round" strokeLinejoin="round">
    {PATHS[name].map((d) => <path key={d} d={d} />)}
  </svg>;
}
