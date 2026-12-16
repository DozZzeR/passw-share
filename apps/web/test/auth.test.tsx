// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../src/app/App';
import { fail, mockApi, regularUser, reply, sessionRoutes } from './mock-api';
import { navLink, openSecret } from './nav';

function spyOnStorage() {
  const methods = ['getItem', 'setItem', 'removeItem', 'clear', 'key'] as const;
  const spies = methods.map((method) => vi.spyOn(Storage.prototype, method));
  const getters = (['localStorage', 'sessionStorage'] as const).map((name) => vi.spyOn(window, name, 'get'));
  return () => [...spies, ...getters].reduce((total, spy) => total + spy.mock.calls.length, 0);
}

async function signIn(user = userEvent.setup()) {
  await user.type(await screen.findByLabelText('Email'), 'dev@example.test');
  await user.type(screen.getByLabelText('Password'), 'correct horse battery');
  await user.click(screen.getByRole('button', { name: 'Sign in' }));
  return user;
}

describe('Auth & session hygiene', () => {
  let storageCalls: () => number;
  beforeEach(() => {
    storageCalls = spyOnStorage();
  });

  it('signs in with credentials: include and keeps the session only in memory', async () => {
    const api = mockApi({
      ...sessionRoutes(regularUser),
      'GET /me': fail(401, 'AUTHENTICATION_FAILED'),
      'POST /auth/login': reply({ user: regularUser }),
    });
    render(<App />);
    await signIn();

    expect(await screen.findByText('Dana Dev')).toBeInTheDocument();
    const [login] = api.callsTo('POST', '/auth/login');
    expect(login?.body).toEqual({ email: 'dev@example.test', password: 'correct horse battery', clientType: 'web' });
    expect(login?.headers['Content-Type']).toBe('application/json');
    expect(api.calls.every((call) => call.init.credentials === 'include')).toBe(true);
    expect(api.calls.every((call) => call.path.startsWith('/') && !call.path.startsWith('/api'))).toBe(true);
    expect(storageCalls()).toBe(0);
    expect(document.cookie).toBe('');
  });

  it('shows invalid credentials on a failed login without treating it as a dropped session', async () => {
    mockApi({ 'GET /me': fail(401, 'AUTHENTICATION_FAILED'), 'POST /auth/login': fail(401, 'AUTHENTICATION_FAILED') });
    render(<App />);
    await signIn();

    expect(await screen.findByRole('alert')).toHaveTextContent('Invalid credentials');
    expect(screen.queryByText(/session has ended/)).not.toBeInTheDocument();
    expect(screen.getByLabelText('Password')).toHaveValue('');
  });

  it('registers with an invitation token', async () => {
    const api = mockApi({ 'GET /me': fail(401, 'AUTHENTICATION_FAILED'), 'POST /auth/register': reply({ userId: 'u7' }, 201) });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'I have an invitation' }));
    await user.type(screen.getByLabelText('Invitation token'), 'tok_0123456789abcdef');
    await user.type(screen.getByLabelText('Name'), 'New Person');
    await user.type(screen.getByLabelText('New password'), 'a-very-long-password');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(await screen.findByText(/Account created/)).toBeInTheDocument();
    expect(api.callsTo('POST', '/auth/register')[0]?.body).toEqual({
      inviteToken: 'tok_0123456789abcdef', name: 'New Person', password: 'a-very-long-password',
    });
    expect(storageCalls()).toBe(0);
  });

  it('rejects short passwords before calling the API', async () => {
    const api = mockApi({ 'GET /me': fail(401, 'AUTHENTICATION_FAILED') });
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'I have an invitation' }));
    await user.type(screen.getByLabelText('Invitation token'), 'tok_0123456789abcdef');
    await user.type(screen.getByLabelText('Name'), 'New Person');
    await user.type(screen.getByLabelText('New password'), 'short');
    await user.click(screen.getByRole('button', { name: 'Create account' }));

    expect(screen.getByText(/at least 12 characters/)).toBeInTheDocument();
    expect(api.callsTo('POST', '/auth/register')).toHaveLength(0);
  });

  it('logs out with a bodiless POST and returns to the login screen', async () => {
    const api = mockApi(sessionRoutes(regularUser));
    const user = userEvent.setup();
    render(<App />);
    await user.click(await screen.findByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('form', { name: 'Sign in' })).toBeInTheDocument();
    const [logout] = api.callsTo('POST', '/auth/logout');
    expect(logout?.init.body).toBeUndefined();
    expect(logout?.headers['Content-Type']).toBeUndefined();
    expect(storageCalls()).toBe(0);
  });

  it('drops the session and wipes a revealed secret on any 401', async () => {
    const api = mockApi(sessionRoutes(regularUser));
    const user = userEvent.setup();
    render(<App />);
    await screen.findByTestId('secret-s1');
    const row = await openSecret('s1');
    await user.click(within(row).getByRole('button', { name: 'Reveal' }));
    expect(await screen.findByTestId('revealed-password')).toHaveTextContent('pw-for-s1');

    api.set('GET /secrets', fail(401, 'AUTHENTICATION_FAILED'));
    await user.click(navLink('Team Apollo'));

    expect(await screen.findByRole('form', { name: 'Sign in' })).toBeInTheDocument();
    expect(screen.getByText(/session has ended/)).toBeInTheDocument();
    expect(screen.queryByTestId('revealed-password')).not.toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('pw-for-s1');
    expect(storageCalls()).toBe(0);
  });

  it('never surfaces raw HTML error bodies', async () => {
    mockApi({
      'GET /me': fail(401, 'AUTHENTICATION_FAILED'),
      'POST /auth/login': { status: 502, text: '<html><body>Bad gateway at /srv/stack.js:42</body></html>' },
    });
    render(<App />);
    await signIn();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The server could not complete the request.');
    await waitFor(() => expect(document.body).not.toHaveTextContent('stack.js'));
  });

  it('wipes revealed secrets immediately and surfaces a retryable alert when logout fails on the server', async () => {
    const api = mockApi({
      ...sessionRoutes(regularUser),
      'POST /auth/logout': fail(500, 'STORAGE_FAILURE'),
    });
    const user = userEvent.setup();
    render(<App />);

    await screen.findByTestId('secret-s1');
    const row = await openSecret('s1');
    await user.click(within(row).getByRole('button', { name: 'Reveal' }));
    expect(await screen.findByTestId('revealed-password')).toHaveTextContent('pw-for-s1');

    await user.click(screen.getByRole('button', { name: 'Sign out' }));

    // Revealed secret is immediately wiped from DOM even though server logout failed.
    expect(await screen.findByRole('form', { name: 'Sign in' })).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('pw-for-s1');
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(/Could not confirm server sign-out/i);

    // Retry sign out succeeds once server recovers and clears the warning.
    api.set('POST /auth/logout', { status: 204 });
    await user.click(within(alert).getByRole('button', { name: 'Retry sign out' }));
    await waitFor(() => expect(screen.queryByText(/Could not confirm server sign-out/i)).not.toBeInTheDocument());
    expect(api.callsTo('POST', '/auth/logout')).toHaveLength(2);
  });
});
