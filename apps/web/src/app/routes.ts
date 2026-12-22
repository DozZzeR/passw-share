import type { Id } from '../shared/model/types';

export type VaultTab = 'secrets' | 'members' | 'access' | 'settings';
export type AdminSection = 'users' | 'projects' | 'groups' | 'agents' | 'audit';

export type Route =
  | { page: 'all' }
  | { page: 'my-vault' }
  | { page: 'vault'; id: Id; tab: VaultTab }
  | { page: 'clients' }
  | { page: 'password' }
  | { page: 'two-factor' }
  | { page: 'admin'; section: AdminSection }
  | { page: 'home' };

const vaultTabs: readonly VaultTab[] = ['secrets', 'members', 'access', 'settings'];
const adminSections: readonly AdminSection[] = ['users', 'projects', 'groups', 'agents', 'audit'];

export function parseRoute(path: string): Route {
  const parts = path.split('/').filter(Boolean).map((part) => decodeURIComponent(part));
  const [first, second, third] = parts;
  if (first === 'secrets' && parts.length === 1) return { page: 'all' };
  if (first === 'vault' && parts.length === 1) return { page: 'my-vault' };
  if (first === 'projects' && second) {
    const tab = (third ?? 'secrets') as VaultTab;
    return vaultTabs.includes(tab) && parts.length <= 3 ? { page: 'vault', id: second, tab } : { page: 'home' };
  }
  if (first === 'account' && second === 'clients') return { page: 'clients' };
  if (first === 'account' && second === 'password') return { page: 'password' };
  if (first === 'account' && second === 'two-factor') return { page: 'two-factor' };
  if (first === 'admin') {
    const section = (second ?? 'users') as AdminSection;
    return adminSections.includes(section) ? { page: 'admin', section } : { page: 'home' };
  }
  return { page: 'home' };
}

export const paths = {
  all: '/secrets',
  myVault: '/vault',
  vault: (id: Id, tab: VaultTab = 'secrets') =>
    `/projects/${encodeURIComponent(id)}${tab === 'secrets' ? '' : `/${tab}`}`,
  clients: '/account/clients',
  password: '/account/password',
  twoFactor: '/account/two-factor',
  admin: (section: AdminSection) => `/admin/${section}`,
} as const;
