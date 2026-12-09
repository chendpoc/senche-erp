import { AppError } from './actions/app-error.ts';
import { defineAction } from './actions/define-action.ts';
import { createHash } from 'node:crypto';
import type { TransactionContext } from './database.ts';
import type { createGateway, GatewayAccess } from './gateway.ts';
import { authenticate, dispatchAuth } from './auth.ts';
import {
  accessibleSampleIds,
  assertSampleAccess,
  dispatchRbac,
  requirePermissions,
  resolveDataScope,
} from './rbac.ts';

import { dispatchFlowRuntime } from './flow-runtime.ts';
import { dispatchFlowDefinition } from './flow-definition.ts';
import { dispatchFlowInsight } from './flow-insights.ts';

import type { ExcelFiles } from './excel-service.ts';
type Client = 'web' | 'miniprogram';
type Command = { action: string; args: unknown[]; access_token?: string };
type Credentials = {
  client: Client;
  excelFiles?: ExcelFiles;
  openId?: string;
  unionId?: string;
  accessToken?: string;
  refreshToken?: string;
  rateKey?: string;
  uploadAttachment?: (path: string, bytes: Buffer) => Promise<string>;
  phoneSecret?: string;
  getPhoneNumber?: (code: string) => Promise<{ countryCode: string; purePhoneNumber: string }>;
};
type Gateway = ReturnType<typeof createGateway>;
const obj = (v: unknown) =>
  typeof v === 'object' && v && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
