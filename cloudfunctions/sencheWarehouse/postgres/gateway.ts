import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import type { Pool, PoolClient } from 'pg';
import { z } from 'zod';
import { createTransactionContext, transaction } from './database.mts';
import type { TransactionContext } from './database.mts';
import {
  readSampleFragments,
  readScopedFragments,
  readWarehouseFragments,
  writeWarehouseFragments,
} from './gateway-fragments.mts';
import { assertDatabaseWorkspace, bindDatabaseWorkspace } from './workspace.mts';
import { readCore, writeCore } from './snapshot-codec.mts';
import { createWorkflowStore } from './gateway-workflow.mts';
type ReleaseCatalogData = {
  releases: Record<string, unknown>;
  requests: Record<string, unknown>;
};
export { readWarehouseFragments, writeWarehouseFragments } from './gateway-fragments.mts';

type Fields = Record<string, unknown>;
const object = (value: unknown) => (value ?? {}) as Fields;
const hash = (text: string) => createHash('sha256').update(text).digest('hex');
type Scope = { sampleId: string; identity: string; webKey?: string };
import { legacyFlowProjection, startFlowInstance } from './flow-runtime.mts';
import { standardDefinitionId } from './flow-preset.mts';
export type GatewayAccess = {
  clientScope: 'web' | 'miniprogram';
  userId: string;
  identity: string;
  roleIds: string[];
  permissions: string[];
  scopeIds?: string[];
};
type Authorize = (tx: TransactionContext, lock: boolean) => Promise<GatewayAccess>;
async function snapshot(tx: TransactionContext, scope?: Scope, access?: GatewayAccess) {
  const core = await readCore(
    tx,
    scope
      ? { ...scope, extraUserIds: access ? [access.userId] : [] }
      : access?.scopeIds
        ? {
            identity: access.identity,
            sampleIds: access.scopeIds,
            extraUserIds: [access.userId],
          }
        : undefined,
  );
  const sample = scope && core.rows.biz_sample.get(scope.sampleId);
  const fragments = scope
    ? await readSampleFragments(tx, {
        ...scope,
        sample: object(sample?.extra_data),
        parcelIds: [
          object(sample?.extra_data).parcelId,
          ...Array.from(
            core.rows.biz_sample_exception.values(),
            (r) => object(object(r.service_fields).attributes).parcelId,
          ),
        ].filter((id): id is string => typeof id === 'string'),
      })
    : access?.scopeIds
      ? await readScopedFragments(tx, {
          sampleIds: access.scopeIds,
          actorId: access.userId,
          identity: access.identity,
          typeIds: Array.from(core.rows.biz_sample.values(), (s) => String(object(s.extra_data).typeId)),
          parcelIds: [
            ...Array.from(core.rows.biz_sample.values(), (s) => String(object(s.extra_data).parcelId)),
            ...Array.from(core.rows.biz_sample_exception.values(), (r) =>
              String(object(object(r.service_fields).attributes).parcelId),
            ),
          ],
        })
      : await readWarehouseFragments(tx);
  const users = object(core.payload.state).users as { id: string }[];
  const people = {
    ...object(fragments.payload.people),
    ...object(core.payload.people),
  };
  const state = {
    ...object(fragments.payload.state),
    ...object(core.payload.state),
    userId: users[0]?.id,
  };
  const payload: Fields = {
    ...fragments.payload,
    ...core.payload,
    state,
    ...(Object.keys(people).length ? { people } : {}),
  };
  return { core, fragments, payload };
}
export async function readWarehousePayload(tx: TransactionContext) {
  const result = await snapshot(tx);
  return result.fragments.rows.size ? result.payload : null;
}
const bootstrap = z.object({
  identityDigest: z.string().regex(/^[a-f0-9]{64}$/),
  phoneHmac: z.string().regex(/^[a-f0-9]{64}$/),
  maskedPhone: z.string().regex(/^\d{3}\*{4}\d{4}$/),
});
export async function provisionGatewayAdmin(
  pool: Pool,
  input: z.input<typeof bootstrap>,
  workspaceId: string,
) {
  const values = bootstrap.parse(input);
  const id = 'system-bootstrap';
  return transaction(pool, async (tx) => {
    await bindDatabaseWorkspace(tx, workspaceId);
    await tx.query('SELECT id FROM sys_user WHERE id=$1 FOR UPDATE', [id]);
    const before = await snapshot(tx);
    const identities = object(before.payload.members);
    if (before.fragments.rows.size || before.core.rows.sys_user.size) {
      if (
        identities[values.identityDigest] === id &&
        object(object(before.payload.people).phones)[id] === values.phoneHmac
      )
        return false;
      throw new Error('Warehouse already initialized');
    }
    const now = new Date().toISOString();
    const payload = {
      members: { [values.identityDigest]: id },
      createRequests: {},
      sampleQrTokens: {},
      people: {
        phones: { [id]: values.phoneHmac },
        phoneIdentities: {
          [id]: { identity: values.identityDigest, verified: false },
        },
        phoneAllowlist: {
          [values.phoneHmac]: {
            id: 'system-bootstrap',
            active: true,
            name: '仓库管理员',
            memberId: id,
            maskedPhone: values.maskedPhone,
            createdAt: now,
            updatedAt: now,
          },
        },
      },
      state: {
        version: 1.4,
        presentationMode: false,
        sensitiveLocked: false,
        sequence: 100,
        logSequence: 0,
        userId: id,
        users: [
          {
            id,
            name: '仓库管理员',
            role: 'admin',
            active: true,
            department: '样品间',
          },
        ],
        shelves: [{ id: 'shelf-a', name: 'A-01', area: '样品间', code: 'SHELF-A-01' }],
        samples: [],
        types: [],
        parcels: [],
        receipts: [],
        units: [],
        exceptions: [],
        logs: [],
        commands: {},
      },
    };
    await writeCore(tx, before.core, payload, { provisionBootstrap: true });
    await writeWarehouseFragments(tx, before.fragments, payload);
    return true;
  });
}
type RequestState = {
  client?: PoolClient;
  tx?: TransactionContext;
  before?: Awaited<ReturnType<typeof snapshot>>;
  revision?: number;
  action?: string;
  definitionId?: string;
  sampleId?: string;
  scoped?: boolean;
  authorize?: Authorize;
  access?: GatewayAccess;
  actor?: {
    identity: string;
    userId?: string;
    phone?: string;
    webKey?: string;
  };
};
const conflict = (e: unknown) =>
  ['40001', '40P01', 'CONFLICT_VERSION_MISMATCH'].includes(String(object(e).code));
