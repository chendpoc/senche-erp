import { computed, defineComponent, onMounted, reactive, ref } from 'vue';
import { message, Modal } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { Option, Page } from '../model.ts';
import PageHeader from '../components/page-header.ts';
import DataTable from '../components/data-table.ts';

type Resource = 'users' | 'roles' | 'menus' | 'departments';
interface Row extends Option {
  phone_masked?: string;
  preset_name?: string;
  dept_id?: string;
  preset_role_ids?: string[];
  active?: boolean;
  expires_at?: string;
  bound_user_id?: string;
  status?: string;
  role_ids?: string[];
  data_scope?: string;
  menu_ids?: string[];
  type?: string;
  client_scope?: string;
  parent_id?: string;
}
const resourcePermissions: Record<Resource, string> = {
  users: permissionCode.sysUserManage,
  roles: permissionCode.sysRoleManage,
  menus: permissionCode.sysMenuManage,
  departments: permissionCode.sysUserManage,
};
export default defineComponent({
  components: { PageHeader, DataTable },
  setup() {
    const tab = ref<'allowlist' | Resource>('allowlist'),
      rows = ref<Row[]>([]),
      loading = ref(false),
      visible = ref(false),
      editing = ref<Row>();
    const roles = ref<Row[]>([]),
      departments = ref<Row[]>([]),
      menus = ref<Row[]>([]);
    const form = reactive({
      id: '',
      name: '',
      phone: '',
      dept_id: undefined,
      preset_role_ids: [] as string[],
      expires_at: '',
      status: 'active',
      role_ids: [] as string[],
      username: '',
      password: '',
      data_scope: 'SELF',
      menu_ids: [] as string[],
      type: 'C',
      client_scope: 'web',
      parent_id: undefined,
      active: true,
    });
    const importText = ref('');
    const resource = computed(() => (tab.value === 'allowlist' ? null : tab.value));
    async function loadOptions() {
      if (session.can(permissionCode.sysRoleManage))
        roles.value = (await request<Page<Row>>('rbac/roles', { params: { pageSize: 200 } })).rows;
      else roles.value = (await request<{ roles: Row[] }>('allowlist/options')).roles;
      if (session.can(permissionCode.sysUserManage))
        departments.value = (
          await request<Page<Row>>('rbac/departments', { params: { pageSize: 200 } })
        ).rows;
      else
        departments.value = (
          await request<{ departments: Row[] }>('allowlist/options')
        ).departments;
      if (session.can(permissionCode.sysMenuManage))
        menus.value = (await request<Page<Row>>('rbac/menus', { params: { pageSize: 200 } })).rows;
    }
    async function load() {
      loading.value = true;
      try {
        rows.value = (
          await request<Page<Row>>(tab.value === 'allowlist' ? 'allowlist' : 'rbac/' + tab.value, {
            params: { pageSize: 200 },
          })
        ).rows;
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '权限数据加载失败');
      } finally {
        loading.value = false;
      }
    }
    function edit(row?: Row) {
      editing.value = row;
      Object.assign(form, {
        id: row?.id ?? '',
        name: row?.name ?? row?.preset_name ?? '',
        phone: '',
        dept_id: row?.dept_id,
        preset_role_ids: [...(row?.preset_role_ids ?? row?.role_ids ?? [])],
        expires_at: row?.expires_at ?? '',
        status: row?.status ?? 'active',
        role_ids: [...(row?.role_ids ?? [])],
        username: '',
        password: '',
        data_scope: row?.data_scope ?? 'SELF',
        menu_ids: [...(row?.menu_ids ?? [])],
        type: row?.type ?? 'C',
        client_scope: row?.client_scope ?? 'web',
        parent_id: row?.parent_id,
        active: row?.active ?? true,
      });
      visible.value = true;
    }
    async function save() {
      try {
        if (tab.value === 'allowlist') {
          const body = {
            name: form.name,
            dept_id: form.dept_id,
            preset_role_ids: form.preset_role_ids,
            ...(form.expires_at ? { expires_at: new Date(form.expires_at).toISOString() } : {}),
          };
          if (editing.value)
            await request('allowlist/' + editing.value.id, {
              method: 'PATCH',
              body: { ...body, active: form.active, version: editing.value.version },
            });
          else await request('allowlist', { method: 'POST', body: { ...body, phone: form.phone } });
        } else {
          const resource = tab.value;
          let body: Record<string, unknown>;
          if (resource === 'users')
            body = {
              name: form.name,
              dept_id: form.dept_id,
              status: form.status,
              role_ids: form.role_ids,
              ...(form.username ? { username: form.username } : {}),
              ...(form.password ? { password: form.password } : {}),
            };
          else if (resource === 'roles')
            body = { name: form.name, data_scope: form.data_scope, menu_ids: form.menu_ids };
          else if (resource === 'menus')
            body = {
              name: form.name,
              parent_id: form.parent_id,
              type: form.type,
              client_scope: form.client_scope,
            };
          else body = { name: form.name, parent_id: form.parent_id };
          if (editing.value)
            await request(`rbac/${resource}/${editing.value.id}`, {
              method: 'PATCH',
              body: { ...body, version: editing.value.version },
            });
          else
            await request('rbac/' + resource, {
              method: 'POST',
              body: { ...body, ...(form.id ? { id: form.id } : {}) },
            });
        }
        message.success('已保存');
        visible.value = false;
        await load();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '保存失败');
      }
    }
    function remove(row: Row) {
      Modal.confirm({
        title: '确认删除？',
        content: row.name ?? row.id,
        async onOk() {
          await request(`rbac/${tab.value}/${row.id}`, {
            method: 'DELETE',
            body: { version: row.version },
          });
          message.success('已删除');
          await load();
        },
      });
    }
    function allowlistAction(row: Row, action: 'revoke' | 'unbind-wechat' | 'rebind-phone') {
      const body: Record<string, unknown> = { version: row.version };
      if (action === 'rebind-phone') body.phone = form.phone;
      Modal.confirm({
        title:
          action === 'revoke'
            ? '停用并撤销准入？'
            : action === 'unbind-wechat'
              ? '解绑微信？'
              : '换绑手机号？',
        content:
          action === 'rebind-phone'
            ? '请先在编辑窗口填写新手机号，再点击换绑。'
            : (row.preset_name ?? row.phone_masked),
        async onOk() {
          await request(`allowlist/${row.id}/${action}`, { method: 'POST', body });
          message.success('操作已完成');
          await load();
        },
      });
    }
    async function batchImport() {
      try {
        await request('allowlist/batch-import', {
          method: 'POST',
          body: {
            format: 'csv',
            content: importText.value,
            dept_id: form.dept_id ?? departments.value[0]?.id,
            preset_role_ids: form.preset_role_ids.length
              ? form.preset_role_ids
              : roles.value[0]
                ? [roles.value[0].id]
                : [],
          },
        });
        message.success('批量导入已完成');
        importText.value = '';
        await load();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '批量导入失败');
      }
    }
    onMounted(async () => {
      await loadOptions();
      await load();
    });
    const columns = computed(() => [
      ...(tab.value === 'allowlist'
        ? [{ title: '手机号', dataIndex: 'phone_masked', key: 'phone', width: 150 }]
        : []),
      { title: tab.value === 'allowlist' ? '预设姓名' : '名称', key: 'name', width: 220 },
      ...(tab.value === 'allowlist'
        ? [
            { title: '绑定状态', key: 'bound', width: 110 },
            { title: '有效期', dataIndex: 'expires_at', key: 'expires', width: 190 },
          ]
        : []),
      ...(tab.value === 'users'
        ? [{ title: '角色', dataIndex: 'role_ids', key: 'roles', width: 200 }]
        : []),
      ...(tab.value === 'roles'
        ? [{ title: '数据范围', dataIndex: 'data_scope', key: 'scope', width: 170 }]
        : []),
      ...(tab.value === 'menus' ? [{ title: '类型 / 端', key: 'type', width: 150 }] : []),
      { title: '版本', dataIndex: 'version', key: 'version', width: 80 },
      { title: '操作', key: 'actions', width: 250, fixed: 'right' as const },
    ]);
    return {
      permissionCode,
      columns,
      tab,
      rows,
      loading,
      visible,
      editing,
      roles,
      departments,
      menus,
      form,
      importText,
      resource,
      load,
      edit,
      save,
      remove,
      allowlistAction,
      batchImport,
      can: session.can,
      resourcePermissions,
      roleOptions: computed(() => roles.value.map((row) => ({ value: row.id, label: row.name }))),
      deptOptions: computed(() =>
        departments.value.map((row) => ({ value: row.id, label: row.name })),
      ),
      menuOptions: computed(() => menus.value.map((row) => ({ value: row.id, label: row.name }))),
    };
  },
  template: `
    <div class="page-stack">
      <page-header kicker="ACCESS CONTROL" title="权限与白名单" description="角色、菜单、部门和微信准入由服务端实时判定。">
        <a-button @click="load">刷新</a-button>
      </page-header>
      <a-card :bordered="false" class="filter-card">
        <a-tabs v-model:active-key="tab" @change="load">
          <a-tab-pane key="allowlist" tab="微信白名单" />
          <a-tab-pane v-if="can(permissionCode.sysUserManage)" key="users" tab="用户" />
          <a-tab-pane v-if="can(permissionCode.sysRoleManage)" key="roles" tab="角色" />
          <a-tab-pane v-if="can(permissionCode.sysMenuManage)" key="menus" tab="菜单" />
          <a-tab-pane v-if="can(permissionCode.sysUserManage)" key="departments" tab="部门" />
        </a-tabs>
        <a-space wrap class="filter-actions">
          <template v-if="tab === 'allowlist'">
            <a-button v-if="can(permissionCode.mpAllowlistManage)" type="primary" @click="edit()">新增白名单</a-button>
            <a-input v-model:value="importText" placeholder="批量导入：每行一个手机号" style="max-width:320px" />
            <a-button v-if="can(permissionCode.mpAllowlistManage)" @click="batchImport">批量导入</a-button>
          </template>
          <a-button v-else-if="can(resourcePermissions[resource])" type="primary" @click="edit()">新增{{ tab === 'users' ? '用户' : tab === 'roles' ? '角色' : tab === 'menus' ? '菜单' : '部门' }}</a-button>
        </a-space>
      </a-card>
      <data-table :title="tab === 'allowlist' ? '微信准入记录' : '权限配置记录'" :columns="columns" :rows="rows" :loading="loading">
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'name'">{{ record.name || record.preset_name || record.id }}</template>
          <template v-else-if="column.key === 'bound'"><a-tag :color="record.bound_user_id ? 'green' : 'default'">{{ record.bound_user_id ? '已绑定' : '未绑定' }}</a-tag></template>
          <template v-else-if="column.key === 'actions'" class="table-actions">
            <template v-if="tab === 'allowlist'">
              <a-button v-if="can(permissionCode.mpAllowlistManage)" type="link" @click="edit(record)">编辑</a-button>
              <a-button v-if="can(permissionCode.mpAllowlistManage)" type="link" @click="allowlistAction(record, 'rebind-phone')">换绑</a-button>
              <a-button v-if="can(permissionCode.mpAllowlistManage)" type="link" @click="allowlistAction(record, 'unbind-wechat')">解绑</a-button>
              <a-button v-if="can(permissionCode.mpAllowlistManage)" type="link" danger @click="allowlistAction(record, 'revoke')">撤权</a-button>
            </template>
            <template v-else><a-button v-if="can(resourcePermissions[resource])" type="link" @click="edit(record)">编辑</a-button><a-button v-if="can(resourcePermissions[resource])" type="link" danger @click="remove(record)">删除</a-button></template>
          </template>
        </template>
      </data-table>
      <a-modal v-model:open="visible" :title="editing ? '编辑记录' : '新增记录'" @ok="save">
        <a-form layout="vertical">
          <a-form-item v-if="tab !== 'allowlist' && !editing" label="记录 ID（可选）"><a-input v-model:value="form.id" /></a-form-item>
          <a-form-item v-if="tab === 'allowlist'" :label="editing ? '新手机号（换绑时填写）' : '手机号'" :required="!editing"><a-input v-model:value="form.phone" /></a-form-item>
          <a-form-item :label="tab === 'allowlist' ? '预设姓名' : '名称'" required><a-input v-model:value="form.name" /></a-form-item>
          <a-form-item v-if="tab === 'allowlist' || tab === 'users' || tab === 'departments'" :label="tab === 'departments' ? '上级部门' : '部门'">
            <a-select v-if="tab !== 'departments'" v-model:value="form.dept_id" :options="deptOptions" />
            <a-input v-else v-model:value="form.parent_id" />
          </a-form-item>
          <a-form-item v-if="tab === 'allowlist'" label="预设角色"><a-select v-model:value="form.preset_role_ids" mode="multiple" :options="roleOptions" /></a-form-item>
          <a-form-item v-if="tab === 'allowlist'" label="有效期"><a-input v-model:value="form.expires_at" type="datetime-local" /></a-form-item>
          <a-form-item v-if="tab === 'allowlist' && editing" label="启用状态"><a-switch v-model:checked="form.active" /></a-form-item>
          <a-form-item v-if="tab === 'users'" label="角色"><a-select v-model:value="form.role_ids" mode="multiple" :options="roleOptions" /></a-form-item>
          <a-form-item v-if="tab === 'users'" label="状态"><a-select v-model:value="form.status" :options="[{ value: 'active', label: '启用' }, { value: 'disabled', label: '停用' }]" /></a-form-item>
          <a-form-item v-if="tab === 'users' && !editing" label="登录账号"><a-input v-model:value="form.username" /></a-form-item>
          <a-form-item v-if="tab === 'users' && !editing" label="初始密码"><a-input v-model:value="form.password" type="password" /></a-form-item>
          <a-form-item v-if="tab === 'roles'" label="数据范围"><a-select v-model:value="form.data_scope" :options="['ALL','DEPT_AND_CHILD','DEPT','SELF','CUSTOM'].map(value => ({ value, label: value }))" /></a-form-item>
          <a-form-item v-if="tab === 'roles'" label="菜单权限"><a-select v-model:value="form.menu_ids" mode="multiple" :options="menuOptions" /></a-form-item>
          <template v-if="tab === 'menus'">
            <a-form-item label="上级菜单"><a-input v-model:value="form.parent_id" /></a-form-item>
            <a-form-item label="类型"><a-select v-model:value="form.type" :options="[{ value: 'M', label: '目录' }, { value: 'C', label: '菜单' }, { value: 'F', label: '按钮/接口' }]" /></a-form-item>
            <a-form-item label="客户端"><a-select v-model:value="form.client_scope" :options="[{ value: 'web', label: 'Web' }, { value: 'miniprogram', label: '小程序' }, { value: 'both', label: '双端' }]" /></a-form-item>
          </template>
        </a-form>
      </a-modal>
    </div>`,
});
