import { Field } from '../../shared/ui/Field';

/** One input for both kinds of second factor: a 6-digit app code or a recovery code. */
export function CodeField({ value, onValueChange }: { value: string; onValueChange: (value: string) => void }) {
  return (
    <>
      <Field
        label="Two-factor code" type="text" autoComplete="one-time-code" spellCheck={false} required autoFocus
        maxLength={64} value={value} onValueChange={onValueChange}
      />
      <p className="pws-hint">6 digits from your authenticator app, or one of your recovery codes.</p>
    </>
  );
}
