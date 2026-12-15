import type { RouteRecordRaw } from 'vue-router';
import { permissionCode } from '@senche/constants';

const routes: RouteRecordRaw[] = [
  {
    path: '/samples',
    name: 'SampleManagement',
    meta: {
      title: '样品管理',
      icon: 'ant-design:database-outlined',
      permission: permissionCode.sampleListView,
    },
    children: [
      {
        path: '',
        name: 'Samples',
        component: () => import('@/pages/samples.ts'),
        meta: { title: '样品列表', permission: permissionCode.sampleListView },
      },
      {
        path: 'detail',
        name: 'SampleDetailGuide',
        component: () => import('@/pages/sample-detail.ts'),
        meta: { title: '样品详情', permission: permissionCode.sampleListView },
      },
      {
        path: ':id',
        name: 'SampleDetail',
        component: () => import('@/pages/sample-detail.ts'),
        meta: {
          title: '样品详情',
          hideInMenu: true,
          activeMenu: 'SampleDetailGuide',
          permission: permissionCode.sampleListView,
        },
      },
    ],
  },
  {
    path: '/inbound',
    name: 'Inbound',
    component: () => import('@/pages/inbound.ts'),
    meta: {
      title: '收样与入库',
      icon: 'ant-design:inbox-outlined',
      permission: [permissionCode.inboundReceive, permissionCode.inboundConfirm],
    },
  },
  {
    path: '/master',
    name: 'Master',
    redirect: '/master/categories',
    meta: {
      title: '主数据',
      icon: 'ant-design:appstore-outlined',
      hideChildrenInMenu: true,
      permission: [
        permissionCode.warehouseCategoryManage,
        permissionCode.warehouseShelfManage,
        permissionCode.warehouseSupplierManage,
      ],
    },
    children: [
      {
        path: 'categories',
        name: 'MasterCategories',
        component: () => import('@/pages/master.ts'),
        meta: { title: '主数据', hideInMenu: true },
      },
      {
        path: 'shelves',
        name: 'MasterShelves',
        component: () => import('@/pages/master.ts'),
        meta: { title: '主数据', hideInMenu: true },
      },
      {
        path: 'suppliers',
        name: 'MasterSuppliers',
        component: () => import('@/pages/master.ts'),
        meta: { title: '主数据', hideInMenu: true },
      },
    ],
  },
  {
    path: '/access',
    name: 'Access',
    component: () => import('@/pages/access.ts'),
    meta: {
      title: '权限与白名单',
      icon: 'ant-design:team-outlined',
      permission: [
        permissionCode.sysUserManage,
        permissionCode.sysUserManage,
        permissionCode.sysRoleManage,
        permissionCode.sysMenuManage,
      ],
    },
  },
  {
    path: '/excel',
    name: 'Excel',
    component: () => import('@/pages/excel.ts'),
    meta: {
      title: '台账导入导出',
      icon: 'ant-design:file-excel-outlined',
      permission: [
        permissionCode.sampleExportXlsx,
        permissionCode.sampleImportXlsx,
        permissionCode.excelTemplateDownload,
      ],
    },
  },
  {
    path: '/audit',
    name: 'Audit',
    component: () => import('@/pages/audit.ts'),
    meta: {
      title: '操作日志',
      icon: 'ant-design:audit-outlined',
      permission: permissionCode.auditLogView,
    },
  },
  {
    path: '/scan',
    name: 'Scan',
    component: () => import('@/pages/scan.ts'),
    meta: {
      title: '扫码查询',
      icon: 'ant-design:scan-outlined',
      permission: permissionCode.sampleListView,
    },
  },
];

export default routes;
