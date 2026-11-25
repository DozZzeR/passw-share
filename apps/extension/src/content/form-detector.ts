export interface FormTarget {
  passwordInput: HTMLInputElement;
  usernameInput: HTMLInputElement | null;
  form: HTMLFormElement | null;
}

const usernameTypes = new Set(['text', 'email', 'tel', '']);

export function isFillableInput(input: HTMLInputElement): boolean {
  if (!input.isConnected || input.disabled || input.readOnly || input.hidden) return false;
  if (input.getAttribute('aria-hidden') === 'true') return false;
  if (typeof getComputedStyle === 'function') {
    const style = getComputedStyle(input);
    if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
  }
  return true;
}

export function findPasswordInputs(root: ParentNode = document): HTMLInputElement[] {
  return [...root.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(isFillableInput);
}

export function findUsernameInput(passwordInput: HTMLInputElement): HTMLInputElement | null {
  const scope: ParentNode | null = passwordInput.form ?? passwordInput.closest('div, section, main') ?? passwordInput.parentElement;
  if (!scope) return null;
  const inputs = [...scope.querySelectorAll<HTMLInputElement>('input')];
  const pwdIndex = inputs.indexOf(passwordInput);
  if (pwdIndex <= 0) return null;

  for (let i = pwdIndex - 1; i >= 0; i -= 1) {
    const candidate = inputs[i];
    if (!candidate || !isFillableInput(candidate)) continue;
    const type = (candidate.getAttribute('type') ?? 'text').toLowerCase();
    if (usernameTypes.has(type)) return candidate;
  }
  return null;
}

export function captureFormTarget(passwordInput: HTMLInputElement): FormTarget {
  return {
    passwordInput,
    usernameInput: findUsernameInput(passwordInput),
    form: passwordInput.form,
  };
}

/**
 * Re-verifies DOM identity right before writing a revealed password, defending against a page
 * swapping, hiding, or reparenting form fields while REVEAL_FOR_FILL is in flight.
 */
export function verifyFormTarget(target: FormTarget): boolean {
  const { passwordInput, usernameInput, form } = target;
  if (!isFillableInput(passwordInput)) return false;
  if (passwordInput.type.toLowerCase() !== 'password') return false;
  if (passwordInput.form !== form) return false;
  if (usernameInput && (!isFillableInput(usernameInput) || usernameInput.form !== form)) {
    return false;
  }
  return true;
}

/** Writes to an input using the native setter and fires input/change so SPA frameworks react. */
export function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  if (descriptor?.set) descriptor.set.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}