const text = (v: unknown) => (typeof v === 'string' ? v : '');
const digest = (v: string) => createHash('sha256').update(v).digest('hex');
function denied(code = 'FORBIDDEN', status = 403): never {
  throw new AppError(code, status === 401 ? '登录已失效，请重新登录' : '没有此操作权限', status);
}
const permissions: Record<string, string> = Object.create(null);
function register(code: string, names: string) {
  for (const name of names.split(' ')) permissions[name] = code;
}
register(
  'sample:list:view',
  'getSnapshot getSample getSampleSheet getTarget resolveCode queryTracking getOrCreateSampleQr logScan recordCameraScan receiptResult onsite.getRuntime onsite.getResult workflow.getInstance workflow.getDatasetRows workflow.getProgress workflow.getRuntime',
);
register('sample:record:create', 'getCreateRequestResult sealCreateRequest reviewCreate');
register(
  'sample:record:update',
  'shipSample disposeUnits receiveSamples confirmOnsiteStock resolveException receiveLateArrival shelveLateUnit correctLateUnit openUnclaimedParcel linkParcelException',
);
register('sample:record:supplement', 'addSampleNote openException addExceptionNote');
register('sample:record:delete', 'deleteSample');
register('sample:export:xlsx', 'previewSampleExport exportSamplesXlsx');
register('warehouse:category:manage', 'maintainCategory updateType');
register('warehouse:shelf:manage', 'maintainShelf');
register('workflow:def:manage', 'workflow.getDraft workflow.saveDraft onsite.listReleases onsite.saveDraft');
register('workflow:def:publish', 'workflow.publish onsite.publish onsite.activate');
register('workflow:node:submit', 'workflow.start onsite.apply');
register('sys:user:manage', 'getMembershipAdmin assignMemberDuty');
register('sys:role:manage', 'setPresentationMode setSensitiveLock setNumberPrefix');
const byFirstId = new Set(
  'getSample getSampleSheet getOrCreateSampleQr shipSample disposeUnits addSampleNote openException deleteSample receiveLateArrival shelveLateUnit correctLateUnit logScan queryTracking'.split(
    ' ',
  ),
);
const wholeWarehouse = new Set(
  'openUnclaimedParcel linkParcelException assignMemberDuty setPresentationMode setSensitiveLock setNumberPrefix maintainCategory maintainShelf updateType'.split(
    ' ',
  ),
);
function targetIds(action: string, args: unknown[]) {
  if (byFirstId.has(action)) return [text(args[0])];
  if (action === 'recordCameraScan' && args[0] === 'sample') return [text(args[1])];
  if (action === 'receiveSamples') return Array.isArray(args[0]) ? args[0].map((e) => text(obj(e).id)) : [];
  if (action === 'saveSample' || action === 'linkParcelException') return [text(args[1])].filter(Boolean);
  if (action === 'uploadSampleSheet') return [text(args[3])].filter(Boolean);
  if (action === 'reserveSamplePhoto' || action === 'finalizeSamplePhoto')
    return [text(obj(args[0]).sampleId) || text(args[1])].filter(Boolean);
  if (
    action === 'previewSampleExport' ||
    action === 'exportSamplesXlsx' ||
    action.startsWith('workflow.') ||
    action.startsWith('onsite.')
  )
    return [text(obj(args[0]).sampleId)].filter(Boolean);
  return [];
}
async function actionPermission(tx: TransactionContext, action: string, args: unknown[]) {
  if (action === 'saveSample') return args[1] ? 'sample:record:update' : 'sample:record:create';
  if (['uploadImage', 'uploadSampleSheet', 'reserveSamplePhoto', 'finalizeSamplePhoto'].includes(action))
    return targetIds(action, args).length ? 'sample:record:update' : 'sample:record:create';
  if (action === 'workflow.complete') {
    const binding = await tx.query('SELECT workspace_id FROM gateway_workspace WHERE singleton');
    const key = digest(
      JSON.stringify([binding.rows[0]?.workspace_id, 'instance', text(obj(args[0]).sampleId)]),
    );
    const { rows } = await tx.query(
      'SELECT state FROM wf_instance WHERE id=$1 AND deleted_at IS NULL FOR SHARE',
      [key],
    );
    const state = obj(rows[0]?.state);
    const nodes = obj(state.definition).nodes;
    const approval =
      Array.isArray(nodes) &&
      nodes.some((n) => obj(n).id === state.currentNodeId && obj(n).kind === 'approval');
    return approval ? 'workflow:node:approve' : 'workflow:node:submit';
  }
  return permissions[action] ?? denied();
}
export function asBusinessFailure(error: unknown) {
  if(error instanceof Error && error.name==='ZodError')return {ok:false,status:400,code:'INVALID_ARGUMENT',message:'请求参数无效'};
  const e = obj(error);
  if (
    e.status === 401 ||
    e.status === 403 ||
    e.status === 409 ||
    e.status === 400 ||
    e.status === 429 || e.status === 503 ||
    e.status === 404 ||
    e.status === 422
  ) {
    return {
      ok: false,
      status: e.status,
      code: text(e.code),
      message: error instanceof Error ? error.message : '请求失败',
    };
  }
  throw error;
}
export async function handleBusinessRequest<T>(
  gateway: Gateway,
  command: Command,
  credentials: Credentials,
  execute: () => Promise<T>,
) {
  try {
    if (typeof command.action !== 'string' || !Array.isArray(command.args)) denied('INVALID_REQUEST', 400);
    const { action, args } = command;
    const native = credentials.client === 'miniprogram';
    const expectedIdentity = native ? digest(credentials.openId ?? '') : undefined;
    if (native && !/^[A-Za-z0-9_-]{20,128}$/.test(credentials.openId ?? '')) denied('IDENTITY', 401);
    const raw = credentials.accessToken ?? '';
    if (
      action.startsWith('auth.') ||
      ['webLogin', 'webLogout', 'issueWebLogin', 'loginPhone', 'joinStatus'].includes(action)
    ) {
      return await gateway.system(async (tx) => {
        const name =
          action === 'loginPhone' ? 'auth.mpBindPhone' : action === 'joinStatus' ? 'auth.mpSession' : action;
        const result = await dispatchAuth(
          tx,
          name,
          action === 'loginPhone' ? [{ code: args[0] }] : args,
          credentials,
        );
        if (!result) denied();
        return result;
      });
    }
    const actorFor = async (tx: TransactionContext) => {
      const principal = await authenticate(tx, raw, credentials.client, expectedIdentity);
      return {
        principal,
        actor: { userId: principal.userId, clientScope: credentials.client },
      };
    };
    const policy = {
      tx: gateway.system,
      auth: async (tx: TransactionContext) => (await actorFor(tx)).actor,
    };
    const input = args[0] ?? {};
    if (action.startsWith('excel.')) {
      const { dispatchExcel } = await import('./excel-service.ts');
      return await defineAction(policy, async (tx, actor, payload) => {
        const files = credentials.excelFiles ?? {
          workspaceId: '',
          secret: '',
          upload: async () => denied('EXCEL_SETUP', 409),
          url: async () => denied('EXCEL_SETUP', 409),
        };
        return { ok: true, data: await dispatchExcel(tx, actor, action, payload, files) };
      })(input);
    }
    const definition =
      action.startsWith('form.') ||
      ['workflow.list', 'workflow.archive', 'workflow.listVersions', 'workflow.getVersion'].includes(
        action,
      ) ||
      (['workflow.publish', 'workflow.saveDraft'].includes(action) && Boolean(obj(args[0]).definitionId));
    const runtime = [
      'workflow.startInstance',
      'workflow.executeAction',
      'workflow.currentNode',
      'workflow.previewFields',
      'workflow.history',
      'workflow.listTasks',
      'workflow.uploadAttachment',
    ].includes(action);
    const oldQr = action === 'resolveCode' && /^SENCHE:SQ1:/.test(text(args[0]));
    if (definition || runtime || oldQr || action === 'qrcode.resolve' || action.startsWith('stats.')) {
      return await defineAction(policy, async (tx, actor, input) => {
        const data = definition
          ? await dispatchFlowDefinition(tx, actor, action, input)
          : runtime
            ? await dispatchFlowRuntime(tx, actor, action, input, credentials.uploadAttachment)
            : await dispatchFlowInsight(
                tx,
                actor,
                oldQr ? 'qrcode.resolve' : action,
                oldQr ? { code: args[0], mode: 'normal' } : input,
              );
        return { ok: true, data };
      })(input);
    }
    if (
      action.startsWith('rbac.') ||
      action.startsWith('allowlist.') ||
      ['listPhoneAllowlist', 'grantPhoneAccess', 'revokePhoneAccess', 'setMemberActive', 'addUser'].includes(
        action,
      )
    ) {
      return await defineAction(policy, async (tx, actor, input) => {
        let name = action;
        if (action === 'listPhoneAllowlist') {
          name = 'allowlist.list';
          input = {};
        }
        if (action === 'grantPhoneAccess') {
          await requirePermissions(tx, actor, ['mp:allowlist:manage']);
          const role = args[2] ?? 'buyer';
          if (role !== 'internalBuyer' && role !== 'buyer') denied('ROLE_MAPPING_REQUIRED', 400);
          name = 'allowlist.create';
          input = {
            phone: args[0],
            name: args[1] || null,
            preset_role_ids: [role === 'internalBuyer' ? 'internal_buyer' : 'external_buyer'],
            dept_id: 'root',
          };
        }
        if (action === 'revokePhoneAccess' || action === 'setMemberActive') {
          const user = action === 'setMemberActive';
          await requirePermissions(tx, actor, [user ? 'sys:user:manage' : 'mp:allowlist:manage']);
          const table = user ? 'sys_user' : 'sys_mp_allowlist';
          const row = await tx.query(
            'SELECT version FROM ' + table + ' WHERE id=$1 AND deleted_at IS NULL FOR UPDATE',
            [text(args[0])],
          );
          if (!row.rowCount) denied('NOT_FOUND', 404);
          name = user ? 'rbac.users.update' : 'allowlist.revoke';
          input = {
            id: args[0],
            version: row.rows[0].version,
            ...(user ? { status: args[1] === true ? 'active' : 'disabled' } : {}),
          };
        }
        if (action === 'addUser') {
          await requirePermissions(tx, actor, ['sys:user:manage']);
          name = 'rbac.users.create';
          const fields = obj(args[0]);
          if (!Array.isArray(fields.role_ids)) denied('ROLE_MAPPING_REQUIRED', 400);
        }
        const value = await dispatchRbac(tx, actor, name, input, credentials.phoneSecret ?? '');
        if (action === 'listPhoneAllowlist') {
          const rows = (obj(value).rows ?? []) as Record<string, unknown>[];
          return {
            ok: true,
            data: rows.map((r) => ({
              id: r.id,
              name: r.preset_name,
              maskedPhone: r.phone_masked,
              active: r.active,
              version: r.version,
            })),
          };
        }
        return { ok: true, data: value };
      })(input);
    }
    const authorize = async (tx: TransactionContext, lock: boolean): Promise<GatewayAccess> => {
      const { principal, actor } = await actorFor(tx);
      const permission = await actionPermission(tx, action, args);
      await requirePermissions(tx, actor, [permission]);
      const scope = await resolveDataScope(tx, actor, permission);
      if (wholeWarehouse.has(action) && !scope.all) denied();
      const ids = targetIds(action, args);
      if (action === 'addExceptionNote' || action === 'resolveException') {
        const match = await tx.query(
          'SELECT sample_id FROM biz_sample_exception WHERE id=$1 AND deleted_at IS NULL',
          [text(args[0])],
        );
        if (!match.rowCount || (!scope.all && !match.rows[0].sample_id)) denied();
        if (match.rows[0].sample_id) ids.push(match.rows[0].sample_id);
      }
      for (const id of new Set(ids)) await assertSampleAccess(tx, actor, permission, id);
      if (
        ids.length &&
        ![
          'getSample',
          'getOrCreateSampleQr',
          'logScan',
          'recordCameraScan',
          'deleteSample',
          'previewSampleExport',
          'exportSamplesXlsx',
        ].includes(action)
      ) {
        const managed = await tx.query(
          'SELECT id FROM wf_instance WHERE configured_flow AND deleted_at IS NULL AND sample_id=ANY($1::text[])',
          [ids],
        );
        if (managed.rowCount) denied('WORKFLOW_ACTION_REQUIRED');
      }
      if (lock) {
        await tx.query('SELECT id FROM sys_user WHERE id=$1 FOR SHARE', [actor.userId]);
        await tx.query(
          'SELECT id FROM sys_user_access_token WHERE user_id=$1 AND token_digest=$2 FOR SHARE',
          [actor.userId, digest(raw)],
        );
        if (ids.length)
          await tx.query('SELECT id FROM biz_sample WHERE id=ANY($1::text[]) ORDER BY id FOR SHARE', [ids]);
      }
      return {
        clientScope: credentials.client,
        userId: principal.userId,
        identity: principal.identity,
        roleIds: principal.roleIds,
        permissions: principal.permissions,
        scopeIds: scope.all ? undefined : await accessibleSampleIds(tx, actor, permission),
      };
    };
    await gateway.system((tx) => authorize(tx, false));
    return await gateway.withAccess(authorize, execute);
  } catch (error) {
    return asBusinessFailure(error);
  }
}
