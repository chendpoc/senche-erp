import { defineComponent, ref } from 'vue';
import { message } from 'ant-design-vue';
import { fileBase64, request } from '../../request/admin-api.ts';

export default defineComponent({
  setup() {
    const original = ref<File>();
    const mapping = ref<File>();
    const saving = ref(false);
    function choose(event: Event, kind: 'workbook' | 'mapping') {
      const file = (event.target as HTMLInputElement).files?.item(0) ?? undefined;
      if (kind === 'workbook') original.value = file;
      else mapping.value = file;
    }
    async function save() {
      if (!original.value || !mapping.value || saving.value) return;
      saving.value = true;
      try {
        const config = JSON.parse(await mapping.value.text());
        const result = await request<{ revision: number }>('excel/sample-forms/source', {
          method: 'POST',
          body: { ...config, contentBase64: await fileBase64(original.value) },
        });
        message.success('样品导出模板已保存，当前修订号 ' + result.revision);
      } catch (error) {
        message.error(error instanceof Error ? error.message : '上传原模板失败');
      } finally {
        saving.value = false;
      }
    }
    return { choose, original, mapping, saving, save };
  },
  template: `<a-collapse><a-collapse-panel key="source" header="样品详情导出模板">
    <a-form layout="vertical" @submit.prevent="save">
      <a-form-item label="原工作簿"><input type="file" accept=".xlsx" @change="choose($event,'workbook')" /></a-form-item>
      <a-form-item label="字段与单元格映射" help="选择与该原件配套的 JSON 映射，包含流程版本、当前修订号及各工作表的格位。">
        <input type="file" accept=".json" @change="choose($event,'mapping')" />
      </a-form-item>
      <a-button type="primary" html-type="submit" :loading="saving" :disabled="!original || !mapping">保存原模板</a-button>
    </a-form>
  </a-collapse-panel></a-collapse>`,
});
