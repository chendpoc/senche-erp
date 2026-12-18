import { defineComponent } from 'vue';
import { fieldTypeLabels, type ConfigField, type PublishedForm } from '../config-model.ts';

export default defineComponent({
  props: {
    form: { type: Object as () => PublishedForm, required: true },
    fields: { type: Array as () => ConfigField[], required: true },
  },
  setup() {
    return { fieldTypeLabels };
  },
  template: `
    <section class="config-form-preview">
      <div class="config-preview-heading">
        <strong>{{form.name}}</strong>
        <a-tag>V{{form.number}}</a-tag>
        <a :href="form.schemaId ? '#/forms?edit='+encodeURIComponent(form.schemaId) : '#/forms'" target="_blank" rel="noopener">编辑表单 ↗</a>
      </div>
      <a-empty v-if="!fields.length" description="暂无表单字段" :image-style="{height:'48px'}" />
      <a-form v-else layout="vertical" size="small">
        <a-form-item v-for="f in fields" :key="f.field_key" :label="f.label" :required="f.validation?.required">
          <a-textarea v-if="f.type==='long_text'" disabled :rows="2" :placeholder="f.validation?.placeholder || '请输入'" />
          <a-input-number v-else-if="['number','decimal'].includes(f.type)" disabled style="width:100%" :placeholder="f.validation?.placeholder || '请输入'" />
          <a-input v-else-if="f.type==='date'" disabled type="date" />
          <a-select v-else-if="['select','multi_select'].includes(f.type)" disabled :mode="f.type==='multi_select'?'multiple':undefined" :placeholder="f.validation?.placeholder || '请选择'" :options="(f.validation?.options || []).map(value=>({label:value,value}))" />
          <a-button v-else-if="['file','image'].includes(f.type)" disabled>{{f.type==='image'?'添加图片':'上传附件'}}</a-button>
          <a-input v-else disabled :placeholder="f.validation?.placeholder || (f.type==='reference'?'请选择':'请输入')" />
          <small class="config-preview-meta">{{fieldTypeLabels[f.type]}}<template v-if="f.excel_column_key"> · Excel 字段</template><template v-if="f.conditional_rules?.length"> · 条件显示或必填</template></small>
          <div v-if="f.validation?.options?.length" class="config-preview-meta">选项：{{f.validation.options.join('、')}}</div>
        </a-form-item>
      </a-form>
    </section>`,
});
