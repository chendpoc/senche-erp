import { defineComponent, reactive, ref, onMounted } from 'vue';
import { message } from 'ant-design-vue';
import { request } from '../../request/admin-api.ts';

export default defineComponent({
  props: { sampleId: { type: String, required: true }, writable: Boolean },
  setup(props) {
    const kind = ref('risk'),
      saving = ref(false);
    const risk = reactive({
      qualified: undefined as boolean | undefined,
      risk: undefined as boolean | undefined,
      missing: '',
      details: '',
    });
    const quote = reactive({
      party: '',
      unitPrice: undefined as number | undefined,
      unit: '',
      taxIncluded: undefined as boolean | undefined,
      currency: 'CNY',
      marketPrice: undefined as number | undefined,
    });
    type Row = { id: string; kind: string; actor_id: string; fields: typeof quote & typeof risk };
    const rows = ref<Row[]>([]);
    async function load() {
      rows.value = (
        await request<{ rows: Row[] }>('inbound/premeeting', {
          params: { sampleId: props.sampleId },
        })
      ).rows;
    }
    async function submit() {
      if (saving.value) return;
      saving.value = true;
      try {
        await request('inbound/premeeting', {
          method: 'POST',
          body: {
            sampleId: props.sampleId,
            kind: kind.value,
            fields: kind.value === 'risk' ? risk : quote,
          },
        });
        message.success('会前表单已提交');
        await load();
      } catch (error) {
        message.error(error instanceof Error ? error.message : '提交失败');
      } finally {
        saving.value = false;
      }
    }
    onMounted(() => load().catch((error) => message.error(error.message)));
    return { kind, risk, quote, saving, rows, submit };
  },
  template: `<a-card title="会前表单">
    <a-form v-if="writable" layout="vertical" @finish="submit">
      <a-radio-group v-model:value="kind"><a-radio-button value="risk">供应商风控</a-radio-button><a-radio-button value="quote">报价</a-radio-button></a-radio-group>
      <template v-if="kind==='risk'">
        <a-form-item label="资质齐全" required><a-radio-group v-model:value="risk.qualified"><a-radio :value="true">齐全</a-radio><a-radio :value="false">不齐</a-radio></a-radio-group></a-form-item>
        <a-form-item v-if="risk.qualified===false" label="缺失资质" required><a-textarea v-model:value="risk.missing" /></a-form-item>
        <a-form-item label="存在风险" required><a-radio-group v-model:value="risk.risk"><a-radio :value="true">有</a-radio><a-radio :value="false">无</a-radio></a-radio-group></a-form-item>
        <a-form-item v-if="risk.risk" label="风险详情" required><a-textarea v-model:value="risk.details" /></a-form-item>
      </template>
      <template v-else>
        <a-form-item label="报价方" required><a-input v-model:value="quote.party" /></a-form-item>
        <a-form-item label="单价" required><a-input-number v-model:value="quote.unitPrice" :min="0" /></a-form-item>
        <a-form-item label="计价单位" required><a-input v-model:value="quote.unit" /></a-form-item>
        <a-form-item label="含税" required><a-radio-group v-model:value="quote.taxIncluded"><a-radio :value="true">含税</a-radio><a-radio :value="false">未税</a-radio></a-radio-group></a-form-item>
        <a-form-item label="币种"><a-input v-model:value="quote.currency" /></a-form-item>
        <a-form-item label="市场价初核（选填）"><a-input-number v-model:value="quote.marketPrice" :min="0" /></a-form-item>
      </template>
      <a-button type="primary" html-type="submit" :loading="saving">提交本表</a-button>
    </a-form>
    <p v-for="r in rows" :key="r.id">{{ r.actor_id }} · <template v-if="r.kind==='risk'">{{r.fields.qualified?'资质齐全':'资质不齐：'+r.fields.missing}} · {{r.fields.risk?'风险：'+r.fields.details:'无风险'}}</template><template v-else>{{r.fields.party}} · {{r.fields.currency}} {{r.fields.unitPrice}} / {{r.fields.unit}} · {{r.fields.taxIncluded?'含税':'未税'}}</template></p>
  </a-card>`,
});
