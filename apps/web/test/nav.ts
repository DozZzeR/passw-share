import { fireEvent, screen, waitFor, within } from '@testing-library/react';

/** Opens an entry from the secret list and returns its card in the detail panel. */
export async function openSecret(id: string): Promise<HTMLElement> {
  // The list may re-render (personal folders arrive later): click whatever row is current until the card shows.
  return waitFor(() => {
    const card = screen.queryByTestId(`secret-card-${id}`);
    if (card) return card;
    fireEvent.click(within(screen.getByTestId(`secret-${id}`)).getByRole('button', { name: /^Open / }));
    return screen.getByTestId(`secret-card-${id}`);
  });
}

/** A link in the sidebar, e.g. "All secrets", a vault's name, or "Audit log". */
export const navLink = (name: string) =>
  within(screen.getByRole('navigation', { name: 'Main' })).getByRole('link', { name });

/** A vault page tab: Secrets, Members, Access or Settings. */
export const vaultTab = (name: string) =>
  within(screen.getByRole('navigation', { name: 'Project sections' })).getByRole('link', { name });
