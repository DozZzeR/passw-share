import { useState } from 'react';
import { adminApi } from '../../shared/api/endpoints';
import type { PublicUser } from '../../shared/model/types';
import { Button } from '../../shared/ui/Button';
import { CheckboxField } from '../../shared/ui/Field';

export function canManageUser(actor: PublicUser, target: PublicUser): boolean {
  return actor.id !== target.id && (target.systemRole === 'user' || actor.systemRole === 'super_admin');
}

interface UserAccessControlsProps {
  currentUser: PublicUser;
  target: PublicUser;
  pending: boolean;
  /** Runs one admin call through the users card's shared pending/error state. */
  run: (task: () => Promise<void>) => void;
  onSaved: (user: PublicUser) => void;
  onDeleted: (user: PublicUser) => void;
}

/**
 * Per-user server rights inside a directory row: who may create shared projects, and deleting a user
 * (their personal vault goes with them). Deletion asks for a second click instead of a browser dialog.
 */
export function UserAccessControls({ currentUser, target, pending, run, onSaved, onDeleted }: UserAccessControlsProps) {
  const [confirming, setConfirming] = useState(false);
  const allowed = canManageUser(currentUser, target);
  const alwaysAllowed = target.systemRole !== 'user';

  const toggle = (canCreateProjects: boolean) => {
    run(async () => onSaved(await adminApi.setUserPermissions(target.id, canCreateProjects)));
  };

  const remove = () => {
    run(async () => {
      await adminApi.deleteUser(target.id);
      setConfirming(false);
      onDeleted(target);
    });
  };

  return (
    <div className="pws-actions pws-row-end">
      <CheckboxField
        label="Can create projects"
        checked={alwaysAllowed || target.canCreateProjects === true}
        disabled={pending || alwaysAllowed || !allowed}
        onChange={toggle}
      />
      {confirming ? (
        <>
          <Button variant="danger" disabled={pending} onClick={remove}>Confirm delete {target.email}</Button>
          <Button disabled={pending} onClick={() => setConfirming(false)}>Cancel</Button>
        </>
      ) : (
        <Button variant="danger" disabled={pending || !allowed} onClick={() => setConfirming(true)}>
          Delete user
        </Button>
      )}
    </div>
  );
}
