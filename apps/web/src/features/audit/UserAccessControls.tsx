import { useState } from 'react';
import { adminApi } from '../../shared/api/endpoints';
import type { PublicUser } from '../../shared/model/types';
import { canAccount } from '../../shared/permissions/can';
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
 * Per-user server rights inside a directory row: who may create shared projects, server-admin
 * promotion/demotion (super_admin only), and deleting a user (their personal vault goes with them).
 */
export function UserAccessControls({ currentUser, target, pending, run, onSaved, onDeleted }: UserAccessControlsProps) {
  const [confirming, setConfirming] = useState(false);
  const allowed = canManageUser(currentUser, target);
  const alwaysAllowed = target.systemRole !== 'user';
  const canToggleRole = canAccount(currentUser, 'serverRolesManage') &&
    currentUser.id !== target.id && target.systemRole !== 'super_admin';

  const toggle = (canCreateProjects: boolean) => {
    run(async () => onSaved(await adminApi.setUserPermissions(target.id, canCreateProjects)));
  };

  const toggleRole = () => {
    const nextRole = target.systemRole === 'admin' ? 'user' : 'admin';
    run(async () => onSaved(await adminApi.setUserRole(target.id, nextRole)));
  };

  const remove = () => {
    run(async () => {
      await adminApi.deleteUser(target.id);
      setConfirming(false);
      onDeleted(target);
    });
  };

  return (
    <div className="pws-actions pws-user-list__actions">
      <CheckboxField
        label="Can create projects"
        checked={alwaysAllowed || target.canCreateProjects === true}
        disabled={pending || alwaysAllowed || !allowed}
        onChange={toggle}
      />
      {canToggleRole ? (
        <Button className="pws-btn--sm" disabled={pending} onClick={toggleRole}>
          {target.systemRole === 'admin' ? 'Demote to user' : 'Make admin'}
        </Button>
      ) : null}
      {confirming ? (
        <>
          <Button variant="danger" className="pws-btn--sm" disabled={pending} onClick={remove}>Confirm delete {target.email}</Button>
          <Button className="pws-btn--sm" disabled={pending} onClick={() => setConfirming(false)}>Cancel</Button>
        </>
      ) : (
        <Button variant="danger" className="pws-btn--sm" disabled={pending || !allowed} onClick={() => setConfirming(true)}>
          Delete user
        </Button>
      )}
    </div>
  );
}
