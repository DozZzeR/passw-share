import { useEffect, useId, useState } from 'react';
import type { InputHTMLAttributes } from 'react';

type PasswordInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'value'> & { value: string };

/**
 * Password input with a show/hide toggle rendered in its own grid column (never on top of the text).
 * The input keeps padding at its trailing edge for icons other password managers inject.
 * Meant to be used inside an implicit `<label className="pws-field">`: the toggle is an icon-only
 * button, so it does not change the label's accessible text.
 */
export function PasswordInput({ value, disabled, ...rest }: PasswordInputProps) {
  const id = useId();
  const [visible, setVisible] = useState(false);
  const inputId = rest.id ?? id;

  useEffect(() => {
    if (value === '') setVisible(false);
  }, [value]);

  return (
    <span className="pws-control">
      <input {...rest} id={inputId} type={visible ? 'text' : 'password'} value={value} disabled={disabled} />
      <button
        type="button"
        className="pws-control__toggle"
        aria-controls={inputId}
        aria-pressed={visible}
        aria-label={visible ? 'Hide password' : 'Show password'}
        title={visible ? 'Hide' : 'Show'}
        disabled={disabled}
        onMouseDown={(event) => event.preventDefault()}
        onClick={(event) => {
          // Inside a <label>, keep the click from being re-dispatched to the input.
          event.preventDefault();
          setVisible((v) => !v);
        }}
      >
        <svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true" focusable="false"
          fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
          {visible ? <path d="M4 4l16 16" /> : null}
        </svg>
      </button>
    </span>
  );
}
