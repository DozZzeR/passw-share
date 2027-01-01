import { formatWait } from '../../../../shared/wait.mjs';
import { ApiError } from '../api/client';

export type ErrorKind = 'conflict' | 'rate_limited' | 'unauthorized' | 'forbidden' | 'invalid' | 'not_found' | 'generic';

export interface UiError {
  kind: ErrorKind;
  message: string;
  retryAfterSeconds?: number;
  /** Field path → message, from `400 INVALID_INPUT.issues` (paths only; values are never echoed). */
  fieldErrors: Record<string, string>;
}

const conflictMessages: Record<string, string> = {
  VERSION_CONFLICT: 'This secret was changed by someone else. Reload to get the latest version, then retry.',
  DUPLICATE_EMAIL: 'A user with this email already exists.',
};

const issueMessages: Record<string, string> = {
  too_small: 'Value is too short or missing.',
  too_big: 'Value is too long.',
  invalid_string: 'Invalid format.',
  invalid_format: 'Invalid format.',
  invalid_type: 'This field is required.',
  invalid_enum_value: 'Unsupported value.',
  invalid_value: 'Unsupported value.',
  unrecognized_keys: 'Unexpected field.',
};

/** Maps any thrown value to a user-facing message. Raw server bodies and stack traces never reach the UI. */
export function describeError(error: unknown): UiError {
  if (!(error instanceof ApiError)) {
    return { kind: 'generic', message: 'Something went wrong. Please try again.', fieldErrors: {} };
  }
  const fieldErrors = Object.fromEntries(
    (error.issues ?? []).map(({ path, code }) => [path, issueMessages[code] ?? 'Invalid value.']),
  );
  if (error.code === 'TOTP_REQUIRED') {
    return { kind: 'invalid', message: 'Enter the code from your authenticator app.', fieldErrors };
  }
  if (error.code === 'TOTP_INVALID') {
    return { kind: 'invalid', message: 'That code is wrong or already used. Wait for the next one and retry.', fieldErrors };
  }
  switch (error.status) {
    case 400:
      return { kind: 'invalid', message: 'Some fields are invalid. Check the highlighted inputs.', fieldErrors };
    case 401:
      return { kind: 'unauthorized', message: 'Invalid credentials or your session has expired.', fieldErrors };
    case 403:
      return { kind: 'forbidden', message: 'You do not have permission to do this.', fieldErrors };
    case 404:
      return { kind: 'not_found', message: 'The item no longer exists or is not visible to you.', fieldErrors };
    case 409:
      return {
        kind: 'conflict',
        message: conflictMessages[error.code] ?? 'The data changed on the server. Reload and try again.',
        fieldErrors,
      };
    case 429: {
      const wait = error.retryAfterSeconds;
      const message = wait === undefined
        ? 'Too many requests. Please wait and try again.'
        : `Too many requests. Retry in ${formatWait(wait)}.`;
      return { kind: 'rate_limited', message, retryAfterSeconds: wait, fieldErrors };
    }
    case 0:
      return { kind: 'generic', message: 'Network error. Check your connection.', fieldErrors };
    default:
      return { kind: 'generic', message: 'The server could not complete the request.', fieldErrors };
  }
}

/** Removes empty strings / undefined so strict API schemas never see `""` or `null` for optional fields. */
export function compact<T extends Record<string, unknown>>(input: T): T {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined && value !== null && value !== ''),
  ) as T;
}
