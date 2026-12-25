import { computed, defineComponent, reactive, ref, watch } from 'vue';
import { message, TreeSelect } from 'ant-design-vue';
import {
  officeMime,
  reportAttachmentMime,
  permissionCode,
  samplePhotoKinds,
} from '@senche/constants';
import { request, uploadAttachment } from '../../request/admin-api.ts';
import { session } from '../session.ts';
import type { Option, Sample } from '../model.ts';
import { sampleLocationPatch } from '../sample-format.ts';

export default defineComponent({
  components: { TreeSelect },
  props: {
    sample: { type: Object as () => Sample | undefined, default: undefined },
    shelves: { type: Array as () => Option[], required: true },
    categories: { type: Array as () => Option[], required: true },
    suppliers: { type: Array as () => Option[], required: true },
  },
  emits: ['saved', 'close'],
  setup(props, { emit }) {
    const busy = ref(false),
      visible = ref(true),
      documents = ref<{ name: string; fileId: string; kind?: '检测报告' }[]>([]),
      uploading = ref(0),
      photoKinds = ref<string[]>([]),
      images = ref<string[]>([]),
      qualifications = ref<string[]>([]);
    const form = reactive({
      name: '',
      supplierId: undefined as string | undefined,
      categoryId: undefined as string | undefined,
      deliveryMode: 'courier' as 'courier' | 'onsite',
      carrier: '',
      trackingNumber: '',
      quantity: 1,
      referencePrice: undefined as number | null | undefined,
      parameters: '',
      notes: '',
      shelfId: undefined as string | undefined,
      status: undefined as 'stored' | 'sealed' | undefined,
      tags: '',
      verified: false,
      factoryEndorsement: '',
      capacity: '',
    });
    watch(
      () => props.sample,
      (sample) => {
        if (!sample) return;
        Object.assign(form, {
          name: sample.name,
          supplierId: sample.supplierId ?? undefined,
          categoryId: sample.categoryId ?? undefined,
          deliveryMode: sample.deliveryMode,
          carrier: sample.carrier ?? '',
          trackingNumber: sample.trackingNumber ?? '',
          quantity: sample.material.quantity ?? 1,
          referencePrice: sample.material.referencePrice,
          parameters: sample.material.parameters ?? '',
          notes: sample.material.notes ?? '',
          shelfId: sample.shelfId,
          status: ['stored', 'sealed'].includes(sample.status) ? sample.status : undefined,
          tags: sample.tags.join('，'),
          verified: false,
          factoryEndorsement: sample.material.factoryEndorsement ?? '',
          capacity: sample.material.capacity ?? '',
        });
        images.value = [...(sample.material.productImages ?? [])];
        photoKinds.value = images.value.map((_, i) => sample.material.photoKinds?.[i] ?? '');
        documents.value = [...(sample.material.documents ?? [])];
        qualifications.value = [...(sample.material.qualifications ?? [])];
      },
      { immediate: true },
    );
    const creating = computed(() => !props.sample);
    async function upload(
      file: File,
      target: 'images' | 'qualifications' | 'documents' | 'report',
    ) {
      if (busy.value) return false;
      uploading.value++;
      try {
        if (target === 'documents' || target === 'report') {
          const formats = target === 'report' ? reportAttachmentMime : officeMime;
          const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
          if (
            !Object.hasOwn(formats, ext) ||
            file.size > 10485760 ||
            !file.size ||
            file.name.length > 180
          )
            throw new Error('请选择 10 MB 以内的有效报告或附件文件');
          if (documents.value.length + uploading.value > 10) throw new Error('最多 10 个文件附件');
          const fileId = await uploadAttachment(
            file,
            props.sample?.id,
            reportAttachmentMime[ext as keyof typeof reportAttachmentMime],
          );
          documents.value.push({
            fileId,
            name: file.name,
            ...(target === 'report' ? { kind: '检测报告' as const } : {}),
          });
        } else {
          const objectKey = await uploadAttachment(file, props.sample?.id);
          (target === 'images' ? images : qualifications).value.push(objectKey);
        }
        if (target === 'images') photoKinds.value.push('');
        message.success('附件已上传');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '附件上传失败');
      } finally {
        uploading.value--;
      }
      return false;
    }
    function missing(field: string, hint: string) {
      const control = document.querySelector<HTMLElement>(
        `.sample-editor [data-field="${field}"] :is(input:not([type=hidden],[type=file]),textarea,button)`,
      );
      control?.focus();
      control?.scrollIntoView({ block: 'nearest' });
      message.warning(hint);
    }
    async function save() {
      if (uploading.value) return message.warning('请等待附件上传完成');
      if (busy.value) return;
      busy.value = true;
      try {
        if (!form.name.trim()) return missing('name', '请填写样品名称');
        if (creating.value) {
          if (!form.categoryId) return missing('category', '请选择品类');
          if (!form.notes.trim()) return missing('notes', '请填写补充说明');
          if (!images.value.length) return missing('images', '请上传至少一张产品图片');
          await request('samples', {
            method: 'POST',
            body: {
              name: form.name,
              supplierId: form.supplierId,
              categoryId: form.categoryId,
              deliveryMode: form.deliveryMode,
              ...(form.deliveryMode === 'courier' && form.carrier && form.trackingNumber
                ? { carrier: form.carrier, trackingNumber: form.trackingNumber }
                : {}),
              material: {
                quantity: form.quantity,
                referencePrice: form.referencePrice ?? undefined,
                productImages: images.value,
                photoKinds: photoKinds.value,
                parameters: form.parameters || undefined,
                factoryEndorsement: form.factoryEndorsement || undefined,
                documents: documents.value,
                qualifications: qualifications.value,
                capacity: form.capacity || undefined,
                notes: form.notes || undefined,
              },
            },
          });
        } else {
          await request('samples/' + props.sample!.id, {
            method: 'PATCH',
            body: {
              version: props.sample!.version,
              name: form.name,
              supplierId: form.supplierId,
              categoryId: form.categoryId,
              ...(form.deliveryMode === 'courier' && form.carrier && form.trackingNumber
                ? { carrier: form.carrier, trackingNumber: form.trackingNumber }
                : {}),
              quantity: form.quantity,
              referencePrice: form.referencePrice,
              productImages: images.value,
              photoKinds: photoKinds.value,
              factoryEndorsement: form.factoryEndorsement,
              documents: documents.value,
              qualifications: qualifications.value,
              capacity: form.capacity,
              ...(session.can(permissionCode.sampleLocationUpdate)
                ? sampleLocationPatch(props.sample!, form)
                : {}),
              tags: form.tags
                .split(/[，,]/)
                .map((tag) => tag.trim())
                .filter(Boolean),
              ...(form.verified ? { verified: true } : {}),
              parameters: form.parameters,
              notes: form.notes,
            },
          });
        }
        message.success(creating.value ? '样品已创建' : '样品已更新');
        visible.value = false;
        emit('saved');
      } catch (cause) {
        message.error(cause instanceof Error ? cause.message : '保存失败');
      } finally {
        busy.value = false;
      }
    }
    return {
      form,
      busy,
      visible,
      creating,
      images,
      photoKinds,
      samplePhotoKinds: samplePhotoKinds.filter((kind) => kind !== '检测报告'),
      documents,
      qualifications,
      upload,
      save,
      currentUserName: session.name,
      canVerify: computed(() => session.can(permissionCode.sampleVerify)),
      canLocation: computed(() => session.can(permissionCode.sampleLocationUpdate)),
    };
  },
  template: `
    <a-modal class="sample-editor compact-editor" centered :open="visible" :title="creating ? '新建样品' : '编辑样品'" width="760px" :confirm-loading="busy"
      ok-text="保存" @ok="save" @cancel="$emit('close')">
      <a-form layout="vertical">
        <h3>样品信息</h3>
        <a-row :gutter="20">
          <a-col :xs="24" :sm="12"><a-form-item data-field="name" label="产品名称" required><a-input v-model:value="form.name" :maxlength="200" required /></a-form-item></a-col>
          <a-col :xs="24" :sm="12"><a-form-item data-field="category" label="品类" :required="creating"><tree-select v-model:value="form.categoryId" :tree-data-simple-mode="{ id: 'id', pId: 'parentId' }" :tree-data="categories" :field-names="{ value: 'id', label: 'name' }" placeholder="请选择品类" /></a-form-item></a-col>
          <a-col :xs="24" :sm="12"><a-form-item label="样品数量"><a-input-number style="width:100%" v-model:value="form.quantity" :min="1" :max="100000" /></a-form-item></a-col>
          <a-col :xs="24" :sm="12"><a-form-item label="参考价格"><a-input-number style="width:100%" v-model:value="form.referencePrice" :min="0" /></a-form-item></a-col>
          <a-col :xs="24" :sm="12"><a-form-item label="关联供应商"><a-select v-model:value="form.supplierId" :options="suppliers.map(row => ({ value: row.id, label: row.name }))" placeholder="请选择供应商" /></a-form-item></a-col>
          <a-col :xs="24" :sm="12" v-if="creating"><a-form-item label="负责人">{{ currentUserName }}</a-form-item></a-col>
          <a-col :xs="24" :sm="24"><a-form-item data-field="images" label="产品图片" :required="creating"><a-upload accept="image/jpeg,image/png,image/webp" multiple :show-upload-list="false" :before-upload="file => upload(file, 'images')"><a-button>上传图片</a-button></a-upload><span class="field-hint">{{ images.length }} 个已上传</span>
            <div v-for="(_, i) in images" :key="i">图片 {{ i + 1 }}
              <a-select v-model:value="photoKinds[i]" style="width:140px">
                <a-select-option value="">未分类图片</a-select-option>
                <a-select-option v-for="kind in samplePhotoKinds" :key="kind" :value="kind">{{ kind }}</a-select-option>
              </a-select>
            </div>
          </a-form-item></a-col>
          <a-col :xs="24" :sm="24"><a-form-item data-field="notes" label="补充说明" :required="creating"><a-textarea v-model:value="form.notes" :rows="2" :maxlength="4000" /></a-form-item></a-col>
          <a-col :xs="24" :sm="24"><a-form-item label="产品参数"><a-textarea v-model:value="form.parameters" :rows="2" :maxlength="4000" /></a-form-item></a-col>
        </a-row>
        <h3>收样信息</h3>
        <a-row :gutter="20">
          <a-col :xs="24" :sm="24" v-if="creating"><a-form-item label="提报方式"><a-radio-group v-model:value="form.deliveryMode"><a-radio-button value="courier">快递寄样</a-radio-button><a-radio-button value="onsite">现场提报</a-radio-button></a-radio-group></a-form-item></a-col>
          <a-col :xs="24" :sm="12" v-if="form.deliveryMode==='courier'"><a-form-item label="快递公司"><a-input v-model:value="form.carrier" /></a-form-item></a-col>
          <a-col :xs="24" :sm="12" v-if="form.deliveryMode==='courier'"><a-form-item label="快递单号"><a-input v-model:value="form.trackingNumber" /></a-form-item></a-col>
          <a-col :xs="24" :sm="12" v-if="!creating && canLocation"><a-form-item label="货位"><a-select v-model:value="form.shelfId" allow-clear :options="shelves.map(row => ({ value: row.id, label: row.name }))" placeholder="请选择货位" /></a-form-item></a-col>
          <a-col :xs="24" :sm="12" v-if="!creating && canLocation"><a-form-item label="状态"><a-select v-model:value="form.status" allow-clear :options="[{ value: 'stored', label: '已入库' }, { value: 'sealed', label: '已封存' }]" placeholder="不改变当前状态" /></a-form-item></a-col>
          <a-col :xs="24" :sm="24" v-if="!creating"><a-form-item label="标签"><a-input v-model:value="form.tags" placeholder="多个标签用逗号分隔，最多 20 个" /></a-form-item></a-col>
          <a-col :xs="24" :sm="24" v-if="!creating && !sample?.verified && canVerify"><a-form-item label="人工核实"><a-checkbox v-model:checked="form.verified">保存时标记为“已核实”</a-checkbox></a-form-item></a-col>
        </a-row>
        <h3>工厂与附件</h3>
        <a-row :gutter="20">
          <a-col :xs="24" :sm="12"><a-form-item label="工厂背书"><a-textarea v-model:value="form.factoryEndorsement" :rows="2" /></a-form-item></a-col>
          <a-col :xs="24" :sm="12"><a-form-item label="产能"><a-input v-model:value="form.capacity" /></a-form-item></a-col>
          <a-col :xs="24" :sm="12"><a-form-item label="文件附件">
            <a-upload accept=".doc,.docx,.xls,.xlsx,.ppt,.pptx,.pdf" multiple :show-upload-list="false" :before-upload="file => upload(file, 'documents')"><a-button>上传文件</a-button></a-upload>
            <a-upload accept=".doc,.docx,.xls,.xlsx,.ppt,.pptx,.pdf,.jpg,.jpeg,.png,.webp" multiple :show-upload-list="false" :before-upload="file => upload(file, 'report')"><a-button>上传检测报告</a-button></a-upload><span class="field-hint">每个不超过 10 MB，最多 10 个</span>
            <div v-for="(doc,i) in documents" :key="i">{{ doc.kind ? doc.kind + " · " : "" }}{{ doc.name }} <a-button type="link" :disabled="busy" @click="documents.splice(i,1)">移除</a-button></div>
          </a-form-item></a-col>
          <a-col :xs="24" :sm="12"><a-form-item label="资质附件"><a-upload accept="image/jpeg,image/png,image/webp,application/pdf" multiple :show-upload-list="false" :before-upload="file => upload(file, 'qualifications')"><a-button>上传资质</a-button></a-upload><span class="field-hint">{{ qualifications.length }} 个已上传</span></a-form-item></a-col>
        </a-row>
      </a-form>
    </a-modal>`,
});
