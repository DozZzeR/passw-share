// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PopupApp } from '../src/popup/PopupApp.js';
import { PopupError } from '../src/popup/messenger.js';
import type { ActiveTabInfo, PopupTransport } from '../src/popup/messenger.js';
import { AUTO_HIDE_MS } from '../src/shared/types.js';
import type { ExtRequest, PublicUser } from '../src/shared/types.js';

const userProfile: PublicUser = {
  id: 'u1', email: 'dana@example.test', name: 'Dana', systemRole: 'user', status: 'active',
};

function makeTransport(
  handler: (message: ExtRequest) => Promise<unknown>,
  activeTab: ActiveTabInfo = { url: 'https://github.com/login?token=sensitive#frag', hostname: 'github.com' },
) {
  const sent: ExtRequest[] = [];
  const transport: PopupTransport = {
    async send<T>(message: ExtRequest) {
      sent.push(message);
      return (await handler(message)) as T;
    },
    getActiveTab: async () => activeTab,
    requestHostPermission: async () => true,
  };
  return { transport, sent };
}

describe('Extension Popup UI', () => {
  it('groups personal entries without editing secrets and restores the folder after reopening', async () => {
    let saved: import('@passw-share/core').SavedLayout = { version: 0, sort: 'title-asc', folders: [] };
    const { transport, sent } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return { apiBaseUrl: 'https://vault.test/api', user: userProfile };
        case 'LIST_PROJECTS': return [{ id: 'p', name: 'Personal', createdBy: userProfile.id, isPersonal: true }];
        case 'LIST_CATEGORIES': return [];
        case 'LIST_SECRETS': return [{ id: 's', projectId: 'p', title: 'Database', version: 1 }];
        case 'GET_PERSONAL_LAYOUT': return saved;
        case 'SAVE_PERSONAL_LAYOUT': saved = { ...msg.layout, version: saved.version + 1 }; return saved;
        default: return null;
      }
    }, {});
    const user = userEvent.setup();
    const panel = render(<PopupApp transport={transport} />);
    await user.click(await screen.findByRole('button', { name: 'Edit groups' }));
    await user.type(screen.getByLabelText('New group name'), 'Work');
    await user.click(screen.getByRole('button', { name: 'Add group' }));
    await waitFor(() => expect(screen.getByLabelText('Group of Database')).toBeEnabled());
    await user.selectOptions(screen.getByLabelText('Group of Database'), 'Work');
    await waitFor(() => expect(screen.getByLabelText('Sort entries')).toBeEnabled());
    await user.selectOptions(screen.getByLabelText('Sort entries'), 'title-desc');
    await user.click(screen.getByRole('button', { name: 'Done' }));
    panel.unmount();
    render(<PopupApp transport={transport} />);
    const work = await screen.findByRole('region', { name: 'Work' });
    expect(await within(work).findByText('Database')).toBeInTheDocument();
    expect(within(work).getByRole('button', { name: /Work/, expanded: true })).toBeInTheDocument();
    expect(screen.getByLabelText('Sort entries')).toHaveValue('title-desc');
    expect(saved.folders[0]?.entries).toEqual(['s']);
    expect(sent.some((m) => m.type === 'UPDATE_SECRET')).toBe(false);
  });
  it('saves a revealed entry using its original version and retains hidden metadata', async () => {
    const secret = { id: 'db', projectId: 'p', title: 'DB', domain: 'db.example.test', version: 3 };
    const payload = { password: 'old', notes: 'memo', fields: { port: '5432' } };
    const revealed = { ...payload, url: 'https://db.example.test/admin' };
    const { transport, sent } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return { apiBaseUrl: 'https://vault.test/api', user: userProfile };
        case 'LIST_PROJECTS': return [{ id: 'p', name: 'Personal', isPersonal: true }];
        case 'LIST_CATEGORIES': return [];
        case 'LIST_SECRETS': return [secret];
        case 'REVEAL_SECRET': return revealed;
        case 'UPDATE_SECRET': return { ...secret, title: msg.input.title, version: 4 };
        default: return null;
      }
    }, {});
    const user = userEvent.setup();
    render(<PopupApp transport={transport} />);
    await user.click(await screen.findByRole('button', { name: 'Reveal' }));
    await user.click(await screen.findByRole('button', { name: 'Details' }));
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const editor = within(screen.getByRole('form', { name: 'Edit secret' }));
    expect(editor.getByLabelText(/Login page/)).toHaveValue('https://db.example.test/admin');
    expect(editor.queryByLabelText(/Domain/)).not.toBeInTheDocument();
    await user.type(editor.getByLabelText('Title'), ' backup');
    await user.clear(editor.getByLabelText('Password'));
    await user.type(editor.getByLabelText('Password'), 'changed');
    await user.click(editor.getByRole('button', { name: 'Save changes' }));
    expect(await screen.findByText('DB backup')).toBeInTheDocument();
    const input = sent.find((msg) => msg.type === 'UPDATE_SECRET')?.input;
    // The URL is sent as is (the server derives the domain); the payload never carries it.
    expect(input).toMatchObject({ expectedVersion: 3, url: 'https://db.example.test/admin', payload: { ...payload, password: 'changed' } });
    expect(input).not.toHaveProperty('preserveUrl');
    expect(input).not.toHaveProperty('domain');
    expect(input?.payload).not.toHaveProperty('url');
    // Saving goes back to the details of the entry, not to the closed card.
    expect(screen.queryByRole('form', { name: 'Edit secret' })).not.toBeInTheDocument();
    const details = within(screen.getByLabelText('Details'));
    expect(details.getByTestId('ext-revealed-password')).toHaveTextContent('changed');
    expect(details.getByText('memo')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open login page' })).toHaveAttribute('href', 'https://db.example.test/admin');
  });

  it('offers to revoke current access when the password changes and sends the list it showed', async () => {
    const secret = { id: 'db', projectId: 'p', title: 'DB', version: 3, knownBy: [{ id: 'u2', name: 'Bob' }] };
    const { transport, sent } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return { apiBaseUrl: 'https://vault.test/api', user: userProfile };
        case 'LIST_PROJECTS': return [{ id: 'p', name: 'Personal', isPersonal: true }];
        case 'LIST_CATEGORIES': return [];
        case 'LIST_SECRETS': return [secret];
        case 'REVEAL_SECRET': return { password: 'old' };
        case 'UPDATE_SECRET': return { ...secret, version: 4, knownBy: undefined };
        default: return null;
      }
    }, {});
    const user = userEvent.setup();
    render(<PopupApp transport={transport} />);
    expect(await screen.findByText('Has access (1): Bob')).toBeInTheDocument();
    await user.click(await screen.findByRole('button', { name: 'Reveal' }));
    await user.click(await screen.findByRole('button', { name: 'Details' }));
    await user.click(await screen.findByRole('button', { name: 'Edit' }));
    const editor = within(screen.getByRole('form', { name: 'Edit secret' }));
    const revoke = editor.getByRole('checkbox', { name: /Revoke access \(1: Bob\)/ });
    expect(revoke).not.toBeChecked();
    await user.type(editor.getByLabelText('Password'), '-rotated');
    expect(revoke).toBeChecked();
    await user.click(editor.getByRole('button', { name: 'Save changes' }));
    await waitFor(() => expect(sent.find((msg) => msg.type === 'UPDATE_SECRET')?.input).toMatchObject({
      revokeShares: true, sharesSeen: ['u2'], payload: { password: 'old-rotated' },
    }));
  });

  it('starts with an empty search; Fill site puts the tab host in, Clear empties it', async () => {
    const { transport } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return { apiBaseUrl: 'https://vault.test/api', user: userProfile };
        case 'LIST_PROJECTS': return [{ id: 'p', name: 'Team', createdBy: 'u2', isPersonal: false }];
        case 'LIST_CATEGORIES': return [];
        case 'LIST_SECRETS': return [
          { id: 'g', projectId: 'p', title: 'GitHub', domain: 'github.com', version: 1 },
          { id: 'j', projectId: 'p', title: 'Jira', domain: 'jira.test', version: 1 },
        ];
        default: return null;
      }
    });
    const user = userEvent.setup();
    render(<PopupApp transport={transport} />);
    const vault = await screen.findByRole('region', { name: 'Current project' });
    expect(await within(vault).findByRole('heading', { name: 'Team' })).toBeInTheDocument();
    expect(await within(vault).findByText('Shared project.')).toBeInTheDocument();
    const search = screen.getByLabelText('Search');
    expect(search).toHaveValue('');
    expect(await screen.findByText('Jira')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Fill site' }));
    expect(search).toHaveValue('github.com');
    expect(screen.queryByText('Jira')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Clear' }));
    expect(search).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Fill site' })).toBeInTheDocument();
    await user.type(search, 'ji');
    expect(screen.getByRole('button', { name: 'Clear' })).toBeInTheDocument();
  });

  it('hides backup import when the server does not allow it', async () => {
    const { transport, sent } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return { apiBaseUrl: 'https://vault.test/api', user: userProfile };
        case 'LIST_PROJECTS': return [{ id: 'p', name: 'Personal', isPersonal: true }];
        case 'LIST_CATEGORIES': return [];
        case 'LIST_SECRETS': return [];
        case 'GET_BACKUP_RIGHTS': return { export: true, import: false };
        default: return null;
      }
    }, {});
    render(<PopupApp transport={transport} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: /Encrypted backup/ }));
    expect(await screen.findByRole('button', { name: 'Download encrypted backup' })).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Restore' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Restore missing entries' })).not.toBeInTheDocument();
    expect(sent.find((m) => m.type === 'GET_BACKUP_RIGHTS')).toMatchObject({ projectId: 'p' });
  });

  it('saves an archive password without sending any website or username fields', async () => {
    const { transport, sent } = makeTransport(async (message) => {
      switch (message.type) {
        case 'GET_STATUS': return { apiBaseUrl: 'https://vault.test/api', user: userProfile };
        case 'LIST_PROJECTS': return [{ id: 'personal', name: 'Personal', isPersonal: true }];
        case 'CREATE_SECRET': return { id: 'archive', ...message.input, version: 1 };
        case 'LIST_CATEGORIES':
        case 'LIST_SECRETS': return [];
        default: return null;
      }
    });
    const user = userEvent.setup();
    render(<PopupApp transport={transport} />);
    await user.click(await screen.findByRole('button', { name: 'Add password' }));
    expect(screen.getByRole('group', { name: 'Website (optional)' })).toBeInTheDocument();
    await user.type(screen.getByLabelText('Title'), 'Backup.zip');
    await user.type(screen.getByLabelText('Password'), 'archive-pass');
    await user.click(screen.getByRole('button', { name: 'Save secret' }));
    expect(sent.find((message) => message.type === 'CREATE_SECRET')?.input).toEqual({
      projectId: 'personal', title: 'Backup.zip', payload: { password: 'archive-pass' },
    });
  });

  it('validates HTTPS server URL locally before signing in', async () => {
    let authedUrl: string | null = null;
    const { transport, sent } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return { apiBaseUrl: authedUrl, user: authedUrl ? userProfile : null };
        case 'SET_API_BASE_URL': return { apiBaseUrl: msg.url };
        case 'LOGIN':
          authedUrl = msg.url ?? 'https://vault.test/api';
          return { apiBaseUrl: authedUrl, user: userProfile };
        case 'LIST_PROJECTS': return [{ id: 'p1', workspaceId: 'w1', name: 'Personal', createdBy: 'u1', isPersonal: true }];
        case 'LIST_CATEGORIES': return [];
        case 'LIST_SECRETS': return [];
        default: return null;
      }
    });

    const user = userEvent.setup();
    render(<PopupApp transport={transport} />);

    // Non-HTTPS non-localhost URL is rejected locally without calling background.
    await user.type(await screen.findByLabelText('Server API URL'), 'http://insecure.test/api');
    await user.type(screen.getByLabelText('Email'), 'dana@example.test');
    await user.type(screen.getByLabelText('Password'), 'secret-pw-123');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/HTTPS/i);
    expect(sent.some((m) => m.type === 'LOGIN')).toBe(false);

    // Valid HTTPS URL signs in cleanly.
    const urlInput = screen.getByLabelText('Server API URL');
    await user.clear(urlInput);
    await user.type(urlInput, 'https://vault.test/api');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('dana@example.test')).toBeInTheDocument();
  }, 15_000);

  it('asks for the two-factor code after the password and sends it with the same credentials', async () => {
    let authed = false;
    const { transport, sent } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return { apiBaseUrl: authed ? 'https://vault.test/api' : null, user: authed ? userProfile : null };
        case 'LOGIN':
          if (!msg.code) throw new PopupError('TOTP_REQUIRED', 403);
          authed = true;
          return { apiBaseUrl: 'https://vault.test/api', user: userProfile };
        case 'LIST_PROJECTS': return [{ id: 'p1', workspaceId: 'w1', name: 'Personal', createdBy: 'u1', isPersonal: true }];
        case 'LIST_CATEGORIES': return [];
        case 'LIST_SECRETS': return [];
        default: return null;
      }
    });
    const user = userEvent.setup();
    render(<PopupApp transport={transport} />);

    await user.type(await screen.findByLabelText('Server API URL'), 'https://vault.test/api');
    await user.type(screen.getByLabelText('Email'), 'dana@example.test');
    await user.type(screen.getByLabelText('Password'), 'secret-pw-123');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await user.type(await screen.findByLabelText('Two-factor code'), '123456');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByText('dana@example.test')).toBeInTheDocument();
    expect(sent.filter((m) => m.type === 'LOGIN').map((m) => (m.type === 'LOGIN' ? [m.password, m.code] : null)))
      .toEqual([['secret-pw-123', undefined], ['secret-pw-123', '123456']]);
  }, 15_000);

  it('filters by category, reveals explicitly with 30s auto-hide, and schedules background 45s clear', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const writeText = vi.fn(async () => undefined);

    const { transport, sent } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return { apiBaseUrl: 'https://vault.test/api', user: userProfile };
        case 'LIST_PROJECTS': return [{ id: 'p1', workspaceId: 'w1', name: 'Personal', createdBy: 'u1', isPersonal: true }];
        case 'LIST_CATEGORIES': return [{ id: 'c1', projectId: 'p1', name: 'Git', slug: 'git' }];
        case 'LIST_SECRETS': return [
          { id: 's1', projectId: 'p1', categoryId: 'c1', title: 'GitHub', domain: 'github.com', username: 'dana', version: 1 },
          { id: 's2', projectId: 'p1', title: 'Other', domain: 'other.test', username: 'x', version: 1 },
        ];
        case 'REVEAL_SECRET': return { password: 'ext-secret-password' };
        case 'SCHEDULE_CLIPBOARD_CLEAR': return null;
        default: return null;
      }
    });

    const user = userEvent.setup();
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
    render(<PopupApp transport={transport} />);

    const row = await screen.findByTestId('ext-secret-s1');
    expect(row).toHaveTextContent('GitHub');
    expect(screen.queryByTestId('ext-revealed-password')).not.toBeInTheDocument();
    expect(sent.some((m) => m.type === 'REVEAL_SECRET')).toBe(false);

    // Category filter hides non-matching items when search is cleared.
    await user.clear(screen.getByLabelText('Search'));
    expect(screen.getByTestId('ext-secret-s2')).toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Category'), 'c1');
    expect(screen.queryByTestId('ext-secret-s2')).not.toBeInTheDocument();

    // A closed card shows title and domain only: no username, no Details/Edit before a reveal.
    expect(row).toHaveTextContent('github.com');
    expect(row).not.toHaveTextContent('dana');
    expect(within(row).queryByRole('button', { name: 'Copy username' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Details' })).not.toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();

    // Explicit Reveal shows login and password; the username copies with no scheduled clear.
    await user.click(within(row).getByRole('button', { name: 'Reveal' }));
    expect(within(row).getByRole('button', { name: 'Hide' })).toBeInTheDocument();
    expect(within(row).getByRole('button', { name: 'Details' })).toBeInTheDocument();
    expect(within(row).queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument();
    // No login page stored: no button to go to it.
    expect(within(row).queryByRole('link', { name: 'Open login page' })).not.toBeInTheDocument();
    await user.click(within(row).getByRole('button', { name: 'Copy username' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('dana'));
    expect(sent.some((m) => m.type === 'SCHEDULE_CLIPBOARD_CLEAR')).toBe(false);

    // Copy password schedules background 45s clear + auto-hides after 30s.
    expect(await screen.findByTestId('ext-revealed-password')).toHaveTextContent('ext-secret-password');
    await user.click(within(row).getByRole('button', { name: 'Copy password' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('ext-secret-password'));
    expect(sent).toContainEqual({
      type: 'SCHEDULE_CLIPBOARD_CLEAR',
      expectedValue: 'ext-secret-password',
      delayMs: 45_000,
    });

    act(() => {
      vi.advanceTimersByTime(AUTO_HIDE_MS);
    });
    expect(screen.queryByTestId('ext-revealed-password')).not.toBeInTheDocument();
  }, 15_000);

  it('preserves Quick Save inputs when the chosen project returns 403 so the user can pick another project', async () => {
    const { transport } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return { apiBaseUrl: 'https://vault.example.com/api', user: userProfile };
        case 'LIST_PROJECTS': return [
          { id: 'p-ro', workspaceId: 'w2', name: 'ReadOnly', createdBy: 'admin', isPersonal: false },
          { id: 'p-me', workspaceId: 'w1', name: 'Personal', createdBy: 'u1', isPersonal: true },
        ];
        case 'LIST_CATEGORIES': return [];
        case 'LIST_SECRETS': return [];
        case 'CREATE_SECRET':
          if (msg.input.projectId === 'p-ro') throw new PopupError('FORBIDDEN', 403);
          return { id: 's-new', projectId: msg.input.projectId, title: msg.input.title, domain: msg.input.domain, version: 1 };
        default: return null;
      }
    });

    const user = userEvent.setup();
    const drafts: Record<string, unknown> = {};
    vi.stubGlobal('chrome', { storage: { session: {
      get: async () => ({ ...drafts }),
      set: async (values: Record<string, unknown>) => Object.assign(drafts, values),
      remove: async (key: string) => { delete drafts[key]; },
    } } });
    const panel = render(<PopupApp transport={transport} />);
    await user.click(await screen.findByRole('button', { name: 'Add password' }));

    for (const field of ['Title', 'Login page', 'Username', 'Password']) {
      expect(screen.getByLabelText(field)).toHaveValue('');
    }
    expect(screen.queryByLabelText('Domain')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Fill from site' }));
    // The login page keeps the path but drops the query string and fragment.
    expect(screen.getByLabelText('Login page')).toHaveValue('https://github.com/login');
    expect(screen.getByText('Autofill on github.com')).toBeInTheDocument();
    expect(screen.getByLabelText('Title')).toHaveValue('github.com');
    expect(screen.getByLabelText('Username')).toHaveValue('');
    expect(screen.getByLabelText('Password')).toHaveValue('');

    // Manual URL with embedded credentials is rejected locally without wiping typed fields.
    await user.selectOptions(screen.getByLabelText('Project'), 'p-ro');
    await user.type(screen.getByLabelText('Username'), 'ops');
    await user.type(screen.getByLabelText('Password'), 'new-secret-pw');
    panel.unmount();
    render(<PopupApp transport={transport} />);
    expect(await screen.findByLabelText('Password')).toHaveValue('new-secret-pw');
    expect(screen.getByLabelText('Username')).toHaveValue('ops');
    expect(screen.getByLabelText('Project')).toHaveValue('p-ro');
    const urlField = screen.getByLabelText('Login page');
    await user.clear(urlField);
    await user.type(urlField, 'https://bad:cred@github.com');
    await user.click(screen.getByRole('button', { name: 'Save secret' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/without embedded credentials/i);
    expect(screen.getByLabelText('Password')).toHaveValue('new-secret-pw');

    await user.clear(urlField);
    await user.type(urlField, 'https://github.com');
    await user.click(screen.getByRole('button', { name: 'Save secret' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/do not have permission/i);
    // Typed inputs remain intact after 403 so user only switches project and saves.
    expect(screen.getByLabelText('Username')).toHaveValue('ops');
    expect(screen.getByLabelText('Password')).toHaveValue('new-secret-pw');

    await user.selectOptions(screen.getByLabelText('Project'), 'p-me');
    await user.click(screen.getByRole('button', { name: 'Save secret' }));
    expect(await screen.findByTestId('ext-secret-s-new')).toBeInTheDocument();
    expect(drafts).toEqual({});
    vi.unstubAllGlobals();
  }, 15_000);

  it('fills the sign-in form from a connect string and still asks for the password', async () => {
    let authedUrl: string | null = null;
    const { transport, sent } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return { apiBaseUrl: authedUrl, user: authedUrl ? userProfile : null };
        case 'LOGIN':
          authedUrl = msg.url ?? null;
          return { apiBaseUrl: msg.url, user: userProfile };
        case 'LIST_PROJECTS': return [];
        default: return null;
      }
    });

    const user = userEvent.setup();
    render(<PopupApp transport={transport} />);
    await user.type(await screen.findByLabelText('Connect string (optional)'), 'passwshare://connect?api=https%3A%2F%2Fvault.test%2Fapi&email=dana%40example.test');
    await user.click(screen.getByRole('button', { name: 'Fill in address and email' }));
    expect(screen.getByLabelText('Server API URL')).toHaveValue('https://vault.test/api');
    expect(screen.getByLabelText('Email')).toHaveValue('dana@example.test');
    expect(sent.map((msg) => msg.type)).not.toContain('LOGIN');
    await user.type(screen.getByLabelText('Password'), 'pw');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));

    expect(await screen.findByText('dana@example.test')).toBeInTheDocument();
    expect(sent).toContainEqual({
      type: 'LOGIN',
      url: 'https://vault.test/api',
      email: 'dana@example.test',
      password: 'pw',
    });
  }, 15_000);

  it('offers the connect string only when adding a server, never when signing back in', async () => {
    const { transport } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return {
          apiBaseUrl: 'https://home.test/api',
          user: null,
          profiles: [{ id: 'p-home', label: 'Personal', apiBaseUrl: 'https://home.test/api', user: null }],
          activeProfileId: 'p-home',
          locked: false,
        };
        default: return null;
      }
    });

    const user = userEvent.setup();
    render(<PopupApp transport={transport} />);

    // Signed out of a known server: email + password only, no name/URL fields, no connect string.
    expect(await screen.findByRole('form', { name: 'Extension sign in' })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Personal' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Server API URL')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Server name (optional)')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Connect string (optional)')).not.toBeInTheDocument();

    // "Add server" is where a connect string goes.
    await user.click(screen.getByRole('button', { name: 'Add server' }));
    expect(screen.getByLabelText('Server API URL')).toHaveValue('');
    expect(screen.getByLabelText('Description (optional)')).toBeInTheDocument();
    expect(screen.getByLabelText('Connect string (optional)')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByLabelText('Connect string (optional)')).not.toBeInTheDocument();
  }, 15_000);

  it('edits server name, description and API URL in the details expander', async () => {
    let profile: { id: string; label: string; apiBaseUrl: string; description?: string; user: PublicUser | null } = {
      id: 'p-home', label: 'Personal', apiBaseUrl: 'https://home.test/api', user: null,
    };
    const { transport, sent } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return {
          apiBaseUrl: profile.apiBaseUrl, user: null, profiles: [profile], activeProfileId: profile.id, locked: false,
        };
        case 'GET_WEB_APP_URL': return 'https://home.test/';
        case 'SET_API_BASE_URL':
          profile = {
            ...profile,
            apiBaseUrl: msg.url,
            ...(msg.label ? { label: msg.label } : {}),
            ...(msg.description !== undefined ? { description: msg.description } : {}),
          };
          return { apiBaseUrl: msg.url };
        default: return null;
      }
    });

    const user = userEvent.setup();
    render(<PopupApp transport={transport} />);
    const toggle = await screen.findByRole('button', { name: 'Server details' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('button', { name: 'Edit description' })).not.toBeInTheDocument();

    await user.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('https://home.test/api')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit description' }));
    await user.type(screen.getByLabelText('Server description'), 'Family passwords');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(sent).toContainEqual({
      type: 'SET_API_BASE_URL', url: 'https://home.test/api', profileId: 'p-home', description: 'Family passwords',
    });
    expect(await screen.findAllByText('Family passwords')).not.toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Edit name' }));
    const name = screen.getByLabelText('Server name');
    await user.clear(name);
    await user.type(name, 'Home');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByRole('heading', { name: 'Home' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Edit API URL' }));
    const url = screen.getByLabelText('Server API URL');
    await user.clear(url);
    await user.type(url, 'https://new-home.test/api');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(sent).toContainEqual({ type: 'SET_API_BASE_URL', url: 'https://new-home.test/api', profileId: 'p-home' });
    expect(await screen.findByText('https://new-home.test/api')).toBeInTheDocument();
  }, 15_000);

  it('switches between multiple servers and unlocks encrypted vault with master password', async () => {
    const corpUser: PublicUser = {
      id: 'u-corp', email: 'dana@corp.test', name: 'Corp Dana', systemRole: 'user', status: 'active',
    };
    let locked = true;
    let activeId = 'p-home';
    let profiles = [
      { id: 'p-home', label: 'Personal', apiBaseUrl: 'https://home.test/api', user: userProfile },
      { id: 'p-corp', label: 'Corp', apiBaseUrl: 'https://corp.test/api', user: corpUser },
    ];
    const buildStatus = () => {
      const current = profiles.find((p) => p.id === activeId) ?? profiles[0] ?? null;
      return {
        apiBaseUrl: current?.apiBaseUrl ?? null,
        user: locked ? null : (current?.user ?? null),
        profiles: profiles.map((p) => ({ ...p, user: locked ? null : p.user })),
        activeProfileId: current?.id ?? null,
        unlockMode: 'master_password',
        idleLockMinutes: 15,
        locked,
        hasEncryptedVault: true,
      };
    };

    const { transport } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return buildStatus();
        case 'GET_WEB_APP_URL': return msg.profileId === 'p-home' ? 'https://home.test/' : 'https://portal.test/team/';
        case 'UNLOCK_VAULT':
          if (msg.masterPassword !== 'master-1234') throw new PopupError('INVALID_MASTER_PASSWORD');
          locked = false;
          return buildStatus();
        case 'SWITCH_PROFILE':
          activeId = msg.profileId;
          return buildStatus();
        case 'REMOVE_PROFILE':
          profiles = profiles.filter((p) => p.id !== msg.profileId);
          activeId = profiles[0]?.id ?? '';
          return buildStatus();
        case 'LIST_PROJECTS': return [];
        default: return null;
      }
    });

    const user = userEvent.setup();
    render(<PopupApp transport={transport} />);

    // Starts locked -> wrong master password shows error, correct password unlocks Personal.
    await user.type(await screen.findByLabelText('Master password'), 'wrong');
    await user.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(/incorrect master password/i);

    const mp = screen.getByLabelText('Master password');
    await user.clear(mp);
    await user.type(mp, 'master-1234');
    await user.click(screen.getByRole('button', { name: 'Unlock' }));
    expect(await screen.findByText('dana@example.test')).toBeInTheDocument();

    // Switch to Corp server profile -> header switches to Corp user.
    expect(await screen.findByRole('link', { name: 'Open web app' })).toHaveAttribute('href', 'https://home.test/');
    await user.selectOptions(screen.getByLabelText('Server profile'), 'p-corp');
    expect(await screen.findByText('dana@corp.test')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('link', { name: 'Open web app' })).toHaveAttribute('href', 'https://portal.test/team/'));

    // Remove Corp server profile from the server details (⋯) + confirmation -> falls back to Personal.
    await user.click(screen.getByRole('button', { name: 'Server details' }));
    await user.click(screen.getByRole('button', { name: 'Remove server' }));
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(await screen.findByText('dana@example.test')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Corp/i })).not.toBeInTheDocument();
  }, 15_000);

  it('displays and reveals direct secret-level grants via Shared with me', async () => {
    const { transport, sent } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS': return { apiBaseUrl: 'https://vault.test/api', user: userProfile };
        case 'LIST_PROJECTS': return [{ id: 'p1', workspaceId: 'w1', name: 'Personal', createdBy: 'u1', isPersonal: true }];
        case 'LIST_CATEGORIES': return [];
        case 'LIST_SECRETS':
          if (msg.projectId === 'p1') {
            return [{ id: 's1', projectId: 'p1', title: 'My Personal', domain: 'my.test', username: 'dana', version: 1 }];
          }
          // Unfiltered GET /secrets returns both personal and directly-shared secrets.
          return [
            { id: 's1', projectId: 'p1', title: 'My Personal', domain: 'my.test', username: 'dana', version: 1 },
            { id: 's-direct', projectId: 'p-other', title: 'Shared DB', domain: 'db.partner.test', username: 'guest', version: 1 },
          ];
        case 'REVEAL_SECRET':
          return { password: 'shared-db-password' };
        default: return null;
      }
    });

    const user = userEvent.setup();
    render(<PopupApp transport={transport} />);
    await user.clear(await screen.findByLabelText('Search'));
    expect(await screen.findByText('My Personal')).toBeInTheDocument();

    await user.selectOptions(screen.getByLabelText('Project'), '__shared__');
    expect(await screen.findByText('Shared DB')).toBeInTheDocument();
    expect(screen.queryByText('My Personal')).not.toBeInTheDocument();
    expect(sent.some((c) => c.type === 'LIST_SECRETS' && c.projectId === undefined)).toBe(true);

    await user.click(within(screen.getByTestId('ext-secret-s-direct')).getByRole('button', { name: 'Reveal' }));
    expect(await screen.findByTestId('ext-revealed-password')).toHaveTextContent('shared-db-password');
  });

  it('shows pending-save banner with prefilled Quick Save and lets user disable save badge or manage excluded domains', async () => {
    let savePromptEnabled = true;
    let neverSaveDomains = ['skip.example.test'];
    let pendingDraft: { id: string; domain: string; origin: string; username: string; password: string; expiresAt: number } | null = {
      id: 'ps_1',
      domain: 'github.com',
      origin: 'https://github.com',
      username: 'new-dana',
      password: 'new-typed-password',
      expiresAt: Date.now() + 60_000,
    };

    const { transport, sent } = makeTransport(async (msg) => {
      switch (msg.type) {
        case 'GET_STATUS':
          return {
            apiBaseUrl: 'https://vault.test/api',
            user: userProfile,
            savePromptEnabled,
            neverSaveDomains,
          };
        case 'LIST_PROJECTS':
          return [{ id: 'p1', workspaceId: 'w1', name: 'Personal', createdBy: 'u1', isPersonal: true }];
        case 'LIST_CATEGORIES':
          return [];
        case 'LIST_SECRETS':
          return [];
        case 'GET_PENDING_SAVE':
          return pendingDraft;
        case 'CREATE_SECRET':
          pendingDraft = null;
          return { id: 's-saved', projectId: msg.input.projectId, title: msg.input.title, domain: msg.input.domain, username: msg.input.username, version: 1 };
        case 'SET_SAVE_PROMPT_SETTINGS':
          if (msg.enabled !== undefined) savePromptEnabled = msg.enabled;
          if (msg.removeNeverDomain) neverSaveDomains = neverSaveDomains.filter((d) => d !== msg.removeNeverDomain);
          return {
            apiBaseUrl: 'https://vault.test/api',
            user: userProfile,
            savePromptEnabled,
            neverSaveDomains,
          };
        default:
          return null;
      }
    }, { tabId: 42, url: 'https://github.com', hostname: 'github.com' });

    const user = userEvent.setup();
    render(<PopupApp transport={transport} />);

    // Returning focus between pointer down and up must not replace the clicked button.
    expect(await screen.findByText(/Save new login for/i)).toBeInTheDocument();
    const saveButton = screen.getByRole('button', { name: 'Save…' });
    const projectReads = sent.filter((msg) => msg.type === 'LIST_PROJECTS').length;
    await user.pointer({ target: saveButton, keys: '[MouseLeft>]' });
    await act(async () => { window.dispatchEvent(new Event('focus')); });
    expect(screen.getByRole('button', { name: 'Save…' })).toBe(saveButton);
    expect(sent.filter((msg) => msg.type === 'LIST_PROJECTS')).toHaveLength(projectReads);
    await user.pointer({ target: saveButton, keys: '[/MouseLeft]' });
    expect(screen.getByLabelText('Username')).toHaveValue('new-dana');
    expect(screen.getByLabelText('Password')).toHaveValue('new-typed-password');
    await user.click(screen.getByRole('button', { name: 'Save secret' }));

    expect(await screen.findByTestId('ext-secret-s-saved')).toBeInTheDocument();
    expect(sent).toContainEqual(expect.objectContaining({
      type: 'CREATE_SECRET',
      pendingSaveId: 'ps_1',
      pendingSaveTabId: 42,
      pendingSaveOrigin: 'https://github.com',
    }));

    // Security settings let user disable the badge 100% and remove excluded domains.
    await user.click(screen.getByRole('button', { name: 'Security' }));
    const checkbox = await screen.findByRole('checkbox', { name: /Show .* badge on icon/i });
    expect(checkbox).toBeChecked();
    await user.click(checkbox);
    expect(sent).toContainEqual({ type: 'SET_SAVE_PROMPT_SETTINGS', enabled: false });
    expect(checkbox).not.toBeChecked();

    expect(screen.getByText('skip.example.test')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    expect(sent).toContainEqual({ type: 'SET_SAVE_PROMPT_SETTINGS', removeNeverDomain: 'skip.example.test' });
    expect(screen.queryByText('skip.example.test')).not.toBeInTheDocument();
  }, 15_000);
});
