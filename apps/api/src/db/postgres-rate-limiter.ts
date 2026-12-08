import type { Pool } from 'pg';
import { RateLimiter } from '../services/rate-limiter.js';
import { PostgresRateLimitStore } from './postgres-rate-limit-store.js';

export class PostgresRateLimiter extends RateLimiter {
  constructor(pool: Pool) { super(new PostgresRateLimitStore(pool)); }
}
