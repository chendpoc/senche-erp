import { computed, defineComponent, reactive, ref } from 'vue';
import { message } from 'ant-design-vue';
import { request } from '../../request/admin-api.ts';

interface InviteUser {
  id: string;
  name: string;
  redeemed_at?: string;
  profile?: {
    name?: string;
    phone?: string;
    department?: string;
    position?: string;
    complete?: boolean;
    updatedAt?: string;
  };
}
interface Invite {
  id: string;
  state: string;
  code?: string;
  expires_at: string;
  max_uses: number;
  used: number;
  remark: string;
  roles: string[];
  users?: InviteUser[];
}
const defaults = () => ({
  roles: [] as string[],
  maxUses: 1,
  minutes: 10,
  sampleExport: false,
  remark: '',
});
const path = 'auth/member-invites';

export default defineComponent({
  setup() {
    const form = reactive(defaults());
    const open = ref(false),
      busy = ref(false),
      tab = ref('create'),
      result = ref<Invite>();
    const rows = ref<Invite[]>([]),
      page = ref(1);
    const roles = ref<{ value: string; label: string; canExport: boolean }[]>([]);
    const canExport = computed(() =>
      roles.value.some((r) => r.canExport && form.roles.includes(r.value)),
    );
    async function run(action: () => Promise<void>) {
      if (busy.value) return;
      busy.value = true;
      try {
        await action();
      } catch (e) {
        message.error(e instanceof Error ? e.message : '邀请操作失败');
      } finally {
        busy.value = false;
      }
    }
    async function load(n: number) {
      const data = await request<{
        rows: Invite[];
        roles: { id: string; name: string; canExport: boolean }[];
      }>(path, {
        params: { offset: (n - 1) * 200 },
      });
      page.value = n;
      rows.value = data.rows;
      roles.value = data.roles.map((r) => ({ value: r.id, label: r.name, canExport: r.canExport }));
      const latest = rows.value.find((r) => r.id === result.value?.id);
      if (latest && result.value) Object.assign(result.value, latest);
    }
    function show() {
      Object.assign(form, defaults());
      result.value = undefined;
      tab.value = 'create';
      open.value = true;
      void run(() => load(1));
    }
    async function create() {
      if (form.roles.length !== 1) return message.warning('请选择角色');
      if (
        !Number.isInteger(form.maxUses) ||
        form.maxUses < 1 ||
        form.maxUses > 10 ||
        !Number.isInteger(form.minutes) ||
        form.minutes < 1 ||
        form.minutes > 1440
      )
        return message.warning('可用人数须为 1–10 的整数，有效期须为 1–1440 分钟的整数');
      await run(async () => {
        result.value = await request<Invite>(path, {
          method: 'POST',
          body: { ...form, sampleExport: canExport.value && form.sampleExport },
          retry: false,
        });
      });
    }
    function revoke(id: string) {
      return run(async () => {
        await request(path + '/' + id + '/revoke', { method: 'POST', body: {}, retry: false });
        if (result.value?.id === id) result.value = undefined;
        await load(page.value);
      });
    }
    async function copy() {
      try {
        await navigator.clipboard.writeText(result.value!.code!);
        message.success('已复制');
      } catch {
        message.warning('请选中邀请码手动复制');
      }
    }
    return {
      form,
      canExport,
      open,
      busy,
      tab,
      result,
      rows,
      roles,
      page,
      show,
      create,
      revoke,
      copy,
      refresh: (n = 1) => run(() => load(n)),
      time: (s: string) => new Date(s).toLocaleString('zh-CN'),
      userLine: (u: InviteUser) => {
        const p = u.profile || {};
        const meta = [p.department, p.position].filter(Boolean).join(' / ');
        return `${u.name} · ${p.phone || '未填手机号'} · ${meta || '未填部门岗位'}`;
      },
      presets: [
        { value: 10, label: '10 分钟' },
        { value: 60, label: '1 小时' },
        { value: 360, label: '6 小时' },
        { value: 1440, label: '24 小时' },
      ],
    };
  },
  template: `
    <a-button @click="show">邀请</a-button>
    <a-modal v-model:open="open" title="邀请新成员" :footer="null" :closable="!busy" :keyboard="!busy" :mask-closable="false" @cancel="result=undefined">
      <a-tabs v-model:active-key="tab" @change="key=>key==='records' && refresh()">
        <a-tab-pane key="create" tab="生成邀请码" :disabled="busy"/>
        <a-tab-pane key="records" tab="邀请记录" :disabled="busy"/>
      </a-tabs>
      <a-spin :spinning="busy">
        <template v-if="tab==='create'">
          <a-space v-if="result" direction="vertical">
            <a-alert message="邀请码仅本次显示，请通过可信渠道发送。" type="success"/>
            <a-space><a-typography-text strong>{{result.code}}</a-typography-text><a-button @click="copy">复制</a-button></a-space>
            <span>到期于 {{time(result.expires_at)}} · 剩余 {{result.max_uses-result.used}} 次</span>
            <a-button @click="result=undefined">继续生成</a-button>
          </a-space>
          <a-form v-else layout="vertical">
            <a-form-item label="角色" required><a-select :value="form.roles[0]" @change="value => form.roles = [value]" :options="roles"/></a-form-item>
            <a-form-item v-if="canExport"><a-checkbox v-model:checked="form.sampleExport">允许导出样品台账</a-checkbox></a-form-item>
            <a-form-item label="可用人数（1–10）" required><a-input-number v-model:value="form.maxUses"/></a-form-item>
            <a-form-item label="有效时长（最长 24 小时）" required>
              <a-space direction="vertical">
                <a-radio-group v-model:value="form.minutes" option-type="button" :options="presets"/>
                <a-space>自定义 <a-input-number v-model:value="form.minutes"/> 分钟</a-space>
              </a-space>
            </a-form-item>
            <a-form-item label="备注"><a-input v-model:value="form.remark" :maxlength="200"/></a-form-item>
            <a-button type="primary" :loading="busy" @click="create">生成邀请码</a-button>
          </a-form>
        </template>
        <template v-else>
          <a-list :data-source="rows" :pagination="{pageSize:8}">
            <template #renderItem="{item}">
              <a-list-item>
                <a-list-item-meta :title="(item.remark || item.id.slice(0,8))+' · '+item.state+' · 已用 '+item.used+'/'+item.max_uses">
                  <template #description>
                    <div>{{ item.roles.map(id=>roles.find(r=>r.value===id)?.label || id).join('、') }} · 到期 {{ time(item.expires_at) }}</div>
                    <div v-for="u in item.users || []" :key="u.id">已加入：{{ userLine(u) }}</div>
                  </template>
                </a-list-item-meta>
                <a-button v-if="['未使用','使用中'].includes(item.state)" danger type="link" @click="revoke(item.id)">作废</a-button>
              </a-list-item>
            </template>
          </a-list>
          <a-space><a-button @click="refresh(page)">刷新</a-button>
            <a-button v-if="page>1" @click="refresh(page-1)">上一批</a-button>
            <a-button v-if="rows.length===200" @click="refresh(page+1)">下一批</a-button>
          </a-space>
        </template>
      </a-spin>
    </a-modal>`,
});
