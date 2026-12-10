import { Injectable } from '@nestjs/common';
import type { TransactionContext } from '@senche/warehouse/postgres/database';
import {
  accessibleSampleIds,
  assertSampleAccess,
  listAccessibleSamples,
  resolveDataScope,
} from '@senche/warehouse/postgres/rbac-access';
import { validatePrincipal, type AuthRequest } from './auth.guard.js';

// Bind a verified actor and operation to the active transaction. Callers receive
// query methods that constrain rows in PostgreSQL before serialization.
@Injectable()
export class DataScopeProvider {
  async forRequest(tx: TransactionContext, request: AuthRequest, permission: string) {
    const actor = await validatePrincipal(tx, request);
    const scope = await resolveDataScope(tx, actor, permission);
    return {
      actor,
      ...scope,
      ids: (candidateIds?: string[]) => accessibleSampleIds(tx, actor, permission, candidateIds),
      list: (query?: { ids?: string[]; page?: number; pageSize?: number }) =>
        listAccessibleSamples(tx, actor, permission, query),
      assert: (id: string, lock: 'share' | 'update' = 'share') =>
        assertSampleAccess(tx, actor, permission, id, lock),
    };
  }
}
