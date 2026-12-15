import type { RouteRecordRaw } from 'vue-router';
import { permissionCode as p } from '@senche/constants';

const master = () => import('@/pages/master.ts');
const sample = () => import('@/pages/sample-detail.ts');
const access = () => import('@/pages/access.ts');
const excel = [
  p.workflowDefManage,
  p.sampleExportXlsx,
  p.sampleImportXlsx,
  p.excelTemplateDownload,
];
const roles = [p.sysRoleManage, p.sysMenuManage];

function details(
  path: string,
  name: string,
  title: string,
  permission: string,
  component: typeof master | typeof sample,
): RouteRecordRaw[] {
  return ['detail', ':id'].map((suffix, i) => ({
    path: path + suffix,
    name: (name === 'Samples' ? 'Sample' : name) + (i ? 'Detail' : 'DetailGuide'),
    component,
    meta: { title, permission, hideInMenu: true, activeMenu: name },
  }));
}

const routes: RouteRecordRaw[] = [
  {
    path: '/master/suppliers',
    name: 'SupplierManagement',
    meta: {
      title: '供应商管理',
      icon: 'ant-design:shop-outlined',
      permission: p.warehouseSupplierManage,
    },
    children: [
      {
        path: '',
        name: 'MasterSuppliers',
        component: master,
        meta: { title: '供应商列表', permission: p.warehouseSupplierManage },
      },
      ...details('', 'MasterSuppliers', '供应商详情', p.warehouseSupplierManage, master),
    ],
  },
  {
    path: '/samples',
    name: 'SampleManagement',
    meta: { title: '样品管理', icon: 'ant-design:database-outlined', permission: p.sampleListView },
    children: [
      {
        path: '',
        name: 'Samples',
        component: () => import('@/pages/samples.ts'),
        meta: { title: '样品列表', permission: p.sampleListView },
      },
      ...details('', 'Samples', '样品详情', p.sampleListView, sample),
    ],
  },
  {
    path: '/master',
    name: 'Master',
    meta: { title: '货架与分类管理', icon: 'ant-design:appstore-outlined' },
    children: [
      {
        path: 'shelves',
        name: 'MasterShelves',
        component: master,
        meta: { title: '货架列表', permission: p.warehouseShelfManage },
      },
      ...details('shelves/', 'MasterShelves', '货架详情', p.warehouseShelfManage, master),
      {
        path: 'categories',
        name: 'MasterCategories',
        component: master,
        meta: { title: '样品类别', permission: p.warehouseCategoryManage },
      },
      ...details('categories/', 'MasterCategories', '类别详情', p.warehouseCategoryManage, master),
    ],
  },
  {
    path: '/configuration',
    name: 'Configuration',
    meta: { title: '流程与模板配置中心', icon: 'ant-design:apartment-outlined' },
    children: [
      {
        path: '/flows',
        name: 'Flows',
        component: () => import('@/pages/flows.ts'),
        meta: { title: '流程配置', permission: p.workflowDefManage },
      },
      {
        path: '/forms',
        name: 'Forms',
        component: () => import('@/pages/forms.ts'),
        meta: { title: '表单管理', permission: p.workflowDefManage },
      },
      {
        path: '/excel',
        name: 'Excel',
        component: () => import('@/pages/excel.ts'),
        meta: { title: 'Excel 管理', permission: excel },
      },
    ],
  },
  {
    path: '/access',
    name: 'Organization',
    meta: { title: '组织与权限', icon: 'ant-design:team-outlined' },
    children: [
      {
        path: '',
        name: 'Access',
        component: access,
        meta: { title: '成员与邀请', permission: p.sysUserManage },
      },
      {
        path: 'roles',
        name: 'Roles',
        component: access,
        meta: { title: '角色与权限', permission: roles },
      },
    ],
  },
  {
    path: '/audit',
    name: 'Audit',
    component: () => import('@/pages/audit.ts'),
    meta: { title: '操作审计日志', icon: 'ant-design:audit-outlined', permission: p.auditLogView },
  },
  {
    path: '/inbound',
    name: 'Inbound',
    component: () => import('@/pages/inbound.ts'),
    meta: {
      title: '收样与入库',
      hideInMenu: true,
      activeMenu: 'Samples',
      permission: [p.inboundReceive, p.inboundConfirm],
    },
  },
  {
    path: '/scan',
    name: 'Scan',
    component: () => import('@/pages/scan.ts'),
    meta: {
      title: '扫码查询',
      hideInMenu: true,
      activeMenu: 'Samples',
      permission: p.sampleListView,
    },
  },
];

export function authorizedRoutes(
  items: RouteRecordRaw[],
  can: (value?: string | string[]) => boolean,
): RouteRecordRaw[] {
  return items.flatMap((item): RouteRecordRaw[] => {
    if (!can(item.meta?.permission as string | string[] | undefined)) return [];
    if (!item.children) return [item];
    const children = authorizedRoutes(item.children, can);
    if (!children.length) return [];
    const group = { ...item, children };
    if (children[0].path) group.redirect = { name: children[0].name };
    return [group];
  });
}
export default routes;
