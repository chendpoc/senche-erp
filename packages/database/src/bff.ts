import { permissionCode, warehouseAction, webAction } from '@senche/constants';
import { z } from 'zod';
import { AppError } from './actions/app-error.ts';
import { databaseFailure } from './shared-rpc.ts';
import { defineAction } from './actions/define-action.ts';
import { createHash } from 'node:crypto';
import type { TransactionContext } from './database.ts';
import type { createGateway, GatewayAccess } from './gateway.ts';
import { authenticate, dispatchAuth } from './auth.ts';
import { authenticateNative, nativeAuth, type NativeContext } from './native-auth.ts';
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
import { dispatchMiniRbac, dispatchMiniStage, miniStageArgs, supportsMiniStage } from './stage.ts';

import type { ExcelFiles } from './excel-service.ts';
type Client = 'web' | 'miniprogram';
type Command = { action: string; args: unknown[]; access_token?: string };
type Credentials = NativeContext & {
  client: Client;
  workspace?: string;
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
  permissionCode.sampleListView,
  'getSnapshot getSample getSampleSheet getTarget resolveCode queryTracking getOrCreateSampleQr logScan recordCameraScan receiptResult onsite.getRuntime onsite.getResult workflow.getInstance workflow.getDatasetRows workflow.getProgress workflow.getRuntime',
);
register(permissionCode.sampleRecordCreate, 'getCreateRequestResult sealCreateRequest reviewCreate');
register(
  permissionCode.sampleRecordUpdate,
  'shipSample disposeUnits receiveSamples confirmOnsiteStock resolveException receiveLateArrival shelveLateUnit correctLateUnit openUnclaimedParcel linkParcelException',
);
register(permissionCode.sampleRecordSupplement, 'addSampleNote openException addExceptionNote');
register(permissionCode.sampleRecordDelete, 'deleteSample');
register(permissionCode.sampleExportXlsx, 'previewSampleExport exportSamplesXlsx');
register(permissionCode.warehouseCategoryManage, 'maintainCategory updateType');
register(permissionCode.warehouseShelfManage, 'maintainShelf');
register(permissionCode.workflowDefManage, 'workflow.getDraft workflow.saveDraft onsite.listReleases onsite.saveDraft');
register(permissionCode.workflowDefPublish, 'workflow.publish onsite.publish onsite.activate');
register(permissionCode.workflowNodeSubmit, 'workflow.start onsite.apply');
register(permissionCode.sysUserManage, 'getMembershipAdmin assignMemberDuty');
register(permissionCode.sysRoleManage, 'setPresentationMode setSensitiveLock setNumberPrefix');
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
  if (action === warehouseAction.recordCameraScan && args[0] === 'sample') return [text(args[1])];
  if (action === warehouseAction.receiveSamples) return Array.isArray(args[0]) ? args[0].map((e) => text(obj(e).id)) : [];
  if (action === webAction.sample.saveSample || action === warehouseAction.linkParcelException) return [text(args[1])].filter(Boolean);
  if (action === warehouseAction.uploadSampleSheet) return [text(args[3])].filter(Boolean);
  if (action === warehouseAction.reserveSamplePhoto || action === warehouseAction.finalizeSamplePhoto)
    return [text(obj(args[0]).sampleId) || text(args[1])].filter(Boolean);
  if (
    action === webAction.excel.previewSampleExport ||
    action === webAction.excel.exportSamplesXlsx ||
    action.startsWith('workflow.') ||
    action.startsWith('onsite.')
  )
    return [text(obj(args[0]).sampleId)].filter(Boolean);
  return [];
}
async function actionPermission(tx: TransactionContext, action: string, args: unknown[]) {
  if (action === webAction.sample.saveSample) return args[1] ? permissionCode.sampleRecordUpdate : permissionCode.sampleRecordCreate;
  if (['uploadImage', 'uploadSampleSheet', 'reserveSamplePhoto', 'finalizeSamplePhoto'].includes(action))
    return targetIds(action, args).length ? permissionCode.sampleRecordUpdate : permissionCode.sampleRecordCreate;
  if (action === warehouseAction.workflowComplete) {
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
    return approval ? permissionCode.workflowNodeApprove : permissionCode.workflowNodeSubmit;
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
    if (native && (!/^[A-Za-z0-9_-]{20,128}$/.test(credentials.openId ?? '') || !credentials.appId)) denied('IDENTITY', 401);
    if (native && ['excel.reserveImport', 'excel.previewImport', 'excel.commitImport'].includes(action)) denied('ACTION', 400);
    const raw = credentials.accessToken ?? '';
    if (native && action === warehouseAction.authLogout) return { ok: true, data: {} };
    if (
      action.startsWith('auth.') ||
      ['webLogin', 'webLogout', 'issueWebLogin', 'loginPhone', 'joinStatus'].includes(action)
    ) {
      return await gateway.system(async (tx) => {
        if (native) {
          if (!credentials.workspace || !['auth.mpSession', 'auth.inviteRedeem', 'joinStatus', 'issueWebLogin'].includes(action)) denied('UNAUTHORIZED', 401);
          return nativeAuth(tx, action === 'joinStatus' ? 'auth.mpSession' : action, args, credentials, credentials.workspace!);
        }
        const result = await dispatchAuth(tx, action, args, credentials);
        if (!result) denied();
        return result;
      });
    }
    if (action === 'profile.get' || action === 'profile.update') {
      return await gateway.system(async (tx) => {
        try {
          const principal = await authenticateNative(tx, credentials, credentials.workspace ?? '');
          let input: unknown = {};
          if (action === 'profile.update') {
            const parsed = z.strictObject({
              name: z.string().trim().min(1).max(40),
              phone: z.string().trim().regex(/^1[3-9][0-9]{9}$/),
              department: z.string().trim().max(60).optional().default(''),
              position: z.string().trim().max(60).optional().default(''),
            }).safeParse(args[0] ?? {});
            if (!parsed.success) throw new AppError('INVALID_ARGUMENT', '请填写姓名和 11 位手机号', 400);
            input = parsed.data;
          }
          const result = await tx.query<{ profile: unknown }>(
            'SELECT senche.stage_profile_v1($1,$2,$3) AS profile',
            [principal.userId, action, input],
          );
          return { ok: true, data: result.rows[0].profile };
        } catch (error) {
          const status = obj(error).status;
          if (typeof status === 'number') throw error;
          const e = obj(error);
          const mapped = databaseFailure(typeof e.code === 'string' ? e.code : '', typeof e.message === 'string' ? e.message : '');
          throw new AppError(mapped.code, mapped.message, mapped.status);
        }
      });
    }
    const actorFor = async (tx: TransactionContext) => {
      const principal = native
        ? await authenticateNative(tx, credentials, credentials.workspace ?? '')
        : await authenticate(tx, raw, credentials.client);
      return {
        principal,
        actor: { userId: principal.userId, clientScope: credentials.client },
      };
    };
    const policy = {
      tx: gateway.system,
      auth: async (tx: TransactionContext) => (await actorFor(tx)).actor,
    };
    if (action === warehouseAction.authLogout) {
      return await gateway.system(async (tx) => {
        const { actor } = await actorFor(tx);
        await tx.query(
          'UPDATE sys_user_access_token SET revoked_at=clock_timestamp(),version=version+1,updated_at=now() WHERE token_digest=$1 AND client_scope=$2 AND revoked_at IS NULL',
          [digest(raw), actor.clientScope],
        );
        return { ok: true, data: {} };
      });
    }
    if (native && supportsMiniStage(action)) {
      const request = miniStageArgs(action, args);
      return await defineAction(policy, async (tx, actor) => ({
        ok: true,
        data: await (action.startsWith('rbac.') ? dispatchMiniRbac : dispatchMiniStage)(
          tx, actor, action, request.input, request.key, credentials.phoneSecret ?? '',
        ),
      }))(request.input);
    }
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
    const runtime = new Set<string>([
      webAction.flow.workflowStartInstance,
      warehouseAction.workflowExecuteAction,
      warehouseAction.workflowCurrentNode,
      warehouseAction.workflowPreviewFields,
      webAction.flow.workflowHistory,
      warehouseAction.workflowListTasks,
      warehouseAction.workflowUploadAttachment,
    ]).has(action);
    const oldQr = action === warehouseAction.resolveCode && /^SENCHE:SQ1:/.test(text(args[0]));
    if (definition || runtime || oldQr || action === webAction.flow.qrcodeResolve || action.startsWith('stats.')) {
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
    if (action.startsWith('rbac.') || ['setMemberActive', 'addUser'].includes(action)) {
      return await defineAction(policy, async (tx, actor, input) => {
        let name = action;
        if (action === webAction.access.setMemberActive) {
          await requirePermissions(tx, actor, [permissionCode.sysUserManage]);
          const row = await tx.query('SELECT version FROM sys_user WHERE id=$1 AND deleted_at IS NULL FOR UPDATE', [text(args[0])]);
          if (!row.rowCount) denied('NOT_FOUND', 404);
          name = 'rbac.users.update';
          input = { id: args[0], version: row.rows[0].version, status: args[1] === true ? 'active' : 'disabled' };
        }
        if (action === webAction.access.addUser) {
          await requirePermissions(tx, actor, [permissionCode.sysUserManage]);
          name = 'rbac.users.create';
          const fields = obj(args[0]);
          if (!Array.isArray(fields.role_ids)) denied('ROLE_MAPPING_REQUIRED', 400);
        }
        const value = await dispatchRbac(tx, actor, name, input, credentials.phoneSecret ?? '');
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
      if (action === warehouseAction.addExceptionNote || action === warehouseAction.resolveException) {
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
        if (!native)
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
    return await defineAction({
      tx: async <T,>(run: (context: void) => Promise<T>) => gateway.withAccess(authorize, () => run(undefined)),
      auth: async () => gateway.system(async (tx) => {
        const access = await authorize(tx, false);
        return { userId: access.userId, clientScope: access.clientScope };
      }),
    }, async () => execute())(input);
  } catch (error) {
    return asBusinessFailure(error);
  }
}
