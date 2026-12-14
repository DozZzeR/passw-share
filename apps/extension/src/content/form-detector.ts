export interface FormTarget {
  passwordInput: HTMLInputElement;
  usernameInput: HTMLInputElement | null;
  form: HTMLFormElement | null;
}

export type LoginAnchorMode = 'login_pair' | 'password_only' | 'username_only';

export interface LoginAnchor {
  anchorInput: HTMLInputElement;
  mode: LoginAnchorMode;
  usernameInput: HTMLInputElement | null;
  passwordInput: HTMLInputElement | null;
  form: HTMLFormElement | null;
}

export interface SubmitCredentials {
  passwordInput: HTMLInputElement;
  username: string;
  password: string;
}

const usernameTypes = new Set(['text', 'email', 'tel', '']);
const otpHintPattern = /(?:^|[^a-z0-9])(?:otp|totp|2fa|mfa|pin|one[-_ ]?time|verification[-_ ]?code)(?:$|[^a-z0-9])/i;
const newPasswordHintPattern = /(?:new|confirm|repeat|retype|verify|create|register|signup)[-_ ]?(?:pass|pwd)|(?:pass|pwd)[-_ ]?(?:confirm|repeat|new|2)/i;
const loginUsernameHintPattern = /(?:user|login|email|account|identifier|handle)/i;

function inputHints(input: HTMLInputElement): string {
  return [
    input.name,
    input.id,
    input.getAttribute('aria-label') ?? '',
    input.placeholder,
  ].join(' ');
}

function inputScope(input: HTMLInputElement): ParentNode | null {
  return input.form ?? input.closest('div, section, main') ?? input.parentElement;
}

export function isFillableInput(input: HTMLInputElement): boolean {
  if (!input.isConnected || input.disabled || input.readOnly || input.hidden) return false;
  let node: HTMLElement | null = input;
  while (node) {
    if (node.hidden || node.getAttribute('aria-hidden') === 'true') return false;
    if (typeof getComputedStyle === 'function') {
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
    }
    node = node.parentElement;
  }
  return true;
}

export function isOtpField(input: HTMLInputElement): boolean {
  const ac = (input.getAttribute('autocomplete') ?? '').trim().toLowerCase();
  if (ac === 'one-time-code') return true;
  if (input.inputMode === 'numeric' && input.maxLength > 0 && input.maxLength <= 8) return true;
  return otpHintPattern.test(inputHints(input));
}

export function isNewPasswordField(
  input: HTMLInputElement,
  scopePasswords: readonly HTMLInputElement[] = [],
): boolean {
  const ac = (input.getAttribute('autocomplete') ?? '').trim().toLowerCase();
  if (ac.includes('current-password')) return false;
  if (ac.includes('new-password')) return true;
  if (newPasswordHintPattern.test(inputHints(input))) return true;
  if (scopePasswords.length >= 2) return true;
  return false;
}

export function findPasswordInputs(root: ParentNode = document): HTMLInputElement[] {
  return [...root.querySelectorAll<HTMLInputElement>('input[type="password"]')].filter(isFillableInput);
}

export function getScopePasswords(passwordInput: HTMLInputElement): HTMLInputElement[] {
  const scope = inputScope(passwordInput);
  return scope ? findPasswordInputs(scope).filter((input) => !isOtpField(input)) : [passwordInput];
}

export function findUsernameInput(
  passwordInput: HTMLInputElement,
  excludePasswords?: WeakSet<HTMLInputElement>,
): HTMLInputElement | null {
  const scope = inputScope(passwordInput);
  if (!scope) return null;
  const inputs = [...scope.querySelectorAll<HTMLInputElement>('input')];
  const pwdIndex = inputs.indexOf(passwordInput);
  if (pwdIndex <= 0) return null;

  for (let i = pwdIndex - 1; i >= 0; i -= 1) {
    const candidate = inputs[i];
    if (!candidate || !isFillableInput(candidate) || isOtpField(candidate)) continue;
    if (excludePasswords?.has(candidate)) continue;
    const ac = (candidate.getAttribute('autocomplete') ?? '').trim().toLowerCase();
    if (ac.includes('password')) continue;
    const type = (candidate.getAttribute('type') ?? 'text').toLowerCase();
    if (usernameTypes.has(type)) return candidate;
  }
  return null;
}

/**
 * Discovers login anchor inputs without attaching anything to `new-password` / confirmation fields:
 * - Standard login forms anchor strictly on the username/email field (leaving the password field & eye toggle untouched).
 * - Password-only login steps (no username field, not `new-password`) anchor on the password field.
 * - Standalone username/email steps (2-step login) anchor on the username/email field.
 */
