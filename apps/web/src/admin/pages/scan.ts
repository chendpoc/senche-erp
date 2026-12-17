import { defineComponent, ref } from 'vue';
import { message } from 'ant-design-vue';
import { permissionCode } from '@senche/constants';
import { request } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { Sample } from '../model.ts';
import { statusColor, statusLabel } from '../model.ts';
import PageHeader from '../components/page-header.ts';

interface Resolved {
  available: boolean;
  mode: string;
  kind: 'sample' | 'unit' | 'receipt';
  receiptBatchId?: string;
  quantity?: number;
  message?: string;
  sample: Sample;
  unitId?: string;
  allowedActions: string[];
}
export default defineComponent({
  components: { PageHeader },
  setup() {
    const code = ref(''),
      loading = ref(false),
      result = ref<Resolved>();
    async function resolve() {
      if (!code.value.trim()) return;
      loading.value = true;
      try {
        result.value = await request<Resolved>('qrcode/resolve', {
          params: { code: code.value.trim(), mode: 'normal' },
        });
        if (!result.value.available) {
          message.warning(result.value.message || '暂不可扫码');
          result.value = undefined;
        }
      } catch (cause) {
        result.value = undefined;
        message.error(cause instanceof Error ? cause.message : '二维码查询失败');
      } finally {
        loading.value = false;
      }
    }
    async function verify() {
      if (!result.value) return;
      await request('samples/' + result.value.sample.id, {
        method: 'PATCH',
        body: { version: result.value.sample.version, verified: true },
      });
      message.success('已标记为已核实');
      await resolve();
    }
    return {
      permissionCode,
      code,
      loading,
      result,
      can: session.can,
      statusColor,
      statusLabel,
      resolve,
      verify,
    };
  },
  template: `
    <div class="page-stack">
      <page-header title="扫码查询" />
      <a-card :bordered="false" class="scan-panel">
        <a-input-search v-model:value="code" size="large" enter-button="查询" :loading="loading" placeholder="扫描样品码、批次码或输入样品编码" @search="resolve" />
      </a-card>
      <a-card v-if="result?.available" :bordered="false" class="scan-result">
        <div class="scan-result-heading"><div><span class="section-kicker">{{ result.kind === 'receipt' ? '收样批次' : result.kind === 'unit' ? '单件' : '样品' }}</span><h3>{{ result.sample.name }}</h3><code>{{ result.sample.productCode || result.sample.code }}</code></div><a-tag :color="statusColor[result.sample.inventoryStatus || result.sample.status]">{{ statusLabel[result.sample.inventoryStatus || result.sample.status] || result.sample.status }}</a-tag></div>
        <a-descriptions bordered :column="2">
          <a-descriptions-item v-if="result.receiptBatchId" label="收样批次" :span="2">{{ result.receiptBatchId.slice(-8) }} · {{ result.quantity }} 件</a-descriptions-item>
          <a-descriptions-item label="品类">{{ result.sample.categoryId || '—' }}</a-descriptions-item>
          <a-descriptions-item label="货位">{{ result.sample.stockByShelf?.map(row=>row.shelfId+' · '+row.quantity+' 件').join('、') || '—' }}</a-descriptions-item>
          <a-descriptions-item label="标签"><a-tag v-for="tag in result.sample.tags" :key="tag">{{ tag }}</a-tag><span v-if="!result.sample.tags.length">—</span></a-descriptions-item>
          <a-descriptions-item label="核实状态"><a-tag :color="result.sample.verified ? 'green' : 'default'">{{ result.sample.verified ? '已核实' : '未核实' }}</a-tag></a-descriptions-item>
          <a-descriptions-item label="供应商">{{ result.sample.supplier || result.sample.supplierId || '—' }}</a-descriptions-item>

        </a-descriptions>
        <a-space class="panel-actions"><a-button v-if="result.allowedActions.includes('edit')" type="primary" @click="$router.push({name:'SampleDetail',params:{id:result.sample.id}})">前往编辑</a-button><a-button v-if="result.allowedActions.includes('verify')" @click="verify">标记已核实</a-button></a-space>
      </a-card>
    </div>`,
});
