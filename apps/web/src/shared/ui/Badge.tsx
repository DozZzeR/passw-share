import type { ReactNode } from 'react';

export function Badge({ tone = 'neutral', children }: { tone?: 'neutral' | 'info' | 'warn'; children: ReactNode }) {
  return <span className={`pws-badge pws-badge--${tone}`}>{children}</span>;
}
