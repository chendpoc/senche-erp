import { computed, defineComponent, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { message, Modal } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { Option, Page } from '../model.ts';
import MemberInvites from '../components/member-invites.ts';
import PageHeader from '../components/page-header.ts';
import DataTable from '../components/data-table.ts';

const scopeNames = {
  ALL: '全部数据',
  DEPT_AND_CHILD: '本部门及下级',
  DEPT: '本部门',
  SELF: '仅本人',
  CUSTOM: '自定义',
};
type Resource = 'users' | 'roles' | 'menus';
interface Row extends Option {
  phone_masked?: string;
  profile?: {
    name?: string;
    phone?: string;
    department?: string;
    position?: string;
    complete?: boolean;
    updatedAt?: string;
  };
  username?: string;
  wechat_bound?: boolean;
  dept_id?: string;
  status?: string;
  role_ids?: string[];
  inbound_confirm?: boolean;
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
};
export default defineComponent({
  components: { MemberInvites, PageHeader, DataTable },
  setup() {
    const rolePage = useRoute().name === 'Roles';
    const tab = ref<Resource>(
        rolePage ? (session.can(permissionCode.sysRoleManage) ? 'roles' : 'menus') : 'users',
      ),
      rows = ref<Row[]>([]),
      loading = ref(false),
      visible = ref(false),
      editing = ref<Row>();
    const fixedRoleIds = ['external_buyer', 'internal_buyer', 'warehouse_manager', 'super_admin'];
    const fixedRoles = computed(
      () =>
        tab.value === 'roles' &&
        rows.value.length === fixedRoleIds.length &&
        rows.value.every((row) => fixedRoleIds.includes(row.id)),
    );
    const roles = ref<Row[]>([]),
      menus = ref<Row[]>([]);
    const form = reactive({
      id: '',
      name: '',
      status: 'active',
      role_ids: [] as string[],
      inbound_confirm: false,
      username: '',
      password: '',
      data_scope: 'SELF',
      menu_ids: [] as string[],
      type: 'C',
      client_scope: 'web',
      parent_id: undefined,
    });
    const passwordUser = ref<Row>();
    const newPassword = ref('');
    const resetting = ref(false);
    async function resetPassword() {
      const user = passwordUser.value;
      if (!user || resetting.value) return;
      if (newPassword.value.length < 10) return message.warning('新密码至少 10 位');
      resetting.value = true;
      try {
        await request('rbac/users/' + encodeURIComponent(user.id) + '/reset-password', {
          method: 'POST',
          body: { version: user.version, password: newPassword.value },
        });
        passwordUser.value = undefined;
        newPassword.value = '';
        message.success('密码已重置');
        await load();
      } catch (error) {
        message.error(error instanceof Error ? error.message : '密码重置失败');
      } finally {
        resetting.value = false;
      }
    }
    const inviteVisible = ref(false),
      inviteUser = ref<Row>(),
      inviteRows = ref<Row[]>([]),
      inviteCode = ref(''),
      inviteExpiry = ref(''),
      inviteBusy = ref(false);
    async function allRows(resource: Resource) {
      const result: Row[] = [];
      for (let page = 1; ; page++) {
        const data = await request<Page<Row>>('rbac/' + resource, {
          params: { page, pageSize: 200 },
        });
        result.push(...data.rows);
        if (!data.hasMore) return result;
      }
    }
    async function loadOptions() {
      if (!rolePage && session.can(permissionCode.sysRoleManage))
        roles.value = await allRows('roles');
      if (rolePage && tab.value !== 'menus' && session.can(permissionCode.sysMenuManage))
        menus.value = await allRows('menus');
    }
    async function load() {
      const selected = tab.value;
      loading.value = true;
      rows.value = [];
      try {
        const items = await allRows(selected);
        if (selected !== tab.value) return;
        rows.value =
          selected === 'roles'
            ? [...items].sort(
                (a, b) =>
                  (fixedRoleIds.includes(a.id) ? fixedRoleIds.indexOf(a.id) : 4) -
                  (fixedRoleIds.includes(b.id) ? fixedRoleIds.indexOf(b.id) : 4),
              )
            : items;
        if (selected === 'menus') menus.value = items;
        if (selected === 'roles') roles.value = items;
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '权限数据加载失败');
      } finally {
        if (selected === tab.value) loading.value = false;
      }
    }
    function edit(row?: Row) {
      editing.value = row;
      Object.assign(form, {
        id: row?.id ?? '',
        name: row?.name ?? '',
        status: row?.status ?? 'active',
        role_ids: [...(row?.role_ids ?? [])],
        inbound_confirm: row?.inbound_confirm ?? false,
        username: row?.username ?? '',
        password: '',
        data_scope: row?.data_scope ?? 'SELF',
        menu_ids: [...(row?.menu_ids ?? [])],
        type: row?.type ?? 'C',
        client_scope: row?.client_scope ?? 'web',
        parent_id: row?.parent_id,
      });
      visible.value = true;
    }
    const canGrantInbound = computed(
      () =>
        tab.value === 'users' &&
        form.role_ids.includes('internal_buyer') &&
        rows.value
          .find((row) => row.id === session.state.profile?.userId)
          ?.role_ids?.includes('super_admin'),
    );
    async function save() {
      try {
        const resource = tab.value;
        let body: Record<string, unknown>;
        if (resource === 'users')
          body = {
            name: form.name,
            dept_id: editing.value?.dept_id ?? null,
            status: form.status,
            role_ids: form.role_ids,
            ...(canGrantInbound.value &&
            form.inbound_confirm !== (editing.value?.inbound_confirm ?? false)
              ? { inbound_confirm: form.inbound_confirm }
              : {}),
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
    onMounted(() =>
      Promise.all([loadOptions(), load()]).catch((error) => message.error(error.message)),
    );
    const columns = computed(() => [
      { title: '名称', key: 'name', width: 220 },
      ...(tab.value === 'users'
        ? [
            { title: '角色', dataIndex: 'role_ids', key: 'roles', width: 200 },
            { title: '手机号', key: 'phone', width: 130 },
            { title: '部门 / 岗位', key: 'profileMeta', width: 170 },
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
        width: tab.value === 'users' ? 440 : 250,
        fixed: 'right' as const,
      },
    ]);
    return {
      permissionCode,
      canGrantInbound,
      columns,
      rolePage,
      tab,
      rows,
      loading,
      visible,
      editing,
      roles,
      menus,
      form,
      passwordUser,
      newPassword,
      resetting,
      resetPassword,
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
      fixedRoles,
      scopeNames,
      scopeOptions: Object.entries(scopeNames).map(([value, label]) => ({ value, label })),
      roleOptions: computed(() => roles.value.map((row) => ({ value: row.id, label: row.name }))),
      menuOptions: computed(() => menus.value.map((row) => ({ value: row.id, label: row.name }))),
    };
  },
  template: `
    <div class="page-stack">
      <page-header :title="rolePage ? '角色与权限' : '成员与邀请'">
        <a-button v-if="can(resourcePermissions[tab]) && !fixedRoles" type="primary" @click="edit()">+ 新增{{ tab === 'users' ? '用户' : tab === 'roles' ? '角色' : '菜单' }}</a-button>
        <member-invites v-if="tab==='users' && can(permissionCode.sysUserManage)"/>
        <a-button @click="load">刷新</a-button>
      </page-header>
      <a-card :bordered="false" class="filter-card">
        <a-tabs v-model:active-key="tab" @change="load">
          <a-tab-pane v-if="!rolePage && can(permissionCode.sysUserManage)" key="users" tab="用户" />
          <a-tab-pane v-if="rolePage && can(permissionCode.sysRoleManage)" key="roles" tab="角色" />
          <a-tab-pane v-if="rolePage && can(permissionCode.sysMenuManage)" key="menus" tab="菜单" />
        </a-tabs>
      </a-card>
      <data-table :scroll="{ x: tab==='users' ? 1320 : 720 }" :pagination="{ pageSize: 30 }" :columns="columns" :rows="rows" :loading="loading">
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'name'"><a-button type="link" @click="edit(record)">{{ record.name || record.id }}</a-button></template>
          <template v-else-if="column.key === 'roles'">{{ record.role_ids?.map(id=>roles.find(role=>role.id===id)?.name??id).join('、') || '—' }}</template>
          <template v-else-if="column.key === 'scope'">{{scopeNames[record.data_scope] || record.data_scope}}</template>
          <template v-else-if="column.key === 'type'">{{ record.type }} · {{record.client_scope}}</template>
          <template v-else-if="column.key === 'phone'">{{ record.profile?.phone || '—' }}</template>
          <template v-else-if="column.key === 'profileMeta'">{{ [record.profile?.department, record.profile?.position].filter(Boolean).join(' / ') || '—' }}</template>
          <template v-else-if="column.key === 'status'"><a-tag :color="record.status === 'active' ? 'green' : 'default'">{{ record.status === 'active' ? '启用' : '停用' }}</a-tag></template>
          <template v-else-if="column.key === 'actions'" class="table-actions">
            <a-button v-if="can(resourcePermissions[tab])" type="link" @click="edit(record)">编辑</a-button>
            <template v-if="tab === 'users'">
              <a-button type="link" :disabled="!record.username" :title="record.username ? undefined : '该成员尚未设置登录账号，请先编辑补充'" @click="passwordUser=record">重置密码</a-button>
              <a-button type="link" :disabled="record.wechat_bound" :title="record.wechat_bound ? '该成员已绑定微信，无需重复绑定' : undefined" @click="openInvites(record)">绑定微信</a-button>
              <a-button type="link" :disabled="!record.wechat_bound" :title="record.wechat_bound ? undefined : '该成员尚未绑定微信'" @click="unbindWechat(record)">解绑微信</a-button>
            </template>
            <a-button v-if="can(resourcePermissions[tab]) && !fixedRoles" type="link" danger @click="remove(record)">删除</a-button>
          </template>
        </template>
      </data-table>
      <a-modal v-model:open="visible" :title="(editing ? '编辑' : '新增') + ({users:'成员',roles:'角色',menus:'菜单'}[tab]) + (editing ? ' · '+editing.name : '')" @ok="save">
        <a-form layout="vertical">
          <a-form-item v-if="!editing" label="记录 ID（可选）"><a-input v-model:value="form.id" /></a-form-item>
          <a-form-item label="名称" required><a-input v-model:value="form.name" /></a-form-item>
          <template v-if="tab === 'users' && editing?.profile">
            <a-descriptions bordered :column="2" size="small" title="个人信息" style="margin-bottom:16px">
              <a-descriptions-item label="手机号">{{ editing.profile.phone || '—' }}</a-descriptions-item>
              <a-descriptions-item label="部门 / 团队">{{ editing.profile.department || '—' }}</a-descriptions-item>
              <a-descriptions-item label="岗位">{{ editing.profile.position || '—' }}</a-descriptions-item>
              <a-descriptions-item label="更新时间">{{ editing.profile.updatedAt || '—' }}</a-descriptions-item>
            </a-descriptions>
          </template>
          <a-form-item v-if="tab === 'users'" label="角色"><a-select v-model:value="form.role_ids" mode="multiple" :options="roleOptions" /></a-form-item>
          <a-form-item v-if="canGrantInbound" label="确认入库" extra="仅追加内部买手原可见范围内的确认权。关闭后仍保留其他角色已有权限。">
            <a-switch v-model:checked="form.inbound_confirm" />
          </a-form-item>
          <a-form-item v-if="tab === 'users'" label="状态"><a-select v-model:value="form.status" :options="[{ value: 'active', label: '启用' }, { value: 'disabled', label: '停用' }]" /></a-form-item>
          <a-form-item v-if="tab === 'users'" label="登录账号" :extra="editing ? '用于账号密码登录，修改后建议同步重置密码' : '设置后可使用账号密码登录后台'"><a-input v-model:value="form.username" autocomplete="off" /></a-form-item>
          <a-form-item v-if="tab === 'users' && !editing" label="初始密码"><a-input v-model:value="form.password" type="password" /></a-form-item>
          <a-form-item v-if="tab === 'roles'" label="数据范围"><a-select v-model:value="form.data_scope" :options="scopeOptions" /></a-form-item>
          <a-form-item v-if="tab === 'roles'" label="菜单权限"><a-select v-model:value="form.menu_ids" mode="multiple" :options="menuOptions" /></a-form-item>
          <template v-if="tab === 'menus'">
            <a-form-item label="上级菜单"><a-input v-model:value="form.parent_id" /></a-form-item>
            <a-form-item label="类型"><a-select v-model:value="form.type" :options="[{ value: 'M', label: '目录' }, { value: 'C', label: '菜单' }, { value: 'F', label: '按钮/接口' }]" /></a-form-item>
            <a-form-item label="客户端"><a-select v-model:value="form.client_scope" :options="[{ value: 'web', label: 'Web' }, { value: 'miniprogram', label: '小程序' }, { value: 'both', label: '双端' }]" /></a-form-item>
          </template>
        </a-form>
      </a-modal>
      <a-modal :open="!!passwordUser" :title="'重置密码 · ' + passwordUser?.name" @cancel="passwordUser=undefined; newPassword=''" @ok="resetPassword" :confirm-loading="resetting">
        <a-input v-model:value="newPassword" type="password" autocomplete="new-password" placeholder="请输入 10 至 128 位新密码" :maxlength="128"/>
      </a-modal>
      <a-modal :open="inviteVisible" :title="(inviteUser?.name || inviteUser?.id) + ' · 微信邀请'" :footer="null" @cancel="closeInvites">
        <a-space direction="vertical" style="width:100%">
          <a-descriptions v-if="inviteUser?.profile?.complete" bordered :column="2" size="small" title="成员个人信息">
            <a-descriptions-item label="姓名">{{ inviteUser.profile.name || inviteUser.name }}</a-descriptions-item>
            <a-descriptions-item label="手机号">{{ inviteUser.profile.phone || '—' }}</a-descriptions-item>
            <a-descriptions-item label="部门 / 团队">{{ inviteUser.profile.department || '—' }}</a-descriptions-item>
            <a-descriptions-item label="岗位">{{ inviteUser.profile.position || '—' }}</a-descriptions-item>
          </a-descriptions>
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
            <a-table-column title="核销时间" key="redeemed_at">
              <template #default="{ record }">{{ record.redeemed_at ? new Date(record.redeemed_at).toLocaleString('zh-CN') : '—' }}</template>
            </a-table-column>
            <a-table-column title="操作" key="actions">
              <template #default="{ record }"><a-button v-if="!record.redeemed_at && !record.revoked_at" type="link" danger @click="revokeInvite(record)">撤销</a-button></template>
            </a-table-column>
          </a-table>
        </a-space>
      </a-modal>
    </div>`,
});
