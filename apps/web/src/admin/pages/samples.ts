import type { Summary } from '../dossier.ts';
import DossierList from '../components/dossier-list.ts';
import { samplePages } from '../sample-pages.ts';
import { computed, defineComponent, onMounted, reactive, ref, watch } from 'vue';
import { useRouter } from 'vue-router';
import { transitionSample } from './sample-transition.ts';
import { message } from 'ant-design-vue';
import {
  permissionCode,
  inventoryStatusOptions,
  inventoryStatusLabels,
  sampleListStage,
  sampleListStageOptions,
  sampleStageMatches,
  meetingOutcomeLabels,
} from '@senche/constants';
import { request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { Option, Page, Receipt, Sample } from '../model.ts';
import { statusColor } from '../model.ts';
import SampleEditor from './sample-editor.ts';
import PageHeader from '../components/page-header.ts';
import DataTable from '../components/data-table.ts';
import { formatSampleTime } from '../sample-format.ts';

const blindRoles = new Set(['pricing_food', 'pricing_nonfood', 'quality_control']);

export default defineComponent({
  components: { DossierList, SampleEditor, PageHeader, DataTable },
  setup() {
    const independent = ref<boolean>();
    const refreshKey = ref(0);
    const router = useRouter();
    const sourceRows = ref<Sample[]>([]),
      shelves = ref<Option[]>([]),
      categories = ref<Option[]>([]),
      suppliers = ref<Option[]>([]),
      users = ref<Option[]>([]),
      owners = ref<Option[]>([]);
    const loading = ref(false),
      pool = ref(false),
      editing = ref<Sample>(),
      creating = ref(false),
      editorKey = ref(0),
      serverBlind = ref(false);
    const selectedKeys = ref<string[]>([]),
      reassignVisible = ref(false);
    const filters = reactive({
      keyword: '',
      stage: undefined as string | undefined,
      inventory: undefined as string | undefined,
      categoryId: undefined as string | undefined,
      supplierId: undefined as string | undefined,
      submitterId: undefined as string | undefined,
      ownerId: undefined as string | undefined,
      from: '',
      to: '',
      fromUserId: '',
      toUserId: '',
    });
    const statusOptions = computed(() => sampleListStageOptions(sourceRows.value, filters.stage));
    const rows = computed(() =>
      sourceRows.value.filter(
        (row) =>
          sampleStageMatches(row, filters.stage || '') &&
          (!filters.inventory || row.inventoryStatus === filters.inventory),
      ),
    );
    const can = session.can;
    const blind = computed(
      () =>
        serverBlind.value ||
        Boolean(session.state.profile?.roleIds.some((role) => blindRoles.has(role))),
    );
    const dossierSelection = ref<Summary[]>([]);
    function startTransfer(items: Summary[]) {
      dossierSelection.value = items;
      filters.fromUserId = items[0]?.ownerId || '';
      filters.toUserId = '';
      reassignVisible.value = true;
    }
    const selectedRows = computed(() =>
      independent.value
        ? dossierSelection.value
        : rows.value.filter((row) => selectedKeys.value.includes(row.id)),
    );
    const columns = computed(() => [
      { title: '样品名', key: 'sample', width: 240, fixed: 'left' as const },
      ...(can(permissionCode.sampleRecordReassign) && !blind.value
        ? [{ title: '选择', key: 'select', width: 48, fixed: 'left' as const }]
        : []),
      { title: '产品编码', key: 'productCode', width: 180 },
      { title: '品类', key: 'category', width: 140 },
      { title: '业务阶段 / 入库状态', key: 'status', width: 170 },
      { title: '实收 / 申报', key: 'progress', width: 180 },
      ...(!blind.value ? [{ title: '待入库 / 在库', key: 'stock', width: 140 }] : []),
      ...(!blind.value ? [{ title: '负责人', key: 'owner', width: 150 }] : []),
      { title: '更新时间', key: 'updatedAt', width: 180 },
      { title: '操作', key: 'actions', width: 250, fixed: 'right' as const },
    ]);
    const ownerOptions = computed(() =>
      (users.value.length ? users.value : owners.value).map((row) => ({
        value: row.id,
        label: row.name,
      })),
    );
    async function options() {
      [shelves.value, categories.value, suppliers.value] = await Promise.all([
        request<{ rows: Option[] }>('master/shelves/lookup').then((data) => data.rows),
        request<{ rows: Option[] }>('master/categories/lookup').then((data) => data.rows),
        request<{ rows: Option[] }>('master/suppliers/lookup').then((data) => data.rows),
      ]);
      if (can(permissionCode.sysUserManage))
        users.value = (
          await request<Page<Option>>('rbac/users', { params: { pageSize: 200 } })
        ).rows;
    }
    const queryError = ref('');
    const currentPage = ref(1);
    watch(
      () => [
        filters.keyword,
        filters.stage,
        filters.inventory,
        filters.categoryId,
        filters.supplierId,
        filters.submitterId,
        filters.ownerId,
        filters.from,
        filters.to,
        pool.value,
      ],
      () => {
        currentPage.value = 1;
        selectedKeys.value = [];
      },
    );
    function query() {
      currentPage.value = 1;
      if (
        can(permissionCode.sampleRecordDelete) &&
        ['淘汰', 'meeting:eliminated'].includes(filters.stage || '')
      )
        pool.value = true;
      return load();
    }
    function changePage(page: number) {
      currentPage.value = page;
    }
    let revision = 0;
    async function load() {
      const current = ++revision;
      loading.value = true;
      queryError.value = '';
      try {
        const path = pool.value ? 'samples/pool' : 'samples';
        const { categoryId, supplierId, keyword, ownerId, submitterId, from, to } = filters;
        const data = await samplePages((page, pageSize) =>
          request<Page<Sample>>(path, {
            params: {
              categoryId,
              supplierId,
              keyword,
              ownerId,
              submitterId,
              from,
              to,
              page,
              pageSize,
            },
          }).then((result) => {
            if (page === 1 && current === revision) serverBlind.value = Boolean(result.blind);
            return result;
          }),
        );
        if (current !== revision) return;
        sourceRows.value = data;
        if (!blind.value) {
          const known = new Map(owners.value.map((row) => [row.id, row]));
          for (const row of data) {
            if (row.ownerId && !known.has(row.ownerId))
              known.set(row.ownerId, { id: row.ownerId, name: row.ownerName || row.ownerId });
          }
          owners.value = [...known.values()];
        }
        selectedKeys.value = [];
      } catch (cause) {
        if (current !== revision) return;
        sourceRows.value = [];
        selectedKeys.value = [];
        queryError.value = cause instanceof Error && cause.message ? cause.message : '样品加载失败';
      } finally {
        if (current === revision) loading.value = false;
      }
    }
    function reset() {
      Object.assign(filters, {
        keyword: '',
        stage: undefined,
        inventory: undefined,
        categoryId: undefined,
        supplierId: undefined,
        submitterId: undefined,
        ownerId: undefined,
        from: '',
        to: '',
      });
      return query();
    }
    function open(row: Sample) {
      return router.push({ name: 'SampleDetail', params: { id: row.id } });
    }
    function openInbound(row: Sample) {
      return router.push({ name: 'SampleDetail', params: { id: row.id }, hash: '#inventory' });
    }
    function edit(row: Sample) {
      editing.value = row;
      editorKey.value++;
    }
    function saved() {
      creating.value = false;
      if (independent.value) {
        refreshKey.value++;
        return;
      }
      editing.value = undefined;
      return load();
    }
    function transition(row: Sample, action: 'archive' | 'restart') {
      transitionSample(row, action, load);
    }
    const parcelOpen = ref(false),
      saving = ref(false);
    const parcel = reactive({ trackingNumber: '', quantity: 1, note: '' });
    async function receiveParcel() {
      if (saving.value || !parcel.trackingNumber.trim()) return message.warning('请输入快递单号');
      saving.value = true;
      try {
        const batch = await request<Receipt>('inbound/receipts', {
          method: 'POST',
          body: { ...parcel, trackingNumber: parcel.trackingNumber.trim() },
        });
        parcelOpen.value = false;
        Object.assign(parcel, { trackingNumber: '', quantity: 1, note: '' });
        message.success(batch.sampleId ? '已按运单匹配样品并登记' : '已登记，请在样品详情认领');
        if (batch.sampleId) await load();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '登记失败');
      } finally {
        saving.value = false;
      }
    }
    function toggle(id: string) {
      selectedKeys.value = selectedKeys.value.includes(id)
        ? selectedKeys.value.filter((key) => key !== id)
        : [...selectedKeys.value, id];
    }
    async function reassign() {
      if (saving.value) return;
      const { fromUserId, toUserId } = filters;
      const selected = selectedRows.value;
      if (!selected.length) return message.warning('请选择需要转派的样品');
      if (
        !fromUserId ||
        !toUserId ||
        fromUserId === toUserId ||
        selected.some((row) => row.ownerId !== fromUserId)
      )
        return message.warning('请核对原负责人和接收人，所选样品须归属同一负责人');
      saving.value = true;
      let done = 0;
      try {
        while (done < selected.length) {
          const samples = selected
            .slice(done, done + 200)
            .map(({ id, version }) => ({ id, version }));
          const { ids } = await request<{ ids: string[] }>('samples/reassign', {
            method: 'POST',
            body: { fromUserId, toUserId, samples },
          });
          const checked = new Set(ids);
          if (checked.size !== samples.length || samples.some((row) => !checked.has(row.id)))
            throw new Error('回执不完整，请核对剩余样品');
          done += samples.length;
        }
        message.success('已完成转派 ' + done + ' 条');
      } catch (cause) {
        message.error(
          '已核实 ' + done + ' 条。' + (cause instanceof Error ? cause.message : '转派失败'),
        );
      } finally {
        saving.value = false;
        reassignVisible.value = false;
        if (independent.value) refreshKey.value++;
        else await load();
      }
    }
    function progressPercent(row: Sample) {
      const expected = row.expectedQuantity ?? row.material?.quantity ?? 0;
      if (!expected) return 0;
      return Math.min(100, Math.round(((row.actualReceivedQuantity ?? 0) / expected) * 100));
    }
    onMounted(async () => {
      try {
        await options();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '筛选项加载失败');
      }
    });
    function mode(enabled: boolean, items: Summary[] = []) {
      if (enabled && !blind.value && !can(permissionCode.sysUserManage)) {
        const known = new Map(owners.value.map((row) => [row.id, row]));
        for (const row of items) {
          if (row.ownerId && row.owner)
            known.set(row.ownerId, { id: row.ownerId, name: row.owner });
        }
        owners.value = [...known.values()];
      }
      independent.value = enabled;
      if (!enabled) void load();
    }
    return {
      independent,
      refreshKey,
      startTransfer,
      mode,
      permissionCode,
      columns,
      queryError,
      currentPage,
      changePage,
      query,
      rows,
      shelves,
      categories,
      suppliers,
      users,
      loading,
      pool,
      editing,
      creating,
      editorKey,
      selectedKeys,
      reassignVisible,
      parcelOpen,
      parcel,
      saving,
      receiveParcel,
      filters,
      selectedRows,
      can,
      blind,
      sampleListStage,
      meetingOutcomeLabels,
      inventoryStatusLabels,
      inventoryStatusOptions,
      statusColor,
      statusOptions,
      ownerOptions,
      tableScroll: { x: 1500 },
      load,
      reset,
      open,
      openInbound,
      edit,
      saved,
      transition,
      reassign,
      toggle,
      progressPercent,
      formatSampleTime,
    };
  },
  template: `
    <div class="page-stack">
      <dossier-list :can-export="!blind&&can(permissionCode.sampleExportXlsx)" :key="refreshKey" :categories="categories" :suppliers="suppliers" :owners="ownerOptions" :blind="blind"
        :can-archive="can(permissionCode.sampleRecordDelete) && !blind" :can-transfer="can(permissionCode.sampleRecordReassign) && !blind"
        @transfer="startTransfer" @mode="mode"><a-button v-if="can(permissionCode.sampleRecordCreate)" type="primary" @click="creating=true">新增样品</a-button></dossier-list>
      <template v-if="independent===false">
      <page-header kicker="SAMPLE WORKSPACE"  title="样品列表" description="按阶段、品类、批次和负责人定位样品，进入详情办理当前任务。">
        <a-button v-if="can(permissionCode.inboundReceive)&&!blind" @click="parcelOpen=true">登记快递</a-button>
        <a-button v-if="can(permissionCode.sampleRecordReassign)&&!blind" @click="reassignVisible = true">批量转派</a-button>
        <a-button @click="load" :loading="loading">刷新</a-button>
        <a-button v-if="can(permissionCode.sampleRecordCreate)" type="primary" @click="creating = true">+ 新增样品</a-button>
      </page-header>
      <a-card :bordered="false" class="filter-card">
        <a-form layout="inline" aria-label="样品筛选" @submit.prevent="query">
          <a-form-item label="关键字"><a-input v-model:value="filters.keyword" name="keyword" allow-clear placeholder="样品名 / 产品编码" /></a-form-item>
          <a-form-item label="当前阶段"><a-select v-model:value="filters.stage" name="stage" allow-clear placeholder="全部阶段" :options="statusOptions" /></a-form-item>
          <a-form-item label="入库状态"><a-select v-model:value="filters.inventory" name="inventory" allow-clear placeholder="全部入库状态" :options="inventoryStatusOptions" /></a-form-item>
          <a-form-item label="品类"><a-select v-model:value="filters.categoryId" name="categoryId" allow-clear placeholder="全部品类" :options="categories.map(row => ({ value: row.id, label: row.name }))" /></a-form-item>
          <a-form-item v-if="!blind && can(permissionCode.sysUserManage)" label="原提报人"><a-select v-model:value="filters.submitterId" allow-clear show-search option-filter-prop="label" placeholder="全部提报人" :options="ownerOptions" /></a-form-item>
          <a-form-item v-if="!blind" label="负责人"><a-select v-model:value="filters.ownerId" name="ownerId" allow-clear show-search option-filter-prop="label" placeholder="全部负责人" :options="ownerOptions" /></a-form-item>
          <a-form-item v-if="!blind" label="供应商"><a-select v-model:value="filters.supplierId" name="supplierId" allow-clear placeholder="全部供应商" :options="suppliers.map(row => ({ value: row.id, label: row.name }))" /></a-form-item>
          <a-form-item label="更新时间">
            <div class="date-range">
              <a-input v-model:value="filters.from" name="from" type="date" aria-label="更新开始日期" />
              <span class="date-range-sep">至</span>
              <a-input v-model:value="filters.to" name="to" type="date" aria-label="更新结束日期" />
            </div>
          </a-form-item>
          <a-form-item v-if="can(permissionCode.sampleRecordDelete)" label="资源范围"><a-radio-group v-model:value="pool" @change="load"><a-radio-button :value="false">活跃样品</a-radio-button><a-radio-button :value="true">归档样品</a-radio-button></a-radio-group></a-form-item>
          <a-form-item class="filter-actions"><a-space><a-button type="primary" html-type="submit">查询</a-button><a-button @click="reset">重置</a-button></a-space></a-form-item>
        </a-form>
      </a-card>
      <a-alert v-if="queryError" type="error" show-icon :message="queryError">
        <template #action><a-button size="small" @click="query">重试</a-button></template>
      </a-alert>
      <data-table v-else :pagination="{ current: currentPage, pageSize: 50, onChange: changePage }" title="样品列表" :description="rows.length + ' 条授权记录'" :columns="columns" :rows="rows" :loading="loading" :scroll="tableScroll">
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'select'"><input type="checkbox" :checked="selectedKeys.includes(record.id)" @change="toggle(record.id)" :aria-label="'选择' + record.name" /></template>
          <template v-else-if="column.key === 'sample'"><a-button type="link" class="sample-name-link" @click="open(record)">{{ record.name }}</a-button><code>{{ record.code }}</code></template>
          <template v-else-if="column.key === 'productCode'"><code>{{ record.productCode || record.code }}</code></template>
          <template v-else-if="column.key === 'category'">{{ record.categoryName || record.categoryId || '—' }}</template>
          <template v-else-if="column.key === 'status'"><a-space wrap :size="4"><a-tag v-if="sampleListStage(record)" color="blue">{{sampleListStage(record)}}</a-tag><a-tag v-if="record.meetingOutcome" :color="record.meetingOutcome==='returned' ? 'orange' : undefined">{{meetingOutcomeLabels[record.meetingOutcome]}}</a-tag><a-tag v-if="record.inventoryStatus" :color="statusColor[record.inventoryStatus]">{{ inventoryStatusLabels[record.inventoryStatus] }}</a-tag></a-space></template>
          <template v-else-if="column.key === 'progress'"><div v-if="record.actualReceivedQuantity != null" class="batch-progress"><a-progress :percent="progressPercent(record)" :show-info="false" size="small" /><span>{{ record.actualReceivedQuantity }} / {{ record.expectedQuantity ?? record.material?.quantity ?? '—' }}</span></div><span v-else>—</span></template>
          <template v-else-if="column.key === 'stock'">{{record.pendingInboundQuantity ?? '—'}} / {{record.currentStockQuantity ?? '—'}}</template>
          <template v-else-if="column.key === 'owner'">{{ record.ownerName || record.ownerId || '—' }}</template>
          <template v-else-if="column.key === 'updatedAt'">{{ formatSampleTime(record.updatedAt) }}</template>
          <template v-else-if="column.key === 'actions'"><div class="table-actions">
            <a-button type="link" @click="open(record)">查看详情</a-button>
            <a-button v-if="!pool && !blind && (can(permissionCode.inboundReceive) || can(permissionCode.inboundConfirm))" type="link" @click="openInbound(record)">收样/入库</a-button>
            <a-button v-if="can(permissionCode.sampleRecordUpdate) && !pool && !blind" type="link" @click="edit(record)">编辑</a-button>
            <a-button v-if="can(permissionCode.sampleRecordDelete) && !pool" type="link" danger @click="transition(record, 'archive')">归档</a-button>
            <a-button v-if="can(permissionCode.sampleRecordDelete) && pool" type="link" @click="transition(record, 'restart')">重新启用</a-button>
          </div></template>
        </template>
      </data-table></template>
      <sample-editor v-if="editing || creating" :key="editorKey" :sample="editing" :shelves="shelves" :categories="categories" :suppliers="suppliers" @saved="saved" @close="editing = undefined; creating = false" />
      <a-modal v-model:open="parcelOpen" title="按运单登记快递" :confirm-loading="saving" @ok="receiveParcel">
        <p>自动匹配已有样品，未匹配的快递可在样品详情认领。</p>
        <a-form layout="vertical">
          <a-form-item label="快递单号" required><a-input v-model:value="parcel.trackingNumber" /></a-form-item>
          <a-form-item label="实收件数" required><a-input-number v-model:value="parcel.quantity" :min="1" :max="10000" :precision="0" /></a-form-item>
          <a-form-item label="备注"><a-input v-model:value="parcel.note" :maxlength="500" /></a-form-item>
        </a-form>
      </a-modal>
      <a-modal v-model:open="reassignVisible" title="批量转派现负责人" @ok="reassign" :confirm-loading="saving">
        <p>已选择 {{ selectedRows.length }} 条样品。原提报人保持不变，仅调整现负责人。</p>
        <a-form layout="vertical">
          <a-form-item label="原负责人"><a-select v-model:value="filters.fromUserId" :options="ownerOptions" placeholder="请选择离职或已撤权买手" /></a-form-item>
          <a-form-item label="新负责人"><a-select v-model:value="filters.toUserId" :options="ownerOptions" placeholder="请选择新负责人" /></a-form-item>
        </a-form>
      </a-modal>
    </div>`,
});
