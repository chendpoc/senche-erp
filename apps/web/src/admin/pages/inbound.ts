import { samplePages } from '../sample-pages.ts';
import { computed, defineComponent, onMounted, reactive, ref } from 'vue';
import { useRoute } from 'vue-router';
import { message } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { inboundBlocker, batchLabel, pendingReceipts, type Batch } from '../pending-receipts.ts';
import { ApiError, request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { Option, Page, Sample } from '../model.ts';
import PageHeader from '../components/page-header.ts';

export default defineComponent({
  components: { PageHeader },
  setup() {
    const route = useRoute();
    const samples = ref<Sample[]>([]),
      shelves = ref<Option[]>([]),
      loading = ref(false),
      confirming = ref(false);
    const receive = reactive({ sampleId: undefined as string | undefined });
    const confirm = reactive({
      sampleId: undefined as string | undefined,
      receiptBatchId: undefined as string | undefined,
      shelfId: undefined,
      manufacturedOn: '',
      expiresOn: '',
    });
    const batches = ref<Batch[]>([]);
    const selected = computed(() => samples.value.find((row) => row.id === confirm.sampleId));
    const blocker = computed(() =>
      confirm.sampleId
        ? inboundBlocker(
            selected.value?.reviewStatus,
            batches.value.find((row) => row.id === confirm.receiptBatchId),
            session.can(permissionCode.workflowNodeApprove),
            selected.value?.independent,
          )
        : '',
    );
    const dateBlocker = computed(() => {
      const { manufacturedOn, expiresOn } = confirm;
      if (Boolean(manufacturedOn) !== Boolean(expiresOn))
        return '生产日期和到期日期需同时填写或同时留空';
      if (manufacturedOn && expiresOn < manufacturedOn) return '到期日期不能早于生产日期';
      return '';
    });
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
        [samples.value, shelves.value] = await Promise.all([
          samplePages((page, pageSize) =>
            request<Page<Sample>>('samples', { params: { page, pageSize } }),
          ),
          request<{ rows: Option[] }>('master/shelves/lookup').then((data) => data.rows),
        ]);
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '入库信息加载失败');
      } finally {
        loading.value = false;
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
      if (dateBlocker.value) return;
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
      dateBlocker,
      selected,
      missing,
      reading,
      selectSample,
      load,
      session,
      samples,
      shelves,
      loading,
      confirming,
      receive,
      confirm,
      submitConfirm,
    };
  },
  template: `
    <div class="page-stack">
      <page-header kicker="TWO-STEP INBOUND" title="收样与入库">
        <a-button @click="load(); selectSample(confirm.sampleId)" :disabled="confirming">刷新</a-button>
      </page-header>
      <div class="two-column">
        <a-card :bordered="false" class="work-card">
          <div class="panel-heading"><span>01</span><div><h3>收样登记</h3></div></div>
          <a-form layout="vertical">
            <a-form-item label="关联样品" required><a-select v-model:value="receive.sampleId" allow-clear show-search option-filter-prop="label"
              :options="samples.map(row => ({ value: row.id, label: row.name + ' / ' + row.code }))" placeholder="选择样品" /></a-form-item>
            <router-link v-if="receive.sampleId" :to="{ name:'SampleDetail',params:{id:receive.sampleId},hash:'#receive' }">填写收样登记表</router-link>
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
            <a-alert v-if="dateBlocker" type="warning" :message="dateBlocker" />
            <a-button type="primary" html-type="submit" :loading="confirming" :disabled="reading || !!blocker || !!dateBlocker || missing.length > 0 || !confirm.receiptBatchId || !session.can(permissionCode.inboundConfirm)">{{ !selected?.independent && selected?.reviewStatus==='pending' ? '通过并入库' : '确认入库' }}</a-button>
          </a-form>
        </a-card>
      </div>
    </div>`,
});
