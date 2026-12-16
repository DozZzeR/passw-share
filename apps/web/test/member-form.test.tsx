// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { MemberForm } from '../src/features/sharing/MemberForm';
import type { ProjectMember, RoleRequestList } from '../src/shared/model/types';

const members: ProjectMember[] = [
  { projectId: 'p2', userId: 'u1', name: 'Ada Admin', email: 'ada@example.test', role: 'project_admin' },
  { projectId: 'p2', userId: 'u2', name: 'Max Manager', email: 'max@example.test', role: 'member_manager' },
  { projectId: 'p2', userId: 'u3', name: 'Dev Dan', email: 'dan@example.test', role: 'dev' },
];

describe('MemberForm for a member manager', () => {
  it('offers only non-privileged roles and no Remove on admins or managers', () => {
    render(
      <MemberForm members={members} canManage canManagePrivileged={false} onAdd={vi.fn()} onRemove={vi.fn()} />,
    );
    const roles = within(screen.getByLabelText('Project role')).getAllByRole('option').map((o) => o.textContent);
    expect(roles).not.toContain('Project admin');
    expect(roles).not.toContain('Member manager');
    expect(roles).toContain('dev');
    expect(within(screen.getByTestId('member-u1')).queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(within(screen.getByTestId('member-u2')).queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(within(screen.getByTestId('member-u3')).getByRole('button', { name: 'Remove' })).toBeInTheDocument();
  });

  it('lets a project admin assign and remove every role', () => {
    render(<MemberForm members={members} canManage onAdd={vi.fn()} onRemove={vi.fn()} />);
    const roles = within(screen.getByLabelText('Project role')).getAllByRole('option').map((o) => o.textContent);
    expect(roles).toContain('Project admin');
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(3);
  });

  it('turns a role that carries grants into a request for a member manager', async () => {
    const onAdd = vi.fn(async () => undefined);
    const onRequest = vi.fn(async () => undefined);
    const onReject = vi.fn(async () => undefined);
    const roleRequests: RoleRequestList = {
      canApprove: false, grantedRoles: ['dev'],
      requests: [{
        id: 'r1', projectId: 'p2', userId: 'u4', role: 'dev', requestedBy: 'u2', createdAt: '2026-12-16T10:00:00.000Z',
        name: 'Quinn QA', email: 'qa@example.test', requestedByName: 'Max Manager',
      }],
    };
    const user = userEvent.setup();
    render(
      <MemberForm members={members} canManage canManagePrivileged={false} onAdd={onAdd} onRemove={vi.fn()}
        roleRequests={roleRequests} onRequest={onRequest} onApprove={vi.fn()} onReject={onReject} />,
    );
    // dev is preselected and carries grants: the form asks instead of adding.
    expect(screen.getByText(/a project admin must approve it/i)).toBeInTheDocument();
    await user.type(screen.getByLabelText('Member email or user ID'), 'new@example.test');
    await user.click(screen.getByRole('button', { name: 'Request role' }));
    await waitFor(() => expect(onRequest).toHaveBeenCalledWith('new@example.test', 'dev'));
    expect(onAdd).not.toHaveBeenCalled();

    await user.selectOptions(screen.getByLabelText('Project role'), 'viewer');
    expect(screen.getByRole('button', { name: 'Add member' })).toBeInTheDocument();

    const pending = within(screen.getByTestId('role-request-r1'));
    expect(pending.getByText('Quinn QA')).toBeInTheDocument();
    expect(pending.getByText(/requested by Max Manager/)).toBeInTheDocument();
    expect(pending.queryByRole('button', { name: 'Approve' })).toBeNull();
    await user.click(pending.getByRole('button', { name: 'Withdraw' }));
    expect(onReject).toHaveBeenCalledWith('r1');
  });

  it('lets a project admin approve or reject pending requests and add any role directly', async () => {
    const onApprove = vi.fn(async () => undefined);
    const roleRequests: RoleRequestList = {
      canApprove: true, grantedRoles: ['dev'],
      requests: [{ id: 'r1', projectId: 'p2', userId: 'u4', role: 'dev', requestedBy: 'u2', createdAt: '2026-12-16T10:00:00.000Z' }],
    };
    const user = userEvent.setup();
    render(
      <MemberForm members={members} canManage onAdd={vi.fn()} onRemove={vi.fn()}
        roleRequests={roleRequests} onRequest={vi.fn()} onApprove={onApprove} onReject={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: 'Add member' })).toBeInTheDocument();
    const pending = within(screen.getByTestId('role-request-r1'));
    expect(pending.getByRole('button', { name: 'Reject' })).toBeInTheDocument();
    await user.click(pending.getByRole('button', { name: 'Approve' }));
    expect(onApprove).toHaveBeenCalledWith('r1');
  });
});
