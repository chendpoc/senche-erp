import { errorCode } from '@senche/constants';
import { createHash, createHmac } from 'node:crypto';
import { AuthError } from '@senche/warehouse/postgres/auth';
import type { TransactionContext } from '@senche/warehouse/postgres/database';

type ReceiptScope = {
  workspace: string;
  actor: string;
  operation: string;
  key: string | undefined;
  input: unknown;
  fingerprintSecret?: string;
};

function canonical(value: unknown): string {
  if (
    value === null ||
    typeof value === 'string' ||
    typeof value === 'boolean' ||
    (typeof value === 'number' && Number.isFinite(value))
  )
    return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    const object = value as Record<string, unknown>;
    return (
      '{' +
      Object.keys(object)
        .sort()
        .map((k) => JSON.stringify(k) + ':' + canonical(object[k]))
        .join(',') +
      '}'
    );
  }
  throw new AuthError('INVALID_INPUT', '请求内容必须是 JSON', 400);
}

export function writeFingerprint(input: unknown, secret?: string): string {
  const hash = secret ? createHmac('sha256', secret) : createHash('sha256');
  return hash.update(canonical(input)).digest('hex');
}

// Authorize the actor and scope in this transaction before entering this function,
// including on replay. Only persist a response already scoped for this principal.
export async function idempotentWrite<T>(
  tx: TransactionContext,
  scope: ReceiptScope,
  run: () => Promise<T>,
): Promise<T> {
  if (typeof scope.key !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(scope.key))
    throw new AuthError('INVALID_IDEMPOTENCY_KEY', '请提供有效的 X-Idempotency-Key', 400);
  const digest = writeFingerprint(scope.input, scope.fingerprintSecret);
  const key = [scope.workspace, scope.actor, scope.operation, scope.key];

  // Bound opportunistic garbage collection and avoid waiting behind other writers.
  await tx.query(`DELETE FROM sys_idempotency_key WHERE ctid IN (
    SELECT ctid FROM sys_idempotency_key WHERE expires_at <= clock_timestamp()
    ORDER BY expires_at LIMIT 32 FOR UPDATE SKIP LOCKED)`);
  const claimed = await tx.query(
    `INSERT INTO sys_idempotency_key
    (workspace_id,actor_id,operation,request_key,payload_digest,expires_at)
    VALUES($1,$2,$3,$4,$5,clock_timestamp()+interval '24 hours')
    ON CONFLICT(workspace_id,actor_id,operation,request_key) DO UPDATE
    SET payload_digest=EXCLUDED.payload_digest,response=NULL,expires_at=EXCLUDED.expires_at
    WHERE sys_idempotency_key.expires_at <= clock_timestamp() RETURNING 1`,
    [...key, digest],
  );
  if (!claimed.rowCount) {
    const {
      rows: [prior],
    } = await tx.query<{ payload_digest: string; response: T }>(
      `SELECT payload_digest,response
      FROM sys_idempotency_key WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND request_key=$4`,
      key,
    );
    if (!prior || prior.payload_digest !== digest)
      throw new AuthError('IDEMPOTENCY_CONFLICT', '同一请求编号的内容已变化', 409);
    return prior.response;
  }
  const result = await run();
  const encoded = JSON.stringify(result);
  if (encoded === undefined) throw new Error('Invalid idempotent operation result');
  await tx.query(
    `UPDATE sys_idempotency_key SET response=$5::jsonb
    WHERE workspace_id=$1 AND actor_id=$2 AND operation=$3 AND request_key=$4`,
    [...key, encoded],
  );
  return result;
}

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
