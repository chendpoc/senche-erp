import { createHash } from 'node:crypto';
import { z } from 'zod';
import { planInitialFlow } from './flow-runtime.mts';
import { formObject, graphObject, FlowError } from './flow-fields.mts';
import { encodeCoreRows } from './snapshot-codec.mts';
import { materializeMpSnapshot } from './shared-warehouse-read.mts';
import { sharedRpc, failure, targetEnvironment } from './shared-rpc.mts';
import type { AuthContext } from './auth.mts';

type Event = { action?: string; args?: unknown };
type Document = ReturnType<typeof materializeMpSnapshot>;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const fields = z.record(z.string(), z.unknown());
const item = z.object({ id: z.string() }).catchall(z.unknown());
const payload = z
  .object({
    createRequests: fields.optional(),
    sampleQrTokens: fields.optional(),
    state: z
      .object({
        samples: z.array(item),
        logs: z.array(item),
        types: z.array(item),
        parcels: z.array(item),
        sequence: z.number().int(),
        logSequence: z.number().int(),
      })
      .passthrough(),
  })
  .passthrough();
const binding = z.object({
  version: z.object({
    id: z.string(),
    definition_id: z.string(),
    graph: graphObject,
  }),
  forms: z.array(z.object({ id: z.string(), snapshot: formObject })),
  head: z.string().nullable(),
  ownerName: z.string(),
  buyerPhone: z.string().nullable(),
});

export function supportsSharedCreate(env: string, event: Event | undefined) {
  return (
    env === targetEnvironment &&
    (event?.action === 'sealCreateRequest' ||
      (event?.action === 'saveSample' && Array.isArray(event.args) && !event.args[1]))
  );
}

function createChange(doc: Document, encoded: string, requestId: string, seal: boolean, flowBody: unknown) {
  const before = payload.parse(JSON.parse(doc.payload));
  const after = payload.parse(JSON.parse(encoded));
  const receipt = after.createRequests?.[doc.principal.userId + ':' + requestId];
  if (!receipt) throw new Error('Missing create receipt');
  if (seal) return { receipt };
  const created = (key: 'samples' | 'logs' | 'types' | 'parcels') => {
    const prior = new Set(before.state[key].map((row) => row.id));
    return after.state[key].filter((row) => !prior.has(row.id));
  };
  const [sample] = z.tuple([item]).parse(created('samples'));
  const [log] = z.tuple([item]).parse(created('logs'));
  const core = encodeCoreRows({
    ...after,
    state: { ...after.state, samples: [sample], logs: [log] },
  });
  if (!flowBody) throw new FlowError('DEFINITION_INACTIVE', '该流程版本未生效', 409);
  const flow = binding.parse(flowBody);
  const stored = core.biz_sample.get(sample.id)!;
  const row = z
    .object({
      id: z.string(),
      owner_id: z.string(),
      category_id: z.string(),
      status: z.string(),
      extra_data: fields,
    })
    .passthrough()
    .parse(stored);
  const initial = planInitialFlow(
    {
      samples: [
        {
          ...row,
          version: 1,
          owner_name: flow.ownerName,
          buyer_phone: flow.buyerPhone,
        },
      ],
      versions: [flow.version],
      forms: flow.forms,
      tasks: [],
      categoryPaths: [[row.category_id, z.array(z.string()).parse(sample.category)]],
      instances: [
        {
          id: 'new',
          sample_id: row.id,
          version_id: flow.version.id,
          status: 'active',
          current_node_key: '',
          state: { activeNodes: [], completedNodes: [] },
        },
      ],
    },
    flow.head,
  );
  return {
    sample: stored,
    initial,
    audit: core.sys_audit_log.get(log.id),
    attachments: [...core.biz_sample_attachment.values()],
    qr: after.sampleQrTokens?.[sample.id],
    types: created('types'),
    parcels: created('parcels'),
    sequence: after.state.sequence,
    logSequence: after.state.logSequence,
    receipt,
  };
}

export async function sharedCreate<T>(
  event: Event,
  ctx: AuthContext,
  workspace: string,
  apiKey: string | undefined,
  render: (
    read: () => Promise<Document>,
    commit: (revision: number, encoded: string) => Promise<boolean>,
  ) => Promise<T>,
  request: typeof fetch = fetch,
) {
  if (
    ctx.client !== 'miniprogram' ||
    !ctx.openId ||
    !/^[A-Za-z0-9_-]{20,128}$/.test(ctx.openId) ||
    !ctx.accessToken ||
    !/^[a-f0-9]{64}$/.test(ctx.accessToken)
  )
    return failure('UNAUTHORIZED');
  if (!apiKey) return failure('AUTH_SETUP');
  if (!supportsSharedCreate(targetEnvironment, event) || !Array.isArray(event.args))
    return failure('INVALID_INPUT');
  const seal = event.action === 'sealCreateRequest';
  const requestId = event.args[seal ? 0 : 2];
  if (typeof requestId !== 'string' || !/^[A-Za-z0-9-]{16,96}$/.test(requestId))
    return failure('INVALID_INPUT');
  const identity = hash(ctx.openId);
  const definition = fields.safeParse(event.args[0]).data?.workflowDefinitionId;
  const params = {
    workspace,
    identity_hash: identity,
    access_hash: hash(ctx.accessToken),
    request_id: requestId,
    operation: seal ? 'seal' : 'create',
    definition_id: typeof definition === 'string' ? definition : 'standard-sample-v1',
  };
  let latest: { doc: Document; stamp: string; flow: unknown } | undefined;
  let failed: { ok: false; code: string; status: number; message: string } | undefined;
  let capacity = false;
  async function rpc(expected: string | null, change: unknown) {
    const result = await sharedRpc('senche_mp_create_v1', { ...params, expected, change }, apiKey!, request);
    if (!result.ok) {
      failed = result;
      throw new Error(result.code);
    }
    return result.body;
  }
  async function read() {
    const data = z
      .object({ snapshot: fields, stamp: z.string(), flow: z.unknown() })
      .parse(await rpc(null, null));
    const doc = materializeMpSnapshot(data.snapshot);
    if (doc.principal.identity !== identity) throw new Error('Identity mismatch');
    latest = { doc, stamp: data.stamp, flow: data.flow };
    return doc;
  }
  async function commit(revision: number, encoded: string) {
    if (!latest || revision !== latest.doc.revision) return false;
    let change;
    try {
      change = createChange(latest.doc, encoded, requestId, seal, latest.flow);
    } catch (err) {
      if (err instanceof FlowError)
        failed = {
          ok: false,
          code: err.code,
          status: err.status,
          message: err.message,
        };
      throw err;
    }
    const response = await rpc(latest.stamp, change);
    if (response === 'conflict') return false;
    if (seal && response === 'capacity') {
      capacity = true;
      return true;
    }
    if (response !== 'saved') throw new Error('Unrecognized commit response');
    return true;
  }
  try {
    const result = await render(read, commit);
    if (capacity) {
      const { data } = z.object({ data: fields }).parse(result);
      return {
        ok: true,
        data: {
          ...data,
          status: 'pending',
          reason: 'capacity',
          code: 'CAPACITY',
        },
      };
    }
    return failed ?? result;
  } catch {
    return failed ?? failure('UNAVAILABLE');
  }
}
