import { errorCode } from '@senche/constants';
import { AuthError } from '@senche/warehouse/postgres/auth';
import type { TransactionContext } from '@senche/warehouse/postgres/database';

export { idempotentWrite, writeFingerprint } from '@senche/warehouse/postgres/stage-write';

export async function consumeBridgeJti(
  tx: TransactionContext,
  jti: string,
  iat: number,
  exp: number,
) {
  const unauthorized = () => new AuthError(errorCode.unauthorized, '微信凭证无效或已使用', 401);
  if (
    !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(jti) ||
    !Number.isSafeInteger(iat) ||
    !Number.isSafeInteger(exp) ||
    exp !== iat + 60
  )
    throw unauthorized();
  // Serialize the choice of receipt table with installing a gateway migration.
  await tx.query('SELECT pg_advisory_xact_lock_shared(812234091)');
  const {
    rows: [registry],
  } = await tx.query<{ shared: boolean }>(
    "SELECT to_regclass('senche.wx_bridge_receipt') IS NOT NULL AS shared",
  );
  const table = registry.shared ? 'senche.wx_bridge_receipt' : 'senche.sys_bridge_jti';
  await tx.query(`DELETE FROM ${table} WHERE ctid IN (SELECT ctid FROM ${table}
    WHERE expires_at <= clock_timestamp() ORDER BY expires_at LIMIT 32 FOR UPDATE SKIP LOCKED)`);
  const { rowCount } = await tx.query(
    `INSERT INTO ${table}(jti,expires_at)
    SELECT $1,to_timestamp($3) WHERE to_timestamp($2)<=clock_timestamp() AND to_timestamp($3)>clock_timestamp()
    ON CONFLICT(jti) DO NOTHING`,
    [jti, iat, exp],
  );
  if (!rowCount) throw unauthorized();
  // A conflicting, uncommitted insert may have rolled back after the SELECT
  // evaluated the lifetime. Check wall time again before accepting its successor.
  const {
    rows: [receipt],
  } = await tx.query<{ valid: boolean }>('SELECT to_timestamp($1)>clock_timestamp() AS valid', [
    exp,
  ]);
  if (!receipt.valid) throw unauthorized();
}
