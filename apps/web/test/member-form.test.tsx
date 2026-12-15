// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MemberForm } from '../src/features/sharing/MemberForm';
import type { ProjectMember } from '../src/shared/model/types';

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
    expect(roles).not.toContain('project_admin');
    expect(roles).not.toContain('member_manager');
    expect(roles).toContain('dev');
    expect(within(screen.getByTestId('member-u1')).queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(within(screen.getByTestId('member-u2')).queryByRole('button', { name: 'Remove' })).toBeNull();
    expect(within(screen.getByTestId('member-u3')).getByRole('button', { name: 'Remove' })).toBeInTheDocument();
  });

  it('lets a project admin assign and remove every role', () => {
    render(<MemberForm members={members} canManage onAdd={vi.fn()} onRemove={vi.fn()} />);
    const roles = within(screen.getByLabelText('Project role')).getAllByRole('option').map((o) => o.textContent);
    expect(roles).toContain('project_admin');
    expect(screen.getAllByRole('button', { name: 'Remove' })).toHaveLength(3);
  });
});
