// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { PendingTransferNotice } from '../src/features/sharing';
import { mockApi, reply } from './mock-api';

const transfer = {
  projectId: 'p2', toUserId: 'u5', toName: 'Quinn', requestedBy: 'a1', requestedByName: 'Ada Admin',
  createdAt: '2026-12-01T10:00:00.000Z', dueAt: '2026-12-04T10:00:00.000Z', canCancel: true,
};

it('announces a pending transfer and lets the project admin cancel it', async () => {
  const api = mockApi({ 'GET /projects/:id/transfer': reply({ transfer }), 'DELETE /projects/:id/transfer': { status: 204 } });
  render(<PendingTransferNotice projectId="p2" userId="u1" />);
  expect(await screen.findByRole('status')).toHaveTextContent(/Quinn becomes the admin of this project on .* Ada Admin/);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel transfer' }));
  await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument());
  expect(api.callsTo('DELETE', '/projects/p2/transfer')).toHaveLength(1);
});

it('only informs a member who cannot cancel', async () => {
  mockApi({ 'GET /projects/:id/transfer': reply({ transfer: { ...transfer, canCancel: false } }) });
  render(<PendingTransferNotice projectId="p2" userId="u5" />);
  expect(await screen.findByRole('status')).toHaveTextContent(/^You become the admin/);
  expect(screen.queryByRole('button')).not.toBeInTheDocument();
});
