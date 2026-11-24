import { useState } from 'react';
import type { FormEvent } from 'react';
import { adminApi } from '../../shared/api/endpoints';
import { describeError } from '../../shared/model/errors';
import type { Invitation } from '../../shared/model/types';
import { useAsyncAction } from '../../shared/model/useAsyncAction';
import { Button } from '../../shared/ui/Button';
import { ErrorBanner } from '../../shared/ui/ErrorBanner';
import { Field } from '../../shared/ui/Field';

/** The invite token is shown exactly once and lives only in this component's state. */
export function InviteForm() {
  const [email, setEmail] = useState('');
  const [invitation, setInvitation] = useState<(Invitation & { email: string }) | null>(null);
  const { run, pending, error } = useAsyncAction();
  const fields = describeError(error).fieldErrors;

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const target = email.trim();
    setInvitation(null);
    void run(async () => {
      const issued = await adminApi.invite(target);
      setInvitation({ ...issued, email: target });
      setEmail('');
    });
  };

  return (
    <section aria-label="Invitations">
      <h3>Invite a user</h3>
      <form aria-label="Invite user" onSubmit={submit}>
        <ErrorBanner error={error} />
        <Field label="Invitee email" type="email" required value={email} onValueChange={setEmail} error={fields.email} />
        <Button type="submit" variant="primary" disabled={pending}>Create invitation</Button>
      </form>
      {invitation ? (
        <div role="status" className="pws-invite">
          <p>
            Invitation for {invitation.email}, valid until {invitation.expiresAt}. Copy it now: it will not be shown again.
          </p>
          <code data-testid="invite-token">{invitation.inviteToken}</code>
          <Button onClick={() => setInvitation(null)}>Done</Button>
        </div>
      ) : null}
    </section>
  );
}
