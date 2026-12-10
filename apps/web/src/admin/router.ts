import { createRouter, createWebHashHistory, type RouteRecordRaw } from 'vue-router';
import { permissionCode } from '@senche/constants';
import { session } from './session.ts';
import LoginPage from './pages/login.ts';
import SamplesPage from './pages/samples.ts';
import InboundPage from './pages/inbound.ts';
import MasterPage from './pages/master.ts';
import AccessPage from './pages/access.ts';
import ExcelPage from './pages/excel.ts';
import AuditPage from './pages/audit.ts';
import ScanPage from './pages/scan.ts';

export const routes: RouteRecordRaw[] = [
  { path: '/login', component: LoginPage, meta: { public: true, title: '登录' } },
  { path: '/', redirect: '/samples' },
  {
    path: '/samples',
    component: SamplesPage,
    meta: { title: '样品台账', permission: permissionCode.sampleListView },
  },
  {
    path: '/inbound',
    component: InboundPage,
    meta: {
      title: '收样与入库',
      permission: [permissionCode.inboundReceive, permissionCode.inboundConfirm],
    },
  },
  {
    path: '/master/:entity',
    component: MasterPage,
    meta: {
      title: '主数据',
      permission: [
        permissionCode.warehouseCategoryManage,
        permissionCode.warehouseShelfManage,
        permissionCode.warehouseSupplierManage,
      ],
    },
  },
  {
    path: '/access',
    component: AccessPage,
    meta: {
      title: '权限与白名单',
      permission: [
        permissionCode.mpAllowlistView,
        permissionCode.sysUserManage,
        permissionCode.sysRoleManage,
        permissionCode.sysMenuManage,
      ],
    },
  },
  {
    path: '/excel',
    component: ExcelPage,
    meta: {
      title: '台账导入导出',
      permission: [
        permissionCode.sampleExportXlsx,
        permissionCode.sampleImportXlsx,
        permissionCode.excelTemplateDownload,
      ],
    },
  },
  {
    path: '/audit',
    component: AuditPage,
    meta: { title: '操作日志', permission: permissionCode.auditLogView },
  },
  {
    path: '/scan',
    component: ScanPage,
    meta: { title: '扫码查询', permission: permissionCode.sampleListView },
  },
  { path: '/:pathMatch(.*)*', redirect: '/samples' },
];
export const router = createRouter({ history: createWebHashHistory(), routes });
router.beforeEach(async (to) => {
  if (!session.state.ready) await session.restore();
  if (to.meta.public) return session.state.profile ? '/samples' : true;
  if (!session.state.profile) return { path: '/login', query: { redirect: to.fullPath } };
  if (!session.can(to.meta.permission as string | string[] | undefined)) return '/samples';
  document.title = String(to.meta.title ?? '森澈') + ' · 森澈物料 ERP';
  return true;
});
