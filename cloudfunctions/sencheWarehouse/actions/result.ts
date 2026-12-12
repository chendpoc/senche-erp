import { mayViewSensitive, stripSensitiveResult } from '@senche/database/warehouse';
import { addThumbnails } from './thumbnails.ts';
import { CREATE_PROTOCOL } from './create-receipts.ts';
import { createPaused } from './warehouse-target.ts';
import type { Member } from './sample-access.ts';
import type { readScope } from './request-scope.ts';

type Scope = NonNullable<ReturnType<typeof readScope>>;
type Projection = Parameters<typeof addThumbnails>[0] & {
  detailScope?: string; revision?: number; scope?: Scope; workspace?: Scope; createProtocol?: number;
  exportFilterOptions?: unknown; createPaused?: boolean; presentationMode?: boolean;
  sample: { images?: string[]; imageUrls?: string[] }; permissions?: string[]; roleIds?: string[];
  user?: { role: string }; users: { id: string }[];
};
type ProjectionRequest = {
  result: Projection | null; action: string; args: { view?: string; thumbnails?: boolean; exportOptions?: boolean }[];
  doc: { revision: number; principal?: { permissions: string[]; roleIds: string[] }; projectLegacy?: (value: Projection, action: string) => Projection };
  web: unknown; creating: boolean; reviewing: boolean; scope: Scope; member: Member;
  data: { state: unknown }; writeScope: () => string; envId: string;
};
type PresentationOptions = Parameters<typeof addThumbnails>[2] & {
  env: NodeJS.ProcessEnv; exportService?: { filterOptions?: (snapshot: Projection) => unknown };
  inImageScope: (file: string) => boolean;
};
export function createResultPresenter({ env, exportService, temporaryUrls, filePrefix, imageDirectory, report, inImageScope }: PresentationOptions) {
  return async ({ result, action, args, doc, web, creating, reviewing, scope, member, data, writeScope, envId }: ProjectionRequest) => {
    if (doc.projectLegacy && result) result = doc.projectLegacy(result, action);
    if (web && result && ['getSample', 'getSnapshot'].includes(action)) result.revision = doc.revision;
    const presentationCard = action === 'getSample' && args[1]?.view === 'detailPage' && result?.presentationMode === true;
    if (action === 'getSample' && result && !presentationCard) result.detailScope = writeScope();
    // 建档动作的成功回包也带本轮范围：客户端先核对范围再落地、清槽或换号
    if ((creating || reviewing) && result && typeof result === 'object') {
      result.scope = scope;
      result.createProtocol = CREATE_PROTOCOL;
    }
    if (action === 'getSnapshot' && result && typeof result === 'object') {
      // 稳定工作区与成员标识：客户端据此按 AppID／环境／工作区／已验证账号保存未决槽
      result.workspace = scope;
      if (args[0]?.exportOptions === true && member.role === 'admin' &&
          member.sampleExport === true && exportService?.filterOptions) {
        result.exportFilterOptions = exportService.filterOptions(result);
      }
      // 服务端能力标识：旧版云函数没有 workspace／createProtocol，新版客户端据此暂停建档而不是退回隐式新建
      result.createProtocol = CREATE_PROTOCOL;
      // 停写闸门也随快照下发：已打开的页面在每次动作前重取快照即可发现
      result.createPaused = createPaused(env);
      if (args[0]?.thumbnails === true) await addThumbnails(result, envId, { temporaryUrls, filePrefix, imageDirectory, report });
    }
    if (action === 'getSample' && result && result.sample.images?.length) {
      try {
        const allowed = result.sample.images.filter(inImageScope);
        const urls = allowed.length ? await temporaryUrls!(allowed) : [];
        const byFile = new Map(allowed.map((id, index) => [id, urls[index]]));
        result.sample.imageUrls = result.sample.images.map((id) => byFile.get(id) || '');
      } catch (error) {
        report('image_urls', error);
        result.sample.imageUrls = result.sample.images.map(() => '');
      }
    }
    if (doc.principal && result && action === 'getSnapshot') {
      result.permissions = doc.principal.permissions;
      result.roleIds = doc.principal.roleIds;
      if (!result.permissions.includes('sys:user:manage')) result.users = result.users.filter(u => u.id === scope.memberId);
    }
    if (doc.principal && result?.user) {
      result.user.role = doc.principal.roleIds.includes('internal_buyer') && !doc.principal.roleIds.includes('super_admin')
        && !doc.principal.roleIds.includes('warehouse_manager') ? 'internalBuyer' : result.user.role;
    }
    if (presentationCard && result) delete result.sample.images;
    return { ok: true, data: mayViewSensitive(data.state, member) ? result : stripSensitiveResult(result) };
  };
}
