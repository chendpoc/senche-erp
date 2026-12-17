import { httpHeader } from '@senche/constants';
import { Global, Inject, Injectable, Module } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AuthError } from '@senche/database/auth';
import { transaction } from '@senche/database/database';
import { assertDatabaseWorkspace } from '@senche/database/workspace';
import { databaseFailure, sharedRpc } from '@senche/database/shared-rpc';
import { validatePrincipal, type AuthRequest } from './auth.guard.js';
import type { Runtime } from './runtime.js';
import { writeFingerprint } from './store.js';

@Injectable()
export class StageTwoService {
  constructor(@Inject('SENCHE_RUNTIME') private readonly rt: Runtime) {}
  async run(
    req: AuthRequest,
    operation: string,
    input: Record<string, unknown>,
    attemptKey?: string,
    intent: unknown = input,
  ) {
    const read =
      req.method === 'GET' ||
      [
        'excel.books.get',
        'excel.books.list',
        'excel.books.download',
        'excel.books.ledger',
        'excel.books.export',
      ].includes(operation) ||
      operation === 'excel.templateContext' ||
      operation === 'excel.workflow.options';
    const key = read ? null : (attemptKey ?? req.get(httpHeader.idempotencyKey));
    if (!read && (!key || !/^[A-Za-z0-9._:-]{1,128}$/.test(key)))
      throw new AuthError('INVALID_IDEMPOTENCY_KEY', '请提供有效的幂等键', 400);
    const payload = {
      workspace: this.rt.workspace,
      access_hash: createHash('sha256').update(req.auth.accessToken).digest('hex'),
      client: req.auth.client,
      operation,
      input,
      request_key: key ?? null,
      fingerprint: read ? null : writeFingerprint(intent, this.rt.phoneSecret),
    };
    if (this.rt.shared) {
      const reply = await sharedRpc(
        'senche_material_v1',
        payload,
        this.rt.shared.apiKey,
        this.rt.shared.request,
      );
      if (!reply.ok) throw new AuthError(reply.code, reply.message, reply.status);
      return { ok: true, data: reply.body };
    }
    try {
      const data = await transaction(this.rt.pool, async (tx) => {
        await assertDatabaseWorkspace(tx, this.rt.workspace);
        const actor = await validatePrincipal(tx, req);
        const result = await tx.query('SELECT stage_material_v1($1,$2,$3,$4,$5,$6,$7) AS data', [
          this.rt.workspace,
          actor.userId,
          req.auth.client,
          operation,
          input,
          key,
          payload.fingerprint,
        ]);
        return result.rows[0].data;
      });
      return { ok: true, data };
    } catch (error) {
      if (
        error instanceof Error &&
        'code' in error &&
        typeof error.code === 'string' &&
        !(error instanceof AuthError)
      ) {
        const mapped = databaseFailure(error.code, error.message);
        throw new AuthError(mapped.code, mapped.message, mapped.status);
      }
      throw error;
    }
  }
}
@Global()
@Module({ providers: [StageTwoService], exports: [StageTwoService] })
export class StageTwoModule {}
