import './flags.ts';
import { computed, createApp, defineComponent } from 'vue';
import Antd from 'ant-design-vue';
import {
  AppstoreOutlined,
  AuditOutlined,
  DatabaseOutlined,
  FileExcelOutlined,
  InboxOutlined,
  ScanOutlined,
  TeamOutlined,
} from '@ant-design/icons-vue';
import { permissionCode } from '@senche/constants';
import { router } from './router.ts';
import { session } from './session.ts';

const navigation = [
  {
    path: '/samples',
    title: '样品台账',
    icon: DatabaseOutlined,
    permission: permissionCode.sampleListView,
  },
  {
    path: '/inbound',
    title: '收样与入库',
    icon: InboxOutlined,
    permission: [permissionCode.inboundReceive, permissionCode.inboundConfirm],
  },
  {
    path: '/master/categories',
    title: '主数据',
    icon: AppstoreOutlined,
    permission: [
      permissionCode.warehouseCategoryManage,
      permissionCode.warehouseShelfManage,
      permissionCode.warehouseSupplierManage,
    ],
  },
  {
    path: '/access',
    title: '权限与白名单',
    icon: TeamOutlined,
    permission: [
      permissionCode.mpAllowlistView,
      permissionCode.sysUserManage,
      permissionCode.sysRoleManage,
      permissionCode.sysMenuManage,
    ],
  },
  {
    path: '/excel',
    title: '台账导入导出',
    icon: FileExcelOutlined,
    permission: [
      permissionCode.sampleExportXlsx,
      permissionCode.sampleImportXlsx,
      permissionCode.excelTemplateDownload,
    ],
  },
  {
    path: '/audit',
    title: '操作日志',
    icon: AuditOutlined,
    permission: permissionCode.auditLogView,
  },
  {
    path: '/scan',
    title: '扫码查询',
    icon: ScanOutlined,
    permission: permissionCode.sampleListView,
  },
];
const Shell = defineComponent({
  setup() {
    const items = computed(() => navigation.filter((item) => session.can(item.permission)));
    const selected = computed(() => {
      const current = [...navigation]
        .reverse()
        .find((item) => router.currentRoute.value.path.startsWith(item.path));
      return [current?.path ?? '/samples'];
    });
    const title = computed(() => router.currentRoute.value.meta.title ?? '森澈物料 ERP');
    async function logout() {
      await session.logout();
      router.replace('/login');
    }
    return { items, selected, title, logout, session };
  },
  template: `
    <a-layout class="admin-shell">
      <a-layout-sider width="232" breakpoint="lg" collapsed-width="64" class="admin-sider">
        <div class="brand"><span class="brand-mark">S</span><span class="brand-name">森澈物料 ERP</span></div>
        <a-menu theme="dark" mode="inline" :selected-keys="selected" @click="event => $router.push(event.key)">
          <a-menu-item v-for="item in items" :key="item.path">
            <template #icon><component :is="item.icon" /></template>{{ item.title }}
          </a-menu-item>
        </a-menu>
        <a class="legacy-link" href="/mini/legacy.html">兼容旧版</a>
      </a-layout-sider>
      <a-layout>
        <a-layout-header class="admin-header">
          <div><div class="header-eyebrow">SENCHE / WORKSPACE</div><h1>{{ title }}</h1></div>
          <div class="header-account"><span>{{ session.name }}</span><a-button size="small" @click="logout">退出</a-button></div>
        </a-layout-header>
        <a-layout-content class="admin-content"><router-view /></a-layout-content>
      </a-layout>
    </a-layout>`,
});
const Root = defineComponent({
  components: { Shell },
  template: '<Shell v-if="!$route.meta.public" /><router-view v-else />',
});
createApp(Root).use(Antd).use(router).mount('#app');
