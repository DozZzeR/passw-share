import type { EncryptedEnvelope, Id } from '@passw-share/core';
import type { Pool } from 'pg';
import type { TotpRecord, TotpStore } from '../services/totp-store.js';

interface TotpRow {
  user_id: string;
  ciphertext: Buffer;
  iv: Buffer;
  auth_tag: Buffer;
  wrapped_dek: Buffer;
  dek_iv: Buffer;
  dek_auth_tag: Buffer;
  kek_version: number;
  enabled_at: string | null;
  last_step: string;
  recovery_hashes: string[];
}

const toRecord = (row: TotpRow): TotpRecord => ({
  userId: row.user_id,
  envelope: {
    ciphertext: row.ciphertext, iv: row.iv, authTag: row.auth_tag, wrappedDek: row.wrapped_dek,
    dekIv: row.dek_iv, dekAuthTag: row.dek_auth_tag, kekVersion: row.kek_version,
  },
  ...(row.enabled_at === null ? {} : { enabledAt: Number(row.enabled_at) }),
  lastStep: Number(row.last_step),
  recoveryHashes: row.recovery_hashes,
});

const envelopeValues = (e: EncryptedEnvelope) =>
  [e.ciphertext, e.iv, e.authTag, e.wrappedDek, e.dekIv, e.dekAuthTag, e.kekVersion];

export class PostgresTotpStore implements TotpStore {
  constructor(private readonly pool: Pool) {}

  async get(userId: Id): Promise<TotpRecord | null> {
    const result = await this.pool.query<TotpRow>('SELECT * FROM user_totp WHERE user_id = $1', [userId]);
    return result.rows[0] ? toRecord(result.rows[0]) : null;
  }

  async list(): Promise<TotpRecord[]> {
    const result = await this.pool.query<TotpRow>('SELECT * FROM user_totp ORDER BY user_id');
    return result.rows.map(toRecord);
  }

  async savePending(userId: Id, envelope: EncryptedEnvelope): Promise<boolean> {
    const result = await this.pool.query(`
      INSERT INTO user_totp (user_id, ciphertext, iv, auth_tag, wrapped_dek, dek_iv, dek_auth_tag, kek_version)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
      ON CONFLICT (user_id) DO UPDATE SET
        ciphertext = EXCLUDED.ciphertext, iv = EXCLUDED.iv, auth_tag = EXCLUDED.auth_tag,
        wrapped_dek = EXCLUDED.wrapped_dek, dek_iv = EXCLUDED.dek_iv, dek_auth_tag = EXCLUDED.dek_auth_tag,
        kek_version = EXCLUDED.kek_version, last_step = 0, recovery_hashes = '{}'
      WHERE user_totp.enabled_at IS NULL
    `, [userId, ...envelopeValues(envelope)]);
    return result.rowCount === 1;
  }

  async enable(userId: Id, envelope: EncryptedEnvelope, step: number, recoveryHashes: readonly string[], nowMs: number): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE user_totp SET enabled_at = $3, last_step = $4, recovery_hashes = $5
       WHERE user_id = $1 AND ciphertext = $2 AND enabled_at IS NULL`,
      [userId, envelope.ciphertext, nowMs, step, [...recoveryHashes]],
    );
    return result.rowCount === 1;
  }

  async useStep(userId: Id, step: number): Promise<boolean> {
    const result = await this.pool.query(
      'UPDATE user_totp SET last_step = $2 WHERE user_id = $1 AND last_step < $2', [userId, step],
    );
    return result.rowCount === 1;
  }

  async useRecoveryCode(userId: Id, hash: string): Promise<number | null> {
    const result = await this.pool.query<{ remaining: number }>(
      `UPDATE user_totp SET recovery_hashes = array_remove(recovery_hashes, $2)
       WHERE user_id = $1 AND $2 = ANY(recovery_hashes) RETURNING cardinality(recovery_hashes) AS remaining`,
      [userId, hash],
    );
    return result.rows[0]?.remaining ?? null;
  }

  async replaceEnvelope(userId: Id, expected: EncryptedEnvelope, next: EncryptedEnvelope): Promise<boolean> {
    const result = await this.pool.query(
      `UPDATE user_totp SET ciphertext = $3, iv = $4, auth_tag = $5, wrapped_dek = $6, dek_iv = $7,
         dek_auth_tag = $8, kek_version = $9 WHERE user_id = $1 AND ciphertext = $2`,
      [userId, expected.ciphertext, ...envelopeValues(next)],
    );
    return result.rowCount === 1;
  }

  async delete(userId: Id): Promise<void> {
    await this.pool.query('DELETE FROM user_totp WHERE user_id = $1', [userId]);
  }
}
