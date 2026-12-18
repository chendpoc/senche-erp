import { defineComponent } from 'vue';
import type { BatchFormTemplate } from '@senche/constants';

export default defineComponent({
  props: {
    fields: Array as () => BatchFormTemplate['fields'],
    values: { type: Object as () => Record<string, unknown>, required: true },
    files: { type: Array as () => string[], required: true },
    names: { type: Object as () => Record<string, string>, required: true },
    busy: Boolean,
    upload: { type: Function, required: true },
  },
  emits: ['change', 'remove', 'open'],
  template: `
    <a-form-item v-for="f in fields" :key="f.field_key" :label="f.label" :required="f.validation?.required">
      <a-select v-if="['select','multi_select'].includes(f.type)" :mode="f.type==='multi_select'?'multiple':undefined" :options="f.validation?.options?.map(value=>({label:value,value}))" :placeholder="f.validation?.placeholder" :value="values[f.field_key]" @update:value="$emit('change',f.field_key,$event)"/>
      <a-input-number v-else-if="['number','decimal'].includes(f.type)" :precision="f.type==='number'?0:undefined" :min="f.validation?.min" :max="f.validation?.max" :placeholder="f.validation?.placeholder" :value="values[f.field_key]" @update:value="$emit('change',f.field_key,$event)"/>
      <a-textarea v-else-if="f.type==='long_text'" :rows="3" :placeholder="f.validation?.placeholder" :value="values[f.field_key]" @update:value="$emit('change',f.field_key,$event)"/>
      <a-input v-else :type="f.type==='date'?'date':'text'" :placeholder="f.validation?.placeholder" :value="values[f.field_key]" @update:value="$emit('change',f.field_key,$event)"/>
    </a-form-item>
    <a-form-item label="附件">
      <a-upload :show-upload-list="false" :before-upload="upload" accept=".pdf,.xls,.xlsx,.doc,.docx,.jpg,.jpeg,.png">
        <a-button :disabled="busy || files.length>=12">添加附件 ({{files.length}}/12)</a-button>
      </a-upload>
      <div v-for="(file,i) in files" :key="file">
        <a-button type="link" @click="$emit('open',file)">{{names[file]}}</a-button>
        <a-button type="link" danger :disabled="busy" @click="$emit('remove',i)">移除</a-button>
      </div>
    </a-form-item>`,
});
