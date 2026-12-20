import { samplePages } from '../sample-pages.ts';
import { computed, defineComponent, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { message } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { inboundBlocker, batchLabel, pendingReceipts, type Batch } from '../pending-receipts.ts';
import { ApiError, request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { Option, Page, Receipt, Sample } from '../model.ts';
import PageHeader from '../components/page-header.ts';

export default defineComponent({
  components: { PageHeader },
  setup() {
    const route = useRoute();
    const parcelId = ref<string>();
    const samples = ref<Sample[]>([]),
      shelves = ref<Option[]>([]),
      unclaimed = ref<Receipt[]>([]),
      loading = ref(false),
      receiving = ref(false),
      confirming = ref(false);
    const receive = reactive({
      sampleId: undefined,
      trackingNumber: '',
      quantity: 1,
      state: 'pending',
      note: '',
    });
    const confirm = reactive({
      sampleId: undefined as string | undefined,
      receiptBatchId: undefined as string | undefined,
      shelfId: undefined,
      manufacturedOn: '',
      expiresOn: '',
    });
    const batches = ref<Batch[]>([]);
    const reviewStatus = computed(
      () => samples.value.find((row) => row.id === confirm.sampleId)?.reviewStatus,
    );
    const blocker = computed(() =>
      confirm.sampleId
        ? inboundBlocker(
            reviewStatus.value,
            batches.value.find((row) => row.id === confirm.receiptBatchId),
            session.can(permissionCode.workflowNodeApprove),
          )
        : '',
    );
    const reading = ref(false);
    const missing = ref<string[]>([]);
    let revision = 0;
    async function selectSample(sampleId?: string, preferred?: string) {
      const current = ++revision;
      confirm.sampleId = sampleId;
      confirm.receiptBatchId = undefined;
      confirm.shelfId = undefined;
      confirm.manufacturedOn = '';
      confirm.expiresOn = '';
      batches.value = [];
      missing.value = [];
      reading.value = false;
      if (!sampleId || !session.can(permissionCode.inboundConfirm)) return;
      reading.value = true;
      try {
        const rows = await pendingReceipts(sampleId, async (after) => {
          type Preview = Page<Batch> & { missingFields?: string[] };
          const result = await request<Preview>('inbound/receipts', {
            params: { sampleId, limit: 200, after },
          });
          if (current === revision) missing.value = result.missingFields ?? [];
          return result.rows;
        });
        if (current !== revision) return;
        batches.value = rows;
        confirm.receiptBatchId = rows.find((row) => row.id === preferred)?.id;
      } catch (cause) {
        if (current === revision) {
          message.error(cause instanceof Error ? cause.message : '待入库批次加载失败');
        }
      } finally {
        if (current === revision) reading.value = false;
      }
    }
    async function load() {
      loading.value = true;
      try {
        [samples.value, shelves.value, unclaimed.value] = await Promise.all([
          samplePages((page, pageSize) =>
            request<Page<Sample>>('samples', { params: { page, pageSize } }),
          ),
          request<{ rows: Option[] }>('master/shelves/lookup').then((data) => data.rows),
          session.can(permissionCode.inboundClaim)
            ? request<{ rows: Receipt[] }>('inbound/unclaimed').then((data) => data.rows)
            : Promise.resolve([]),
        ]);
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '入库信息加载失败');
      } finally {
        loading.value = false;
      }
    }
    async function claim() {
      const row = unclaimed.value.find((item) => item.id === parcelId.value);
      if (!row || receiving.value) return;
      receiving.value = true;
      try {
        if (!receive.sampleId) return message.warning('请先在收样登记中选择关联样品');
        const sample = samples.value.find((item) => item.id === receive.sampleId)!;
        const claimed = await request<Receipt>('inbound/claim', {
          method: 'POST',
          body: {
            receiptBatchId: row.id,
            sampleId: sample.id,
            version: row.version,
          },
        });
        parcelId.value = undefined;
        message.success('包裹已认领');
        receive.trackingNumber = '';
        await load();
        await selectSample(sample.id, claimed.id);
      } catch (error) {
        message.error(error instanceof Error ? error.message : '认领失败');
      } finally {
        receiving.value = false;
      }
    }
    async function submitReceive() {
      if (receiving.value || receive.sampleId) return;
      receiving.value = true;
      try {
        const saved = await request<Receipt>('inbound/receipts', {
          method: 'POST',
          body: {
            trackingNumber: receive.trackingNumber,
            quantity: receive.quantity,
            state: receive.state,
            note: receive.note || undefined,
          },
        });
        message.success('收样登记已完成，实物尚未正式入库');
        receive.note = '';
        await load();
        if (saved.sampleId) await selectSample(saved.sampleId, saved.id);
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '收样登记失败');
      } finally {
        receiving.value = false;
      }
    }
    async function submitConfirm() {
      if (confirming.value || reading.value || !session.can(permissionCode.inboundConfirm)) return;
      if (blocker.value) return message.warning(blocker.value);
      if (missing.value.length) return message.warning('请先补齐入库资料');
      const batch = batches.value.find((row) => row.id === confirm.receiptBatchId);
      if (!batch || batch.sample_id !== confirm.sampleId) {
        return message.warning('请选择待入库批次');
      }
      if (Boolean(confirm.manufacturedOn) !== Boolean(confirm.expiresOn)) {
        return message.warning('生产日期和到期日期需同时填写或同时留空');
      }
      confirming.value = true;
      try {
        await request('inbound/confirm', {
          method: 'POST',
          body: {
            receiptBatchId: batch.id,
            version: batch.version,
            shelfId: confirm.shelfId,
            ...(confirm.manufacturedOn && confirm.expiresOn
              ? { manufacturedOn: confirm.manufacturedOn, expiresOn: confirm.expiresOn }
              : {}),
          },
        });
        message.success('确认入库完成');
        await selectSample(confirm.sampleId);
        await load();
      } catch (cause) {
        if (
          cause instanceof ApiError &&
          (cause.status === 409 || cause.code?.includes('CONFLICT'))
        ) {
          message.warning('批次已发生变化，请核对最新记录后再操作');
          await selectSample(confirm.sampleId);
        } else {
          message.error(cause instanceof Error ? cause.message : '确认入库失败');
          if (cause instanceof ApiError && cause.status === 400) {
            await selectSample(confirm.sampleId);
          }
        }
      } finally {
        confirming.value = false;
      }
    }
    onMounted(async () => {
      await load();
      const sampleId = typeof route.query.sampleId === 'string' ? route.query.sampleId : '';
      if (sampleId) {
        receive.sampleId = sampleId;
        await selectSample(sampleId);
      }
    });
    return {
      permissionCode,
      batches,
      batchLabel,
      blocker,
      reviewStatus,
      missing,
      reading,
      selectSample,
      load,
      parcelId,
      session,
      samples,
      shelves,
      unclaimed,
      loading,
      receiving,
      confirming,
      receive,
      confirm,
      can: session.can,
      claim,
      submitReceive,
      submitConfirm,
    };
  },
  template: `
    <div class="page-stack">
      <page-header kicker="TWO-STEP INBOUND" title="收样与入库">
        <a-button @click="load(); selectSample(confirm.sampleId)" :disabled="confirming || receiving">刷新</a-button>
      </page-header>
      <div class="two-column">
        <a-card :bordered="false" class="work-card">
          <div class="panel-heading"><span>01</span><div><h3>收样登记</h3></div></div>
          <a-form layout="vertical" @submit.prevent="submitReceive">
            <a-form-item label="关联样品"><a-select v-model:value="receive.sampleId" :disabled="receiving" @change="parcelId=undefined" allow-clear show-search option-filter-prop="label"
              :options="samples.map(row => ({ value: row.id, label: row.name + ' / ' + row.code }))" placeholder="选择样品；不选则按快递登记" /></a-form-item>
            <template v-if="receive.sampleId">
            <router-link :to="{ name:'SampleDetail',params:{id:receive.sampleId},hash:'#receive' }">填写收样登记表</router-link>
              <a-form-item v-if="can(permissionCode.inboundClaim)" label="认领快递">
                <a-select v-model:value="parcelId" allow-clear show-search option-filter-prop="label" :loading="loading" :disabled="receiving" placeholder="搜索快递单号或批次"
                  :options="unclaimed.map(row=>({value:row.id,label:[row.tracking_number,row.quantity+' 件',row.id].filter(Boolean).join(' · ')}))" />
              </a-form-item>
              <a-button v-if="parcelId" :loading="receiving" @click="claim">认领并关联</a-button>
            </template>
            <template v-else>
            <a-form-item label="快递单号" required><a-input v-model:value="receive.trackingNumber" placeholder="输入未认领包裹单号" /></a-form-item>
            <a-form-item label="实收件数" required><a-input-number v-model:value="receive.quantity" :min="1" :max="10000" /></a-form-item>
            <a-form-item label="到货状态"><a-select v-model:value="receive.state" :options="[{ value: 'pending', label: '已收样待质检' }, { value: 'late', label: '补到待上架' }, { value: 'quarantined', label: '异常隔离' }]" /></a-form-item>
            <a-form-item label="收样备注"><a-textarea v-model:value="receive.note" :rows="3" /></a-form-item>
            <a-button type="primary" html-type="submit" :loading="receiving" :disabled="!session.can(permissionCode.inboundReceive)">登记收样</a-button>
            </template>
          </a-form>
        </a-card>
        <a-card :bordered="false" class="work-card">
          <div class="panel-heading"><span>02</span><div><h3>确认入库</h3></div></div>
          <a-form layout="vertical" @submit.prevent="submitConfirm">
            <a-form-item label="待入库样品" required>
              <a-select :value="confirm.sampleId" @change="id => selectSample(id)" show-search allow-clear option-filter-prop="label"
                :disabled="confirming || !session.can(permissionCode.inboundConfirm)"
                :options="samples.map(row => ({ value: row.id, label: row.name + ' / ' + row.code }))" placeholder="按名称或编号搜索样品" />
            </a-form-item>
            <div v-if="missing.length" role="alert" class="field-hint">
              入库前请补齐：{{ missing.join('、') }}。在样品台账编辑资料或在品类树维护编码前缀，保存后刷新本页。
            </div>
            <a-form-item label="待入库批次" required>
              <a-select v-model:value="confirm.receiptBatchId" :loading="reading" :disabled="!confirm.sampleId || reading || confirming"
                :options="batches.map(row => ({ value: row.id, label: batchLabel(row) }))" placeholder="选择批次，核对实收件数" not-found-content="暂无待入库批次" />
            </a-form-item>
            <div v-if="blocker" role="alert" class="field-hint">
              {{ blocker }}
              <router-link :to="{ name:'SampleDetail',params:{id:confirm.sampleId},hash:'#inventory' }">打开样品详情</router-link>
            </div>
            <a-form-item label="目标货位" :help="confirm.shelfId ? undefined : '货位待补，仍计入总库存'"><a-select allow-clear v-model:value="confirm.shelfId" :options="shelves.map(row => ({ value: row.id, label: row.name }))" /></a-form-item>
            <div class="form-grid"><a-form-item label="生产日期"><a-input v-model:value="confirm.manufacturedOn" type="date" /></a-form-item>
              <a-form-item label="到期日期"><a-input v-model:value="confirm.expiresOn" type="date" /></a-form-item></div>
            <a-button type="primary" html-type="submit" :loading="confirming" :disabled="reading || !!blocker || missing.length > 0 || !confirm.receiptBatchId || !session.can(permissionCode.inboundConfirm)">{{ reviewStatus==='pending' ? '通过并入库' : '确认入库' }}</a-button>
          </a-form>
        </a-card>
      </div>
    </div>`,
});