export function findLoginAnchors(root: ParentNode = document): LoginAnchor[] {
  const anchors: LoginAnchor[] = [];
  const usedAnchors = new Set<HTMLInputElement>();
  const scopesWithPasswords = new Set<ParentNode>();
  const passwords = findPasswordInputs(root).filter((input) => !isOtpField(input));

  const byScope = new Map<ParentNode, HTMLInputElement[]>();
  for (const pwd of passwords) {
    const scope = inputScope(pwd);
    if (!scope) continue;
    scopesWithPasswords.add(scope);
    const list = byScope.get(scope) ?? [];
    list.push(pwd);
    byScope.set(scope, list);
  }

  for (const pwd of passwords) {
    const scope = inputScope(pwd);
    const siblings = scope ? (byScope.get(scope) ?? [pwd]) : [pwd];
    if (isNewPasswordField(pwd, siblings)) continue;

    const usernameInput = findUsernameInput(pwd);
    if (usernameInput && !usedAnchors.has(usernameInput)) {
      usedAnchors.add(usernameInput);
      anchors.push({
        anchorInput: usernameInput,
        mode: 'login_pair',
        usernameInput,
        passwordInput: pwd,
        form: pwd.form,
      });
    } else if (!usernameInput && !usedAnchors.has(pwd)) {
      usedAnchors.add(pwd);
      anchors.push({
        anchorInput: pwd,
        mode: 'password_only',
        usernameInput: null,
        passwordInput: pwd,
        form: pwd.form,
      });
    }
  }

  // Detect standalone username/email fields on Step 1 of 2-step login forms (no password fields in scope).
  const allInputs = [...root.querySelectorAll<HTMLInputElement>('input')];
  for (const input of allInputs) {
    if (usedAnchors.has(input) || !isFillableInput(input) || isOtpField(input)) continue;
    const type = (input.getAttribute('type') ?? 'text').toLowerCase();
    if (!usernameTypes.has(type)) continue;
    const scope = inputScope(input);
    if (scope && scopesWithPasswords.has(scope)) continue;
    const ac = (input.getAttribute('autocomplete') ?? '').trim().toLowerCase();
    const looksLikeLogin =
      ac.includes('username') ||
      type === 'email' ||
      loginUsernameHintPattern.test(inputHints(input));
    if (!looksLikeLogin) continue;
    usedAnchors.add(input);
    anchors.push({
      anchorInput: input,
      mode: 'username_only',
      usernameInput: input,
      passwordInput: null,
      form: input.form,
    });
  }

  return anchors;
}

/**
 * Extracts credentials from a submitted form, tracking inputs that were previously `type="password"`
 * (so toggling the site's show-password eye icon before submit still captures the credential).
 * On change-password forms, prefers the new-password field over the current-password field.
 */
export function findSubmitCredentials(
  form: HTMLFormElement,
  seenPasswordInputs: WeakSet<HTMLInputElement>,
): SubmitCredentials | null {
  const candidates = [...form.querySelectorAll<HTMLInputElement>('input')].filter((input) => {
    if (!isFillableInput(input) || isOtpField(input) || input.value.length === 0) return false;
    return input.type.toLowerCase() === 'password' || seenPasswordInputs.has(input);
  });
  if (candidates.length === 0) return null;

  let chosen = candidates[0]!;
  if (candidates.length > 1) {
    const explicitNew = candidates.find((input) =>
      (input.getAttribute('autocomplete') ?? '').toLowerCase().includes('new-password'),
    );
    const nonCurrent = candidates.filter((input) =>
      !(input.getAttribute('autocomplete') ?? '').toLowerCase().includes('current-password'),
    );
    chosen = explicitNew ?? nonCurrent[nonCurrent.length - 1] ?? candidates[candidates.length - 1]!;
  }

  const usernameInput = findUsernameInput(chosen, seenPasswordInputs);
  return {
    passwordInput: chosen,
    username: usernameInput?.value.trim() ?? '',
    password: chosen.value,
  };
}

export function captureFormTarget(
  passwordInput: HTMLInputElement,
  preferredUsername?: HTMLInputElement | null,
): FormTarget {
  return {
    passwordInput,
    usernameInput: preferredUsername ?? findUsernameInput(passwordInput),
    form: passwordInput.form,
  };
}

/**
 * Re-verifies DOM identity right before writing a revealed password, defending against a page
 * swapping, hiding, or reparenting form fields while REVEAL_FOR_FILL is in flight.
 */
function isSafeActionUrl(raw: string, current: URL, baseUri: string): boolean {
  try {
    const resolved = new URL(raw, baseUri);
    if (resolved.origin !== current.origin) return false;
    if (current.protocol === 'https:' && resolved.protocol !== 'https:') return false;
    return true;
  } catch {
    return false;
  }
}

function isSafeFormAction(form: HTMLFormElement | null): boolean {
  if (!form) return true;
  const doc = form.ownerDocument;
  const pageUrl = doc?.location?.href;
  if (!pageUrl || pageUrl === 'about:blank') return true;
  let current: URL;
  try {
    current = new URL(pageUrl);
  } catch {
    return false;
  }
  const baseUri = doc.baseURI || pageUrl;
  const rawAction = form.getAttribute('action');
  if (rawAction !== null && !isSafeActionUrl(rawAction.trim(), current, baseUri)) return false;
  for (const el of Array.from(form.elements)) {
    const rawFormAction = el.getAttribute('formaction');
    if (rawFormAction !== null && !isSafeActionUrl(rawFormAction.trim(), current, baseUri)) return false;
  }
  return true;
}

export function verifyFormTarget(target: FormTarget): boolean {
  const { passwordInput, usernameInput, form } = target;
  if (!isFillableInput(passwordInput)) return false;
  if (passwordInput.type.toLowerCase() !== 'password') return false;
  if (passwordInput.form !== form) return false;
  if (!isSafeFormAction(form)) return false;
  if (usernameInput && (!isFillableInput(usernameInput) || usernameInput.form !== form)) {
    return false;
  }
  return true;
}

export function verifyUsernameTarget(usernameInput: HTMLInputElement, form: HTMLFormElement | null): boolean {
  return isFillableInput(usernameInput) && usernameInput.form === form;
}

/** Writes to an input using the native setter and fires input/change so SPA frameworks react. */
export function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value');
  if (descriptor?.set) descriptor.set.call(input, value);
  else input.value = value;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
}