export function createGateway(source: Pool | (() => Pool), workspaceId: string) {
  let pool: Pool;
  const database = () => (pool ??= typeof source === 'function' ? source() : source);
  const requests = new AsyncLocalStorage<RequestState>();
  function request() {
    const state = requests.getStore();
    if (!state) throw new Error('Missing warehouse request context');
    return state;
  }
  async function finish(state: RequestState, commit = false) {
    const client = state.client;
    state.client = undefined;
    state.tx = undefined;
    if (!client) return;
    let broken = false;
    try {
      await client.query(commit ? 'COMMIT' : 'ROLLBACK');
    } catch (error) {
      broken = true;
      throw error;
    } finally {
      client.release(broken);
    }
  }
  async function run<T>(operation: () => Promise<T>) {
    const state: RequestState = {};
    return requests.run(state, async () => {
      try {
        return await operation();
      } finally {
        await finish(state);
      }
    });
  }
  async function readWarehouse(action?: string, args: unknown[] = [], identity?: string, webKey?: string) {
    const sampleId = action === 'saveSample' || action === 'editSampleTransport' ? args[1] : args[0];
    const bounded =
      typeof sampleId === 'string' &&
      sampleId.length > 0 &&
      (identity || webKey) &&
      ['getSample', 'getOrCreateSampleQr', 'saveSample'].includes(action ?? '');
    const state = request();
    await finish(state);
    state.action = action;
    state.definitionId =
      action === 'saveSample' && typeof object(args[0]).workflowDefinitionId === 'string'
        ? String(object(args[0]).workflowDefinitionId)
        : undefined;
    state.sampleId =
      typeof sampleId === 'string'
        ? sampleId
        : typeof object(args[0]).sampleId === 'string'
          ? (object(args[0]).sampleId as string)
          : undefined;
    state.scoped = false;
    state.actor = undefined;
    const client = await database().connect();
    state.client = client;
    // The QR command's complete read set is locked by guardActor plus its target sample.
    // Other warehouse commands evaluate cross-aggregate predicates under serializable isolation.
    await client.query(
      bounded ? 'BEGIN ISOLATION LEVEL REPEATABLE READ' : 'BEGIN ISOLATION LEVEL SERIALIZABLE',
    );
    await client.query('SET LOCAL search_path TO senche, pg_catalog');
    state.tx = createTransactionContext(client);
    await assertDatabaseWorkspace(state.tx, workspaceId);
    state.access = state.authorize ? await state.authorize(state.tx, false) : undefined;
    if (state.access) identity = state.access.identity;
    if (!state.access && webKey && bounded) {
      const token = await client.query(
        'SELECT body FROM gateway_warehouse_fragment WHERE path=$1 AND entry=$2',
        [JSON.stringify(['root', 'webAccess']), '/' + webKey],
      );
      identity = String(token.rows[0]?.body.identity ?? '');
    }
    const before = bounded
      ? await snapshot(
          state.tx,
          { sampleId: sampleId as string, identity: identity ?? '', webKey },
          state.access,
        )
      : await snapshot(state.tx, undefined, state.access);
    const sample = typeof sampleId === 'string' ? before.core.rows.biz_sample.get(sampleId) : undefined;
    const fields = object(args[0]);
    const original = object(sample?.extra_data);
    const transportChanged =
      action === 'saveSample' &&
      (('carrier' in fields && fields.carrier !== original.carrier) ||
        ('trackingNo' in fields && fields.trackingNo !== original.trackingNo));
    if (bounded && transportChanged) {
      // A new waybill can create/reuse a parcel outside the current sample; repeat under
      // serializable isolation for that cross-sample lookup and number allocation.
      await finish(state);
      return readWarehouse('editSampleTransport', args, identity, webKey);
    }
    state.scoped = Boolean(bounded);
    state.before = before;
    if (!before.fragments.rows.size) return null;
    const presented = structuredClone(before.payload);
    if (state.access) {
      const access = state.access;
      const users = object(presented.state).users as Fields[];
      for (const user of users) {
        if (user.id === access.userId) {
          // The legacy domain engine evaluates its admin capability inside the dataset already
          // authorized by SQL for this specific operation. Keep projection flags request-local.
          user.role = 'admin';
          user.sampleExport = access.permissions.includes('sample:export:xlsx');
        } else if (!user.role) user.role = 'buyer';
      }
    }
    const payload = JSON.stringify(presented);
    const detailRevision = state.scoped || action === 'editSampleTransport';
    const revision = Number.parseInt(
      hash(
        detailRevision
          ? JSON.stringify([
              sample?.id,
              sample?.version,
              [...before.core.rows.biz_sample_attachment.values()]
                .filter((r) => r.sample_id === sampleId)
                .map((r) => [r.id, r.version])
                .sort(),
            ])
          : payload,
      ).slice(0, 13),
      16,
    );
    state.revision = revision;
    return {
      revision,
      payload,
      principal: state.access,
      projectLegacy:
        state.access &&
        ['getSample', 'getSnapshot', 'previewSampleExport', 'exportSamplesXlsx', 'resolveCode'].includes(
          action ?? '',
        )
          ? await legacyFlowProjection(
              state.tx,
              {
                userId: state.access.userId,
                clientScope: state.access.clientScope,
              },
              state.access.roleIds,
              [...before.core.rows.biz_sample.keys()],
            )
          : undefined,
      authorize(identity: string, userId?: string, phone?: string, webKey?: string) {
        state.actor = { identity, userId, phone, webKey };
      },
    };
  }
  async function guardActor(tx: TransactionContext, state: RequestState) {
    if (state.authorize) await state.authorize(tx, true);
    if (!state.actor) return;
    const { identity, userId, phone, webKey } = state.actor;
    if (userId) {
      await tx.query(
        "SELECT id FROM sys_user_identity WHERE provider='wechat_openid_sha256' AND openid=$1 FOR SHARE",
        [identity],
      );
      await tx.query('SELECT id FROM sys_user WHERE id=$1 FOR SHARE', [userId]);
    }
    if (phone) await tx.query('SELECT id FROM sys_mp_allowlist WHERE phone_hmac=$1 FOR SHARE', [phone]);
    if (webKey)
      await tx.query('SELECT entry FROM gateway_warehouse_fragment WHERE path=$1 AND entry=$2 FOR SHARE', [
        JSON.stringify(['root', 'webAccess']),
        '/' + webKey,
      ]);
    const workflowSample = state.action?.startsWith('workflow.') && state.sampleId;
    if (state.scoped || workflowSample) {
      // Protect references and visibility policy used during projection until the mutation commits.
      await tx.query('SELECT id FROM biz_category WHERE id=ANY($1) FOR SHARE', [
        [...state.before!.core.rows.biz_category.keys()],
      ]);
      await tx.query(
        "SELECT entry FROM gateway_warehouse_fragment WHERE (path=$1 AND entry='') OR (path=$2 AND entry=$3) FOR SHARE",
        [
          JSON.stringify(['state', 'sensitiveLocked']),
          JSON.stringify(['state', 'types']),
          '/' + String(object(state.before!.core.rows.biz_sample.get(state.sampleId!)?.extra_data).typeId),
        ],
      );
    }
    if (state.scoped || workflowSample)
      await tx.query('SELECT id FROM biz_sample WHERE id=$1 FOR SHARE', [state.sampleId]);
  }
  async function guardedWrite(fn: (tx: TransactionContext) => Promise<boolean>, expected?: number) {
    const state = request();
    if (!state.before || !state.tx || (expected !== undefined && state.revision !== expected)) return false;
    try {
      await guardActor(state.tx, state);
      const saved = await fn(state.tx);
      await finish(state, saved);
      return saved;
    } catch (error) {
      await finish(state);
      if (conflict(error)) return false;
      throw error;
    }
  }
  async function commitWarehouse(revision: number, encoded: string) {
    const state = request();
    return guardedWrite(async (tx) => {
      const before = state.before!;
      const payload = z.record(z.string(), z.unknown()).parse(JSON.parse(encoded));
      if (state.access) {
        const originals = new Map((object(before.payload.state).users as Fields[]).map((u) => [u.id, u]));
        for (const user of object(payload.state).users as Fields[]) {
          const original = originals.get(user.id);
          if (original)
            for (const key of ['role', 'sampleExport']) {
              if (Object.hasOwn(original, key)) user[key] = original[key];
              else delete user[key];
            }
        }
      }
      if (state.scoped && state.action === 'saveSample') {
        const logs = object(payload.state).logs as Fields[];
        // Existing command code allocates a log id from its process-local view.
        // A scoped edit allocates the durable id and ordering independently per event.
        logs[0].id = 'log-pg-' + randomUUID();
        await writeCore(tx, before.core, payload);
        await tx.query("UPDATE sys_audit_log SET sort_order=-nextval('gateway_audit_order') WHERE id=$1", [
          logs[0].id,
        ]);
      } else if (state.scoped && state.action === 'getOrCreateSampleQr') {
        const token = object(payload.sampleQrTokens)[state.sampleId!];
        const path = JSON.stringify(['root', 'sampleQrTokens']);
        await tx.query(
          'INSERT INTO gateway_warehouse_fragment (path,entry,body) VALUES ($1,\'\',\'{"kind":"map"}\') ON CONFLICT DO NOTHING',
          [path],
        );
        const result = await tx.query(
          'INSERT INTO gateway_warehouse_fragment (path,entry,body) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
          [path, '/' + state.sampleId, JSON.stringify(token)],
        );
        if (!result.rowCount) return false;
      } else {
        await writeCore(tx, before.core, payload);
        await writeWarehouseFragments(tx, before.fragments, payload, Boolean(state.access?.scopeIds));
      }
      if (state.access) {
        for (const sample of object(payload.state).samples as Fields[]) {
          if (!before.core.rows.biz_sample.has(String(sample.id))) {
            await startFlowInstance(
              tx,
              {
                userId: state.access.userId,
                clientScope: state.access.clientScope,
              },
              {
                sampleId: sample.id,
                definitionId: state.definitionId ?? standardDefinitionId,
              },
              true,
            );
          }
        }
      }
      return true;
    }, revision);
  }
  const query = <T,>(fn: (tx: TransactionContext) => Promise<T>) => {
    const current = requests.getStore()?.tx;
    return current
      ? fn(current)
      : transaction(database(), async (tx) => {
          await assertDatabaseWorkspace(tx, workspaceId);
          return fn(tx);
        });
  };
  // Quota consumption and export receipts must commit before leaving the process for
  // tracking/storage. Return the read connection first, even with a one-client pool.
  const independent = async <T,>(fn: (tx: TransactionContext) => Promise<T>) => {
    const current = requests.getStore();
    if (current) await finish(current);
    return transaction(database(), async (tx) => {
      await assertDatabaseWorkspace(tx, workspaceId);
      return fn(tx);
    });
  };
  const quotaStore = {
    read: () =>
      independent(async (tx) => {
        const { rows } = await tx.query(
          "SELECT version AS revision, quota FROM gateway_tracking_quota WHERE id='trackingQuota'",
        );
        return rows[0] ?? { revision: 0, quota: null };
      }),
    commit: (version: number, quota: unknown) =>
      independent(async (tx) => {
        const body = JSON.stringify(quota);
        const result =
          version === 0
            ? await tx.query(
                "INSERT INTO gateway_tracking_quota (id,quota) VALUES ('trackingQuota',$1) ON CONFLICT DO NOTHING",
                [body],
              )
            : await tx.query(
                "UPDATE gateway_tracking_quota SET version=version+1,quota=$1 WHERE id='trackingQuota' AND version=$2",
                [body, version],
              );
        return result.rowCount === 1;
      }),
  };
  const catalog = {
    read: (key: string) =>
      query(async (tx) => {
        const { rows } = await tx.query<{
          version: number;
          catalog: ReleaseCatalogData;
        }>('SELECT version,catalog FROM gateway_release_catalog WHERE id=$1', [key]);
        return rows[0] ? { revision: rows[0].version, ...rows[0].catalog } : null;
      }),
    commit: (key: string, version: number, data: ReleaseCatalogData) =>
      guardedWrite(async (tx) => {
        const body = JSON.stringify(data);
        const result =
          version === 0
            ? await tx.query(
                'INSERT INTO gateway_release_catalog (id,catalog) VALUES ($1,$2) ON CONFLICT DO NOTHING',
                [key, body],
              )
            : await tx.query(
                'UPDATE gateway_release_catalog SET version=version+1,catalog=$1 WHERE id=$2 AND version=$3',
                [body, key, version],
              );
        return result.rowCount === 1;
      }),
  };
  const exportJournal = {
    read: (key: string) =>
      independent(
        async (tx) =>
          (await tx.query('SELECT record FROM gateway_export_receipt WHERE id=$1', [key])).rows[0]?.record ??
          null,
      ),
    insert: (key: string, record: unknown) =>
      independent(async (tx) => {
        await tx.query(
          'INSERT INTO gateway_export_receipt (id,record) VALUES ($1,$2) ON CONFLICT DO NOTHING',
          [key, JSON.stringify(record)],
        );
        return (await tx.query('SELECT record FROM gateway_export_receipt WHERE id=$1', [key])).rows[0]
          .record;
      }),
  };
  return {
    run,
    system: <T,>(fn: (tx: TransactionContext) => Promise<T>) =>
      transaction(database(), async (tx) => {
        await assertDatabaseWorkspace(tx, workspaceId);
        return fn(tx);
      }),
    withAccess: <T,>(authorize: Authorize, operation: () => Promise<T>) =>
      run(async () => {
        request().authorize = authorize;
        return operation();
      }),
    readWarehouse,
    commitWarehouse,
    quotaStore,
    exportJournal,
    catalog,
    workflowStore: createWorkflowStore(workspaceId, query, guardedWrite),
  };
}
