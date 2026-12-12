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
  dept_id?: string;
  status?: string;
  role_ids?: string[];
  data_scope?: string;
  menu_ids?: string[];
  type?: string;
  client_scope?: string;
  parent_id?: string;
  code?: string;
  user_id?: string;
  expires_at?: string;
  created_at?: string;
  created_by?: string;
  redeemed_at?: string;
  revoked_at?: string;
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
    const tab = ref<Resource>('users'),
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
      dept_id: undefined,
      status: 'active',
      role_ids: [] as string[],
      username: '',
      password: '',
      data_scope: 'SELF',
      menu_ids: [] as string[],
      type: 'C',
      client_scope: 'web',
      parent_id: undefined,
    });
    const inviteVisible = ref(false),
      inviteUser = ref<Row>(),
      inviteRows = ref<Row[]>([]),
      inviteCode = ref(''),
      inviteExpiry = ref(''),
      inviteBusy = ref(false);
    async function loadOptions() {
      if (session.can(permissionCode.sysRoleManage))
        roles.value = (await request<Page<Row>>('rbac/roles', { params: { pageSize: 200 } })).rows;
      if (session.can(permissionCode.sysUserManage))
        departments.value = (
          await request<Page<Row>>('rbac/departments', { params: { pageSize: 200 } })
        ).rows;
      if (session.can(permissionCode.sysMenuManage))
        menus.value = (await request<Page<Row>>('rbac/menus', { params: { pageSize: 200 } })).rows;
    }
    async function load() {
      loading.value = true;
      try {
        rows.value = (
          await request<Page<Row>>('rbac/' + tab.value, { params: { pageSize: 200 } })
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
        name: row?.name ?? '',
        dept_id: row?.dept_id,
        status: row?.status ?? 'active',
        role_ids: [...(row?.role_ids ?? [])],
        username: '',
        password: '',
        data_scope: row?.data_scope ?? 'SELF',
        menu_ids: [...(row?.menu_ids ?? [])],
        type: row?.type ?? 'C',
        client_scope: row?.client_scope ?? 'web',
        parent_id: row?.parent_id,
      });
      visible.value = true;
    }
    async function save() {
      try {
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
    async function loadInvites() {
      if (!inviteUser.value) return;
      inviteRows.value = (
        await request<{ rows: Row[] }>(`rbac/users/${inviteUser.value.id}/invitations`)
      ).rows;
    }
    async function openInvites(row: Row) {
      inviteUser.value = row;
      inviteCode.value = '';
      inviteExpiry.value = '';
      inviteVisible.value = true;
      inviteBusy.value = true;
      try {
        await loadInvites();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '邀请记录加载失败');
      } finally {
        inviteBusy.value = false;
      }
    }
    function closeInvites() {
      inviteVisible.value = false;
      inviteCode.value = '';
      inviteUser.value = undefined;
      inviteRows.value = [];
    }
    async function createInvite() {
      if (!inviteUser.value) return;
      inviteBusy.value = true;
      try {
        const created = await request<Row>(`rbac/users/${inviteUser.value.id}/invitations`, {
          method: 'POST',
          body: inviteExpiry.value
            ? { expires_at: new Date(inviteExpiry.value).toISOString() }
            : {},
          retry: false,
        });
        inviteCode.value = created.code ?? '';
        await loadInvites();
        message.success('邀请码已生成，仅本次显示');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '邀请码生成失败');
      } finally {
        inviteBusy.value = false;
      }
    }
    function revokeInvite(row: Row) {
      Modal.confirm({
        title: '撤销邀请码？',
        content: '撤销后，该邀请码不能再被核销。',
        async onOk() {
          await request(`rbac/invitations/${row.id}/revoke`, {
            method: 'POST',
            body: { version: row.version },
          });
          message.success('邀请已撤销');
          await loadInvites();
        },
      });
    }
    function unbindWechat(row: Row) {
      Modal.confirm({
        title: '解绑微信？',
        content: `${row.name ?? row.id} 的下一次小程序请求将要求重新邀请准入。`,
        async onOk() {
          await request(`rbac/users/${row.id}/unbind-wechat`, {
            method: 'POST',
            body: { version: row.version },
          });
          message.success('已解绑');
          await load();
        },
      });
    }
    onMounted(async () => {
      await loadOptions();
      await load();
    });
    const columns = computed(() => [
      { title: '名称', key: 'name', width: 220 },
      ...(tab.value === 'users'
        ? [
            { title: '角色', dataIndex: 'role_ids', key: 'roles', width: 200 },
            { title: '状态', dataIndex: 'status', key: 'status', width: 100 },
          ]
        : []),
      ...(tab.value === 'roles'
        ? [{ title: '数据范围', dataIndex: 'data_scope', key: 'scope', width: 170 }]
        : []),
      ...(tab.value === 'menus' ? [{ title: '类型 / 端', key: 'type', width: 150 }] : []),
      { title: '版本', dataIndex: 'version', key: 'version', width: 80 },
      {
        title: '操作',
        key: 'actions',
        width: tab.value === 'users' ? 390 : 250,
        fixed: 'right' as const,
      },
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
      inviteVisible,
      inviteUser,
      inviteRows,
      inviteCode,
      inviteExpiry,
      inviteBusy,
      load,
      edit,
      save,
      remove,
      openInvites,
      closeInvites,
      createInvite,
      revokeInvite,
      unbindWechat,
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
      <page-header kicker="ACCESS CONTROL" title="权限与邀请" description="用户、角色、部门和一次性微信邀请由服务端实时判定。">
        <a-button @click="load">刷新</a-button>
      </page-header>
      <a-card :bordered="false" class="filter-card">
        <a-tabs v-model:active-key="tab" @change="load">
          <a-tab-pane v-if="can(permissionCode.sysUserManage)" key="users" tab="用户" />
          <a-tab-pane v-if="can(permissionCode.sysRoleManage)" key="roles" tab="角色" />
          <a-tab-pane v-if="can(permissionCode.sysMenuManage)" key="menus" tab="菜单" />
          <a-tab-pane v-if="can(permissionCode.sysUserManage)" key="departments" tab="部门" />
        </a-tabs>
        <a-space wrap class="filter-actions">
          <a-button v-if="can(resourcePermissions[tab])" type="primary" @click="edit()">新增{{ tab === 'users' ? '用户' : tab === 'roles' ? '角色' : tab === 'menus' ? '菜单' : '部门' }}</a-button>
        </a-space>
      </a-card>
      <data-table title="权限配置记录" :columns="columns" :rows="rows" :loading="loading">
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'name'">{{ record.name || record.id }}</template>
          <template v-else-if="column.key === 'status'"><a-tag :color="record.status === 'active' ? 'green' : 'default'">{{ record.status === 'active' ? '启用' : '停用' }}</a-tag></template>
          <template v-else-if="column.key === 'actions'" class="table-actions">
            <a-button v-if="can(resourcePermissions[tab])" type="link" @click="edit(record)">编辑</a-button>
            <template v-if="tab === 'users'">
              <a-button type="link" @click="openInvites(record)">邀请</a-button>
              <a-button type="link" @click="unbindWechat(record)">解绑微信</a-button>
            </template>
            <a-button v-if="can(resourcePermissions[tab])" type="link" danger @click="remove(record)">删除</a-button>
          </template>
        </template>
      </data-table>
      <a-modal v-model:open="visible" :title="editing ? '编辑记录' : '新增记录'" @ok="save">
        <a-form layout="vertical">
          <a-form-item v-if="!editing" label="记录 ID（可选）"><a-input v-model:value="form.id" /></a-form-item>
          <a-form-item label="名称" required><a-input v-model:value="form.name" /></a-form-item>
          <a-form-item v-if="tab === 'users' || tab === 'departments'" :label="tab === 'departments' ? '上级部门' : '部门'">
            <a-select v-if="tab !== 'departments'" v-model:value="form.dept_id" :options="deptOptions" />
            <a-input v-else v-model:value="form.parent_id" />
          </a-form-item>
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
      <a-modal :open="inviteVisible" :title="(inviteUser?.name || inviteUser?.id) + ' · 微信邀请'" :footer="null" @cancel="closeInvites">
        <a-space direction="vertical" style="width:100%">
          <a-alert v-if="inviteCode" type="success" show-icon message="邀请码仅本次显示，请通过可信渠道交付">
            <template #description><a-typography-paragraph copyable :content="inviteCode" style="word-break:break-all">{{ inviteCode }}</a-typography-paragraph></template>
          </a-alert>
          <a-space>
            <a-input v-model:value="inviteExpiry" type="datetime-local" placeholder="有效期（默认 7 天）" />
            <a-button type="primary" :loading="inviteBusy" @click="createInvite">生成邀请码</a-button>
          </a-space>
          <a-table :data-source="inviteRows" :loading="inviteBusy" :pagination="false" row-key="id" size="small">
            <a-table-column title="有效期" data-index="expires_at" />
            <a-table-column title="状态" key="state">
              <template #default="{ record }">{{ record.redeemed_at ? '已使用' : record.revoked_at ? '已撤销' : '待使用' }}</template>
            </a-table-column>
            <a-table-column title="操作" key="actions">
              <template #default="{ record }"><a-button v-if="!record.redeemed_at && !record.revoked_at" type="link" danger @click="revokeInvite(record)">撤销</a-button></template>
            </a-table-column>
          </a-table>
        </a-space>
      </a-modal>
    </div>`,
});
