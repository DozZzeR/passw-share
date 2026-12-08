import { useEffect, useId, useState } from 'react';
import type { InputHTMLAttributes, ReactNode, TextareaHTMLAttributes } from 'react';
import { EyeIcon } from './icons';

export interface FieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'onChange' | 'value'> {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  error?: string;
  /**
   * Trailing control rendered as its own segment of the input group (e.g. a submit button).
   * It never overlaps the text: the input and the action live in separate grid columns.
   */
  action?: ReactNode;
}

/**
 * Text input wrapped in a grid "input group": `[ input | reveal? | action? ]`.
 * Password fields get a show/hide toggle in its own column, so the input's own right edge stays
 * free (with reserved padding) for icons injected by browsers and password managers.
 */
export function Field({ label, value, onValueChange, error, action, type, className, ...input }: FieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  const revealable = type === 'password';
  const [visible, setVisible] = useState(false);

  // An emptied password field (after submit or reset) always goes back to hidden.
  useEffect(() => {
    if (revealable && value === '') setVisible(false);
  }, [revealable, value]);

  const inputType = revealable && visible ? 'text' : type;
  return (
    <div className={['pws-field', className].filter(Boolean).join(' ')}>
      <label htmlFor={id} className="pws-field__label">{label}</label>
      <div className="pws-control" data-invalid={error ? 'true' : undefined}>
        <input
          id={id}
          type={inputType}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          {...input}
          className="pws-control__input"
          data-pws-secret={revealable ? 'true' : undefined}
        />
        {revealable ? (
          <button
            type="button"
            className="pws-control__toggle"
            aria-controls={id}
            aria-pressed={visible}
            aria-label={visible ? `Hide ${label.toLowerCase()}` : `Show ${label.toLowerCase()}`}
            title={visible ? 'Hide' : 'Show'}
            disabled={input.disabled}
            // Keep focus (and the caret) in the input while toggling.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => setVisible((v) => !v)}
          >
            <EyeIcon crossed={visible} />
          </button>
        ) : null}
        {action ? <div className="pws-control__action">{action}</div> : null}
      </div>
      {error ? <small id={errorId} className="pws-field__error">{error}</small> : null}
    </div>
  );
}

export interface TextAreaFieldProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'onChange' | 'value'> {
  label: string;
  value: string;
  onValueChange: (value: string) => void;
  error?: string;
}

export function TextAreaField({ label, value, onValueChange, error, className, ...textarea }: TextAreaFieldProps) {
  const id = useId();
  const errorId = `${id}-error`;
  return (
    <div className={['pws-field', className].filter(Boolean).join(' ')}>
      <label htmlFor={id} className="pws-field__label">{label}</label>
      <div className="pws-control" data-invalid={error ? 'true' : undefined}>
        <textarea
          id={id}
          value={value}
          onChange={(event) => onValueChange(event.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          {...textarea}
          className="pws-control__input"
        />
      </div>
      {error ? <small id={errorId} className="pws-field__error">{error}</small> : null}
    </div>
  );
}

export interface SelectFieldProps<T extends string> {
  label: string;
  value: T;
  options: readonly { value: T; label: ReactNode }[];
  onValueChange: (value: T) => void;
}

export function SelectField<T extends string>({ label, value, options, onValueChange }: SelectFieldProps<T>) {
  const id = useId();
  return (
    <div className="pws-field">
      <label htmlFor={id} className="pws-field__label">{label}</label>
      <div className="pws-control pws-control--select">
        <select id={id} className="pws-control__input" value={value} onChange={(event) => onValueChange(event.target.value as T)}>
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </div>
    </div>
  );
}

export function CheckboxField({ label, checked, onChange, disabled }: {
  label: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean;
}) {
  const id = useId();
  return (
    <div className="pws-field pws-field--checkbox">
      <input id={id} type="checkbox" checked={checked} disabled={disabled} onChange={(event) => onChange(event.target.checked)} />
      <label htmlFor={id}>{label}</label>
    </div>
  );
}
