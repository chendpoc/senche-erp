import { computed, defineComponent, reactive, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { message, Modal } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { ApiError, request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import { samplePages } from '../sample-pages.ts';
import type {
  Option,
  Page,
  Sample,
  SampleBatch,
  SampleWorkspace,
  WorkflowAction,
  WorkflowView,
} from '../model.ts';
import { statusColor, statusLabel } from '../model.ts';
import { displaySampleStatus, formatSampleTime, workflowActionLabels } from '../sample-format.ts';
import PageHeader from '../components/page-header.ts';
import SampleFlowCanvas from '../components/sample-flow-canvas.ts';
import SampleTimeline from '../components/sample-timeline.ts';
import SampleWorkflowForm from '../components/sample-workflow-form.ts';
import SampleEditor from './sample-editor.ts';

const batchStateLabels: Record<SampleBatch['state'], string> = {
  pending: '待入库',
  late: '补到待入库',
  quarantined: '异常隔离',
  confirmed: '已入库',
  voided: '已作废',
};

export default defineComponent({
  components: { PageHeader, SampleFlowCanvas, SampleTimeline, SampleWorkflowForm, SampleEditor },
  setup() {
    const route = useRoute(),
      router = useRouter();
    const samples = ref<Sample[]>([]),
      selected = ref<string>(),
      workspace = ref<SampleWorkspace>(),
      workflow = ref<WorkflowView>(),
      loading = ref(false),
      workflowLoading = ref(false),
      choosing = ref(false),
      denied = ref(false),
      workflowError = ref(''),
      editing = ref(false),
      editorKey = ref(0),
      busy = ref('');
    const categories = ref<Option[]>([]),
      shelves = ref<Option[]>([]),
      suppliers = ref<Option[]>([]),
      users = ref<Option[]>([]);
    const receive = reactive({ quantity: 1, state: 'pending', note: '' });
    const confirm = reactive({
      receiptBatchId: undefined as string | undefined,
      shelfId: undefined as string | undefined,
    });
    const sampleId = computed(() => (typeof route.params.id === 'string' ? route.params.id : ''));
    const sample = computed(() => workspace.value?.sample);
    const pendingBatches = computed(
      () =>
        workspace.value?.batches.filter((batch) => ['pending', 'late'].includes(batch.state)) ?? [],
    );
    const workflowUsers = computed(() => {
      if (users.value.length || workspace.value?.blind) return users.value;
      const current = sample.value;
      return current?.ownerId
        ? [{ id: current.ownerId, name: current.ownerName || current.ownerId }]
        : [];
    });
    const can = session.can;
    let revision = 0;
    async function loadChoices() {
      choosing.value = true;
      try {
        samples.value = await samplePages((page, pageSize) =>
          request<Page<Sample>>('samples', { params: { page, pageSize } }),
        );
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '样品选项加载失败');
      } finally {
        choosing.value = false;
      }
    }
    function open(id: string) {
      if (id) router.push({ name: 'SampleDetail', params: { id } });
    }
    async function loadReferences() {
      try {
        [categories.value, shelves.value, suppliers.value] = await Promise.all([
          request<{ rows: Option[] }>('master/categories/lookup').then((data) => data.rows),
          request<{ rows: Option[] }>('master/shelves/lookup').then((data) => data.rows),
          request<{ rows: Option[] }>('master/suppliers/lookup').then((data) => data.rows),
        ]);
        if (can(permissionCode.sysUserManage))
          users.value = (
            await request<Page<Option>>('rbac/users', { params: { pageSize: 200 } })
          ).rows;
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '表单引用数据加载失败');
      }
    }
    async function loadWorkspace() {
      if (!sampleId.value) return;
      const current = revision;
      loading.value = true;
      denied.value = false;
      try {
        const data = await request<SampleWorkspace>(`samples/${sampleId.value}/workspace`);
        if (current !== revision) return;
        workspace.value = data;
        if (!pendingBatches.value.some((batch) => batch.id === confirm.receiptBatchId))
          confirm.receiptBatchId = pendingBatches.value[0]?.id;
      } catch (cause) {
        if (current === revision) {
          denied.value = cause instanceof ApiError && [403, 404].includes(cause.status);
          workspace.value = undefined;
        }
        throw cause;
      } finally {
        if (current === revision) loading.value = false;
      }
    }
    async function loadWorkflow() {
      if (!sampleId.value) return;
      const current = revision;
      workflowLoading.value = true;
      workflowError.value = '';
      try {
        workflow.value =
          (await request<WorkflowView | null>(`samples/${sampleId.value}/workflow`)) ?? undefined;
      } catch (cause) {
        if (current === revision) {
          workflow.value = undefined;
          workflowError.value = cause instanceof Error ? cause.message : '当前节点表单加载失败';
        }
      } finally {
        if (current === revision) workflowLoading.value = false;
      }
    }
    async function refresh() {
      const results = await Promise.allSettled([loadWorkspace(), loadWorkflow()]);
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
    async function initialLoad() {
      try {
        await refresh();
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '样品详情加载失败');
      }
    }
    async function operationFailed(cause: unknown, fallback: string) {
      if (cause instanceof ApiError && cause.status === 409) {
        message.warning('数据已被他人更新，请刷新后再操作');
        await refresh().catch(() => undefined);
      } else {
        message.error(cause instanceof Error ? cause.message : fallback);
      }
    }
    async function runWorkflow(input: {
      actionType: WorkflowAction;
      payload: Record<string, unknown>;
      comment?: string;
    }) {
      if (busy.value || !workflow.value) return;
      busy.value = 'workflow';
      try {
        await request(`samples/${sampleId.value}/workflow`, {
          method: 'POST',
          body: {
            sampleId: sampleId.value,
            nodeKey: workflow.value.nodeKey,
            expectedVersion: workflow.value.expectedVersion,
            ...input,
          },
        });
        message.success(workflowActionLabels[input.actionType] + '成功');
        await refresh();
      } catch (cause) {
        await operationFailed(cause, '流程操作失败');
      } finally {
        busy.value = '';
      }
    }
    async function submitReceive() {
      if (busy.value || !sample.value) return;
      busy.value = 'receive';
      try {
        await request('inbound/receipts', {
          method: 'POST',
          body: {
            sampleId: sample.value.id,
            quantity: receive.quantity,
            state: receive.state,
            note: receive.note || undefined,
          },
        });
        message.success('收样登记已完成');
        receive.note = '';
        await refresh();
      } catch (cause) {
        await operationFailed(cause, '收样登记失败');
      } finally {
        busy.value = '';
      }
    }
    async function submitConfirm() {
      const batch = pendingBatches.value.find((item) => item.id === confirm.receiptBatchId);
      if (busy.value || !batch || !confirm.shelfId)
        return message.warning('请选择待入库批次和目标货位');
      busy.value = 'confirm';
      try {
        await request('inbound/confirm', {
          method: 'POST',
          body: {
            receiptBatchId: batch.id,
            version: batch.version,
            shelfId: confirm.shelfId,
          },
        });
        message.success('确认入库完成');
        confirm.receiptBatchId = undefined;
        confirm.shelfId = undefined;
        await refresh();
      } catch (cause) {
        await operationFailed(cause, '确认入库失败');
      } finally {
        busy.value = '';
      }
    }
    function transition(action: 'archive' | 'restart') {
      const current = sample.value;
      if (!current || busy.value) return;
      Modal.confirm({
        title: action === 'archive' ? '归档样品？' : '重新启用样品？',
        content: current.name,
        async onOk() {
          busy.value = action;
          try {
            await request(`samples/${current.id}/${action}`, {
              method: 'POST',
              body: { version: current.version },
            });
            message.success('状态已更新');
            await refresh();
          } catch (cause) {
            await operationFailed(cause, '状态更新失败');
          } finally {
            busy.value = '';
          }
        },
      });
    }
    function edit() {
      editing.value = true;
      editorKey.value++;
    }
    async function saved() {
      editing.value = false;
      await refresh();
    }
    async function downloadAttachment(fileId: string) {
      try {
        const result = await request<{ url: string }>('attachments/url', {
          params: { key: fileId },
        });
        window.open(result.url, '_blank', 'noopener,noreferrer');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '附件地址获取失败');
      }
    }
    watch(
      sampleId,
      (id) => {
        revision++;
        selected.value = undefined;
        denied.value = false;
        workspace.value = undefined;
        workflow.value = undefined;
        editing.value = false;
        busy.value = '';
        if (id) {
          initialLoad();
          loadReferences();
        } else loadChoices();
      },
      { immediate: true },
    );
    return {
      permissionCode,
      sampleId,
      samples,
      selected,
      workspace,
      sample,
      workflow,
      loading,
      workflowLoading,
      choosing,
      denied,
      workflowError,
      editing,
      editorKey,
      busy,
      categories,
      shelves,
      suppliers,
      workflowUsers,
      receive,
      confirm,
      pendingBatches,
      can,
      open,
      refresh,
      initialLoad,
      runWorkflow,
      submitReceive,
      submitConfirm,
      transition,
      edit,
      saved,
      downloadAttachment,
      statusColor,
      statusLabel,
      batchStateLabels,
      displaySampleStatus,
      formatSampleTime,
      batchColumns: [
        { title: '批次', key: 'id', width: 210 },
        { title: '数量', key: 'quantity', width: 70 },
        { title: '状态', key: 'state', width: 110 },
        { title: '货位', key: 'shelf', width: 120 },
        { title: '收样时间', key: 'receivedAt', width: 170 },
      ],
    };
  },
  template: `
    <div class="page-stack">
      <template v-if="!sampleId">
        <page-header kicker="SAMPLE DETAIL" title="选择样品" description="按样品名或产品编码搜索，选中后进入对应样品详情。" />
        <a-card :bordered="false" class="sample-picker-card">
          <a-form layout="vertical" aria-label="选择样品">
            <a-form-item label="样品" required>
              <a-select v-model:value="selected" :loading="choosing" show-search option-filter-prop="label"
                :options="samples.map(row => ({ value: row.id, label: row.name + ' / ' + (row.productCode || row.code) }))"
                placeholder="输入样品名或产品编码" not-found-content="没有匹配的授权样品" @change="open" />
            </a-form-item>
          </a-form>
        </a-card>
      </template>
      <template v-else>
        <page-header kicker="SAMPLE DETAIL" :title="sample?.name || '样品详情'" :description="sample ? (sample.productCode || sample.code) : '正在读取样品工作台'">
          <a-button @click="$router.push('/samples')">返回列表</a-button>
          <a-button v-if="sample" @click="initialLoad" :loading="loading || workflowLoading">刷新</a-button>
        </page-header>
        <a-result v-if="denied && !loading" status="403" title="无权限查看此样品" sub-title="样品不存在，或当前账号没有该样品的数据权限。">
          <template #extra><a-button type="primary" @click="$router.push('/samples/detail')">重新选择样品</a-button></template>
        </a-result>
        <a-spin v-if="!workspace && loading" class="detail-loading" />
        <template v-if="workspace && sample">
          <a-card :bordered="false" class="flow-card">
            <div class="panel-title"><div><h3>状态节点流程</h3><p>只读展示完整流程，当前阶段自动高亮。</p></div>
              <a-space class="flow-legend"><a-tag color="green">已完成</a-tag><a-tag color="blue">当前阶段</a-tag><a-tag>未到达</a-tag></a-space>
            </div>
            <sample-flow-canvas :flow="workspace.flow" />
          </a-card>
          <div class="sample-detail-grid">
            <a-card :bordered="false" class="timeline-card">
              <div class="panel-title"><div><h3>状态操作时间轴</h3><p>最新记录置顶，操作人按盲审规则脱敏。</p></div></div>
              <sample-timeline :events="workspace.timeline" />
            </a-card>
            <div class="sample-detail-main">
              <a-card :bordered="false" class="work-card">
                <div class="panel-title"><div><h3>基础信息</h3><p>数据版本 v{{ sample.version }}，写操作将校验此版本。</p></div>
                  <a-space>
                    <a-button v-if="can(permissionCode.sampleRecordUpdate) && !workspace.blind && !sample.archivedAt" @click="edit">补录 / 修改信息</a-button>
                    <a-button v-if="can(permissionCode.sampleRecordDelete) && !sample.archivedAt" danger @click="transition('archive')">归档</a-button>
                    <a-button v-if="can(permissionCode.sampleRecordDelete) && sample.archivedAt" @click="transition('restart')">重新启用</a-button>
                  </a-space>
                </div>
                <a-descriptions bordered :column="2" size="small">
                  <a-descriptions-item label="样品名">{{ sample.name }}</a-descriptions-item>
                  <a-descriptions-item label="产品编码">{{ sample.productCode || sample.code }}</a-descriptions-item>
                  <a-descriptions-item label="品类">{{ sample.categoryName || sample.categoryId || '—' }}</a-descriptions-item>
                  <a-descriptions-item label="当前状态"><a-tag :color="statusColor[displaySampleStatus(sample)]">{{ statusLabel[displaySampleStatus(sample)] || displaySampleStatus(sample) }}</a-tag></a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind" label="负责人">{{ sample.ownerName || sample.ownerId || '—' }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind" label="供应商">{{ sample.supplier || sample.supplierId || '—' }}</a-descriptions-item>
                  <a-descriptions-item label="批次进度">{{ sample.receivedQuantity || 0 }} / {{ sample.expectedQuantity ?? sample.material?.quantity ?? '—' }}</a-descriptions-item>
                  <a-descriptions-item label="货位">{{ shelves.find(row => row.id === sample.shelfId)?.name || sample.shelfId || '未分配' }}</a-descriptions-item>
                  <a-descriptions-item label="提报方式">{{ sample.deliveryMode === 'courier' ? '快递寄样' : '现场提报' }}</a-descriptions-item>
                  <a-descriptions-item label="更新时间">{{ formatSampleTime(sample.updatedAt) }}</a-descriptions-item>
                  <a-descriptions-item label="标签"><a-tag v-for="tag in sample.tags" :key="tag">{{ tag }}</a-tag><span v-if="!sample.tags?.length">—</span></a-descriptions-item>
                  <a-descriptions-item label="核实状态">{{ sample.verified ? '已核实' : '未核实' }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind && sample.material?.parameters" label="产品参数" :span="2">{{ sample.material.parameters }}</a-descriptions-item>
                  <a-descriptions-item v-if="!workspace.blind && sample.material?.notes" label="补充说明" :span="2">{{ sample.material.notes }}</a-descriptions-item>
                </a-descriptions>
              </a-card>
              <a-card :bordered="false" class="work-card" :loading="workflowLoading && !workflow">
                <a-alert v-if="workflowError" type="warning" show-icon :message="workflowError" />
                <sample-workflow-form v-else-if="workflow" :sample-id="sampleId" :workflow="workflow"
                  :categories="categories" :shelves="shelves" :users="workflowUsers" :busy="busy === 'workflow'" @run="runWorkflow" />
                <a-empty v-else description="此样品尚未绑定可办理流程，当前展示仓储状态。" />
              </a-card>
              <a-card :bordered="false" class="work-card">
                <div class="panel-title"><div><h3>状态操作</h3><p>按当前角色与批次状态展示可执行动作。</p></div></div>
                <div v-if="can(permissionCode.inboundReceive) && !sample.archivedAt" class="operation-section">
                  <h4>收样登记</h4>
                  <a-form layout="inline" @submit.prevent="submitReceive">
                    <a-form-item label="实收件数" required><a-input-number v-model:value="receive.quantity" :min="1" :max="10000" /></a-form-item>
                    <a-form-item label="到货状态"><a-select v-model:value="receive.state" :options="[{ value: 'pending', label: '已收样待入库' }, { value: 'late', label: '补到待上架' }, { value: 'quarantined', label: '异常隔离' }]" /></a-form-item>
                    <a-form-item label="备注"><a-input v-model:value="receive.note" :maxlength="500" /></a-form-item>
                    <a-button type="primary" html-type="submit" :loading="busy === 'receive'">登记收样</a-button>
                  </a-form>
                </div>
                <div v-if="can(permissionCode.inboundConfirm) && pendingBatches.length && !sample.archivedAt" class="operation-section">
                  <h4>确认入库</h4>
                  <a-form layout="inline" @submit.prevent="submitConfirm">
                    <a-form-item label="待入库批次" required><a-select v-model:value="confirm.receiptBatchId" :options="pendingBatches.map(row => ({ value: row.id, label: row.id + ' / ' + row.quantity + ' 件' }))" /></a-form-item>
                    <a-form-item label="目标货位" required><a-select v-model:value="confirm.shelfId" :options="shelves.map(row => ({ value: row.id, label: row.name }))" placeholder="请选择货位" /></a-form-item>
                    <a-button type="primary" html-type="submit" :loading="busy === 'confirm'">确认入库</a-button>
                  </a-form>
                </div>
                <a-alert v-if="!can(permissionCode.inboundReceive) && !can(permissionCode.inboundConfirm) && !workflow?.allowedActions.length" type="info" show-icon message="当前账号没有可执行的仓储操作。" />
              </a-card>
              <a-card :bordered="false" class="work-card">
                <div class="panel-title"><div><h3>批次入库</h3><p>{{ workspace.batches.length }} 条收样批次记录</p></div></div>
                <a-table :columns="batchColumns" :data-source="workspace.batches" :pagination="false" :scroll="{ x: 720 }" size="small" row-key="id">
                  <template #bodyCell="{ column, record }">
                    <template v-if="column.key === 'id'"><code>{{ record.id }}</code></template>
                    <template v-else-if="column.key === 'quantity'">{{ record.quantity }}</template>
                    <template v-else-if="column.key === 'state'"><a-tag :color="record.state === 'confirmed' ? 'green' : record.state === 'quarantined' ? 'red' : 'gold'">{{ batchStateLabels[record.state] }}</a-tag></template>
                    <template v-else-if="column.key === 'shelf'">{{ shelves.find(row => row.id === record.shelfId)?.name || record.shelfId || '—' }}</template>
                    <template v-else-if="column.key === 'receivedAt'">{{ formatSampleTime(record.receivedAt) }}</template>
                  </template>
                </a-table>
              </a-card>
              <a-card :bordered="false" class="work-card">
                <div class="panel-title"><div><h3>附件信息</h3><p>{{ workspace.attachments.length }} 个样品资料附件</p></div></div>
                <a-empty v-if="!workspace.attachments.length" description="暂无附件" />
                <div v-for="file in workspace.attachments" :key="file.id" class="attachment-row">
                  <a-tag>{{ file.kind === 'qualification' ? '资质' : '资料' }}</a-tag><code>{{ file.fileId }}</code>
                  <a-button type="link" @click="downloadAttachment(file.fileId)">查看</a-button>
                </div>
              </a-card>
            </div>
          </div>
        </template>
        <sample-editor v-if="editing && sample" :key="editorKey" :sample="sample" :shelves="shelves" :categories="categories" :suppliers="suppliers"
          @saved="saved" @close="editing = false" />
      </template>
    </div>`,
});
