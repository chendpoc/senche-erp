import { errorCode, permissionCode } from '@senche/constants';
import { phoneAdmission } from '../membership.js';
import { createWarehouseApi } from '@senche/database/warehouse';
import type { readScope } from './request-scope.ts';
import type { Member } from './sample-access.ts';

type Scope = NonNullable<ReturnType<typeof readScope>>;
type Request = {
  action: string; args: unknown[]; initial: boolean; member: Member; data: { state: unknown }; scope: Scope;
  doc: { revision: number; projectLegacy?: (snapshot: unknown, action: string) => unknown };
  exportService?: { run(options: { action: string; args: unknown[]; scope: Scope; snapshot: unknown; revision: number; journal: unknown;
    warehouseName: string; secret: string; current: () => Promise<boolean> }): Promise<unknown> };
  exportJournal?: unknown; demoRelease?: unknown; secret: string; webKey: string; web?: unknown;
  read: () => Promise<{ revision: number; payload: string; principal?: { userId: string; permissions: string[] } } | null>;
  report: (stage: string, data: { code: string }) => void;
};
export async function runExport({ action, args, initial, member, data, doc, scope, exportService, exportJournal, demoRelease, secret, read, webKey, web, report }: Request) {
  if (initial || member.role !== 'admin' || member.sampleExport !== true) {
    return { ok: false, code: errorCode.exportAccess, message: '当前成员没有样品导出授权' };
  }
  if (!exportService) return { ok: false, code: 'EXPORT_SETUP', message: '台账导出组件未部署' };
  try {
    const projection = await createWarehouseApi(() => data.state, () => {}).getSnapshot();
    const output = await exportService.run({
      action, args, scope, snapshot: doc.projectLegacy ? doc.projectLegacy(projection,action) : projection, revision: doc.revision, journal: exportJournal,
      warehouseName: demoRelease ? '样品演示仓' : '样品仓储',
      secret,
      current: async () => {
        const latest = await read();
        if (!latest?.payload || latest.revision !== doc.revision) return false;
        if (latest.principal) return latest.principal.userId === member.id && latest.principal.permissions.includes(permissionCode.sampleExportXlsx);
        const fresh = JSON.parse(latest.payload);
        const person = fresh.state.users.find((row: Member) => row.id === fresh.members[scope.accountId]);
        if (web && !(fresh.webAccess?.[webKey]?.expires > Date.now())) return false;
        const currentDenied = phoneAdmission(fresh, scope.accountId, person);
        return !currentDenied && person.id === member.id && person.role === 'admin' && person.sampleExport === true;
      },
    });
    return { ok: true, data: output };
  } catch (caught) {
    const error = caught as { code: string; message: string };
    if ([errorCode.exportAccess,'EXPORT_SETUP','EXPORT_QUERY','EXPORT_DATA',errorCode.exportStale,'EXPORT_LIMIT',errorCode.exportConflict].includes(error.code)) {
      return { ok:false, code:error.code, message:error.message };
    }
    report('sample_export', {code:'UNAVAILABLE'});
    return { ok:false, code:'EXPORT_UNAVAILABLE', message:'导出服务暂不可用，请重试' };
  }
}
