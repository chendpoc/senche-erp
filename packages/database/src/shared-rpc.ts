import { productionTarget } from '@senche/constants';
import { z } from 'zod';
export const targetEnvironment = productionTarget.envId;
const reasons = {
  NOT_FOUND:[404,'记录不可见或不存在'],
  QR_NOT_FOUND:[404,'二维码不存在或已失效'],
  VERSION_CONFLICT:[409,'记录已更新，请刷新后重试'],
  IMMUTABLE_SUBMITTER:[409,'原提报人不可修改'],
  INVALID_IDEMPOTENCY_KEY: [400, '请提供有效的 X-Idempotency-Key'],
  IDEMPOTENCY_CONFLICT: [409, '同一请求编号的内容已变化'],
  SESSION_REVOKED: [401,'登录已失效，请重新登录'],
  UNAUTHORIZED: [401, '登录已失效，请重新登录'],
  ACCOUNT_DISABLED: [401, '账号已停用或移除'],
  ALLOWLIST_NOT_FOUND: [401, '手机号未在登录白名单'],
  ALLOWLIST_EXPIRED: [401, '白名单不在有效期内'],
  PHONE_REQUIRED: [401, '请授权微信手机号'],
  FORBIDDEN: [403, '账号尚未分配有效角色'],
  IDENTITY_CONFLICT: [409, '手机号或微信已绑定其他成员'],
  INVALID_ARGUMENT: [400, '请求字段无效'],
  CONFLICT_VERSION_MISMATCH: [409, '记录已有更新，请刷新重试'],
  INVALID_ROWS: [409, '整批提交须先修正所有错误行'],
  TEMPLATE_MISMATCH: [409, '模板、账号或导出版本不匹配'],
  SIGNATURE_INVALID: [400, '模板签名无效'],
  WORKBOOK_INVALID: [400, '工作簿内容无效'],
  READONLY_COLUMN_TAMPERED: [400, '只读列已被修改'],
  EXCEL_SETUP: [503, 'Excel 服务尚未配置'],
  EXPORT_STALE: [409, '数据或筛选范围已变化，请重新预览'],
  EXPORT_LIMIT: [400, '没有可导出的样品，或文件超过现有导出限额'],
  ALREADY_EXISTS: [409, '该记录已存在'],
  INVALID_INPUT: [400, '请求字段无效'],
  TARGET: [403, '演示云函数版本或目标不一致'],
  PHONE_AUTH: [400, '手机号验证失败，请重新授权'],
  ACCOUNT_EXISTS: [409, '账号已存在，请直接登录'],
  INVITE_RANGE: [400, '人数须为 1–10，有效期须为 1–1440 分钟'],
  INVITE_EXHAUSTED: [409, '邀请码已用完'],
  INVITE_REQUIRED: [401, '请使用管理员提供的邀请码完成准入'],
  INVITE_INVALID: [401, '邀请码无效，请核对后重试'],
  INVITE_USED: [409, '邀请码已使用，请联系管理员'],
  INVITE_REVOKED: [409, '邀请码已撤销，请联系管理员'],
  INVITE_EXPIRED: [410, '邀请码已过期，请联系管理员'],
  RATE_LIMIT: [429, '尝试次数过多，请稍后重试'],
  AUTH_SETUP: [503, '登录验证未配置'],
  UNAVAILABLE: [503, '暂时无法连接仓库，请重试'],
} as const;
export function failure(code: keyof typeof reasons) {
  const [status, message] = reasons[code];
  return { ok: false as const, status, code, message };
}

export function databaseFailure(code:string,message:string) {
  const state=code.replace(/^DATABASE_/,'');
  if(state==='P0001' && Object.hasOwn(reasons,message)) return failure(message as keyof typeof reasons);
  if(state==='23505') return failure('ALREADY_EXISTS');
  if(['23503','23514','23502','22P02','22007','22008','22003'].includes(state)) return failure('INVALID_ARGUMENT');
  return failure('UNAVAILABLE');
}

export async function sharedRpc(
  name: 'senche_dossier_v1' | 'senche_stage_view_v1' | 'senche_native_workflow_v1' | 'senche_selection_v1' | 'senche_member_admin_v1' | 'senche_member_join_v1' | 'senche_material_v1' | 'senche_stage_rbac_v1' | 'senche_stage_one_ready_v1' | 'senche_allowlist_command_v1' | 'senche_mp_auth_v1' | 'senche_web_allowlist_v1' | 'senche_web_snapshot_v1' | 'senche_web_session_v1' | 'senche_mp_read_v1' | 'senche_mp_preflight_v1' | 'senche_mp_create_v1' | 'senche_mp_bridge_v1' | 'senche_password_login_v1' | 'senche_stage_auth_v1' | 'senche_native_auth_v1' | 'senche_invitation_admin_v1' | 'senche_native_material_v1' | 'senche_native_read_v1' | 'senche_web_logout_v1' | 'senche_profile_v1',
  parameters: Record<string, unknown>,
  apiKey: string,
  request: typeof fetch,
) {
  try {
    const response = await request(
      'https://' + targetEnvironment + '.api.tcloudbasegateway.com/v1/rdb/rest/rpc/' + name,
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
        body: JSON.stringify(parameters),
      },
    );
    const body: unknown = await response.json();
    if (!response.ok) {
      const error = z.object({ code: z.string(), message: z.string() }).safeParse(body);
      if (error.success) {
        if (name==='senche_material_v1') return databaseFailure(error.data.code,error.data.message);
        if (error.data.code === '23505' || error.data.code === 'DATABASE_23505')
          return failure('IDENTITY_CONFLICT');
        if (
          (error.data.code === 'P0001' || error.data.code === 'DATABASE_P0001') &&
          Object.hasOwn(reasons, error.data.message)
        )
          return failure(error.data.message as keyof typeof reasons);
      }
      return failure('UNAVAILABLE');
    }
    return { ok: true as const, body };
  } catch {
    return failure('UNAVAILABLE');
  }
}
