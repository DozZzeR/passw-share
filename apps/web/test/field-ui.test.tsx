// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from '../src/shared/ui/Button';
import { Field } from '../src/shared/ui/Field';

function PasswordHarness() {
  const [value, setValue] = useState('');
  return (
    <form aria-label="harness" onSubmit={(event) => event.preventDefault()}>
      <Field label="Password" type="password" value={value} onValueChange={setValue} />
      <Button onClick={() => setValue('')}>Reset</Button>
    </form>
  );
}

describe('Field input group', () => {
  it('toggles password visibility in its own segment and re-hides once the value is cleared', async () => {
    const user = userEvent.setup();
    render(<PasswordHarness />);
    const input = screen.getByLabelText('Password');
    expect(input).toHaveAttribute('type', 'password');

    await user.type(input, 'hunter22');
    const toggle = screen.getByRole('button', { name: 'Show password' });
    // The toggle is a sibling segment of the input, not an overlay inside it.
    expect(toggle.parentElement).toBe(input.parentElement);
    expect(toggle).toHaveAttribute('aria-controls', input.id);

    await user.click(toggle);
    expect(input).toHaveAttribute('type', 'text');
    expect(screen.getByRole('button', { name: 'Hide password' })).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'Reset' }));
    expect(input).toHaveAttribute('type', 'password');
  });

  it('renders a trailing action without stealing Enter-to-submit from the input', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((event: { preventDefault: () => void }) => event.preventDefault());
    render(
      <form aria-label="filter" onSubmit={onSubmit}>
        <Field label="Domain filter" value="example.com" onValueChange={() => undefined}
          action={<Button type="submit">Apply</Button>} />
      </form>,
    );
    await user.type(screen.getByLabelText('Domain filter'), '{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('button', { name: /show/i })).not.toBeInTheDocument();
  });
});
