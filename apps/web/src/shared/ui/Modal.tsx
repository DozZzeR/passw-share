import type { ReactNode } from 'react';
import { Button } from './Button';

export interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/** Minimal inline dialog; rendering is controlled by the parent. */
export function Modal({ title, onClose, children }: ModalProps) {
  return (
    <section role="dialog" aria-modal="true" aria-label={title} className="pws-modal">
      <header className="pws-modal__header">
        <h3>{title}</h3>
        <Button aria-label="Close" className="pws-btn--icon" onClick={onClose}>×</Button>
      </header>
      {children}
    </section>
  );
}
