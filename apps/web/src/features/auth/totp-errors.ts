import { ApiError } from '../../shared/api/client';

export const isTotpError = (error: unknown, code: 'TOTP_REQUIRED' | 'TOTP_INVALID') =>
  error instanceof ApiError && error.code === code;
