import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { Button } from './Button';

export interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
}

/**
 * Native modal `<dialog>`: drawn above the page in the top layer wherever the trigger was (a card deep
 * in a long list included) and keeps focus inside, closes on Escape (not on a backdrop click: that
 * would throw away a half-filled form) and returns focus to the opener on close.
 * Rendering is controlled by the parent.
 */
export function Modal({ title, onClose, children }: ModalProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return undefined;
    const opener = dialog.ownerDocument.activeElement as HTMLElement | null;
    if (typeof dialog.showModal === 'function' && !dialog.open) {
      try {
        dialog.showModal();
      } catch {
        dialog.setAttribute('open', '');
      }
    } else if (!dialog.open) {
      dialog.setAttribute('open', '');
    }
    return () => {
      if (typeof dialog.close === 'function' && dialog.open) dialog.close();
      opener?.focus?.({ preventScroll: true });
    };
  }, []);

  return (
    <dialog
      ref={ref}
      aria-modal="true"
      aria-label={title}
      className="pws-modal"
      // Escape: let React unmount us instead of the browser closing the element behind React's back.
      onCancel={(event) => {
        event.preventDefault();
        onCloseRef.current();
      }}
    >
      <div className="pws-modal__body">
        <header className="pws-modal__header">
          <h3>{title}</h3>
          <Button aria-label="Close" className="pws-btn--icon" onClick={onClose}>×</Button>
        </header>
        {children}
      </div>
    </dialog>
  );
}
