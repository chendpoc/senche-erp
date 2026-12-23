import { computed, onBeforeUnmount, defineComponent, ref, watch, type PropType } from 'vue';
import { Modal, Image, message, Upload, DatePicker, InputNumber } from 'ant-design-vue';
import { officeMime } from '@senche/constants';
import { download, uploadAttachment } from '../../request/admin-api.ts';
import { groups, write, dossier, type Detail, type Field } from '../dossier.ts';

export default defineComponent({
  components: {
    AImage: Image,
    AUpload: Upload,
    ADatePicker: DatePicker,
    AInputNumber: InputNumber,
  },
  props: {
    record: { type: Object as PropType<Detail>, required: true },
    categories: Array,
    refreshing: Boolean,
    reload: { type: Function as PropType<() => Promise<void>>, required: true },
  },
  setup(props) {
    const r = computed(() => props.record),
      note = ref(''),
      editing = ref(false),
      submitting = ref(false),
      busy = computed(() => submitting.value || props.refreshing),
      tab = ref('basic'),
      draft = ref<Record<string, string>>({}),
      fileNames = ref<Record<string, string>>({}),
      cat = ref(''),
      affected = ref<Field[]>(),
      conflict = ref(false),
      failure = ref('');
    const tabs = computed(() => Object.keys(groups).filter((g) => r.value.rights[g]));
    watch(
      r,
      (v, old) => {
        if (!v.admin || v.id !== old?.id || note.value === (old.decisions.note || ''))
          note.value = v.decisions.note || '';
        if (!tabs.value.includes(tab.value)) tab.value = tabs.value[0];
        failure.value = '';
        conflict.value = false;
        editing.value = false;
        cat.value = '';
        affected.value = undefined;
      },
      { immediate: true },
    );
    const fields = computed(() =>
      r.value.fields.filter(
        (f) =>
          f.group === tab.value &&
          (!f.when || (editing.value ? draft.value : r.value.values)[f.when] === f.equals),
      ),
    );
    function missing(g: string) {
      return r.value.fields
        .filter((f) => f.group === g && r.value.missing.includes(f.key))
        .map((f) => f.label);
    }
    function edit() {
      draft.value = { ...r.value.values };
      fileNames.value = {};
      editing.value = true;
    }
    function confirmAction(op: string, value?: string, policy?: string) {
      const item = r.value;
      const action = policy === 'clear' ? '清空不适用的资料并切换品类' : value;
      const subject =
        op === 'qa'
          ? '资质审核'
          : op === 'bid'
            ? '报价审核'
            : op === 'decision'
              ? '产品会'
              : '品类';
      Modal.confirm({
        title: '确认' + action + '？',
        content: item.name + ' · ' + subject + (policy === 'clear' ? '（保留历史记录和附件）' : ''),
        okText: '确认',
        cancelText: '取消',
        okType: 'danger',
        onOk: () => {
          if (item === r.value) return run(op, value, policy);
        },
      });
    }
    async function run(op: string, value?: string, policy?: string) {
      if (busy.value) return;
      submitting.value = true;
      failure.value = '';
      conflict.value = false;
      const current = r.value;
      try {
        if (op === 'preview') {
          const affectedFields = (await dossier<{ affected: Field[] }>(r.value.id, op, { value }))
            .affected;
          if (current === r.value && cat.value === value) affected.value = affectedFields;
          return;
        }
        const changes = Object.fromEntries(
          fields.value
            .filter((f) => draft.value[f.key] !== r.value.values[f.key])
            .map((f) => [f.key, draft.value[f.key] ?? null]),
        );
        await write(
          r.value,
          op,
          op === 'save'
            ? { group: tab.value, changes }
            : op === 'decision'
              ? { value, note: note.value }
              : { value, policy },
        );
        message.success('已保存');
        editing.value = false;
        await props.reload();
      } catch (e) {
        if (current !== r.value) return;
        conflict.value = e instanceof Error && 'status' in e && e.status === 409;
        failure.value = e instanceof Error ? e.message : '保存失败，请重试';
      } finally {
        submitting.value = false;
      }
    }
    function selectFile(file: File, f: Field) {
      if (!busy.value) void upload(file, f);
      return false;
    }
    async function upload(file: File, f: Field) {
      const target = draft.value;
      submitting.value = true;
      try {
        if (f.type === 'excel' && !/\.xlsx?$/i.test(file.name)) throw Error('请上传 Excel 报价表');
        const ext = file.name.split('.').pop()?.toLowerCase() as keyof typeof officeMime;
        if (f.type === 'image' && !['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
          throw Error('请选择 JPG、PNG 或 WebP 图片');
        target[f.key] = await uploadAttachment(file, r.value.id, officeMime[ext] || file.type);
        if (draft.value === target) fileNames.value[f.key] = file.name;
      } catch (e) {
        message.error(e instanceof Error ? e.message : '上传失败');
      } finally {
        submitting.value = false;
      }
    }
    const photo = ref('');
    function closePhoto() {
      if (photo.value) URL.revokeObjectURL(photo.value);
      photo.value = '';
    }
    let request = 0;
    function resetPhoto() {
      request++;
      closePhoto();
    }
    watch(() => r.value.id, resetPhoto);
    onBeforeUnmount(resetPhoto);
    async function open(key: string) {
      const ticket = ++request;
      try {
        await download(
          'samples/' + r.value.id + '/dossier-file',
          { key },
          r.value.files[key]?.name || '附件',
          (blob) => {
            if (ticket !== request) return;
            closePhoto();
            photo.value = URL.createObjectURL(blob);
          },
        );
      } catch {
        message.error('无法读取附件，请刷新后重试');
      }
    }
    return {
      r,
      note,
      editing,
      busy,
      tab,
      draft,
      cat,
      affected,
      failure,
      conflict,
      tabs,
      fields,
      missing,
      edit,
      run,
      fileNames,
      selectFile,
      photo,
      resetPhoto,
      open,
      groups,
      confirmAction,
      labels: {
        intakeCheck: '收样核验',
        qa: '资质审核',
        bid: '报价审核',
        decision: '产品会',
        note: '保存意见',
        rejoin: '重新上会',
        add: '加入名单',
        remove: '移出名单',
        save: '更新资料',
        category: '切换品类',
      },
    };
  },
  template: `
 <a-image v-if="photo" :src="photo" :width="0" :height="0" :preview="{visible:true,onVisibleChange:resetPhoto}"/>
 <a-alert v-if="failure" type="error" :message="conflict ? '资料已更新，本次修改未保存。请先复制需要保留的内容。' : failure" show-icon>
 <template v-if="conflict" #action><a-button size="small" @click="reload()">加载最新资料</a-button></template></a-alert>
 <a-card :bordered="false">
 <a-space wrap><strong v-if="r.owner">{{r.owner}}</strong><span>实收 {{r.received}} 件</span><span>在库 {{r.stock}} 件</span>
 <a-tag v-if="r.admin || r.decisions.decision" color="orange">{{r.decisions.decision||'未评审'}}</a-tag>
 <a-tag v-if="r.round" color="blue">{{r.done?'本轮已评审':'本轮待评审'}}</a-tag>
 <template v-if="r.admin">
 <a-button v-if="r.decisions.decision==='留样'&&(!r.round||r.done)" type="primary" :disabled="busy||editing" @click="run('rejoin')">重新上会</a-button>
 <a-button v-if="r.round||r.decisions.decision!=='留样'" :disabled="busy||editing" @click="run(r.round?'remove':'add')">{{r.round?'移出名单':'加入上会名单'}}</a-button>
 </template></a-space><slot name="summary"/>
 </a-card>
 <a-row v-if="r.admin" :gutter="[16,16]">
 <a-col :xs="24" :xl="12"><a-card title="样品审核" size="small">
 <a-list :data-source="['qa','bid']"><template #renderItem="{item}">
 <a-list-item><a-list-item-meta :title="labels[item]+' · '+(r.decisions[item]||'待审核')">
 <template #description><a-button type="link" size="small" :disabled="editing" @click="tab=item==='qa'?'qualification':'pricing'">
 {{item==='qa'?((r.values.supplier_risk_free==='yes'?'无风险':r.values.supplier_risk_free==='no'?'有风险':'风险待填')+' · '+(r.values.credentials_complete==='yes'?'资质齐全':r.values.credentials_complete==='no'?'资质不齐全':'资质待填')):((r.values.buyer_quoted_price==null||r.values.buyer_quoted_price===''?'报价待填':r.values.buyer_quoted_price+' 元')+' · BOM '+(r.values.buyer_bom_file||r.values.other_bom_file?'已上传':'待上传'))}}</a-button></template>
 </a-list-item-meta><a-space><a-button v-for="v in ['通过','不通过']" :danger="v==='不通过'" :disabled="busy||editing||r.decisions[item]===v" @click="v==='不通过'?confirmAction(item,v):run(item,v)" >{{v}}</a-button></a-space></a-list-item>
 </template></a-list></a-card></a-col>
 <a-col :xs="24" :xl="12"><a-card title="产品会评审" size="small">
 <a-textarea v-model:value="note" :rows="3" :maxlength="1000" placeholder="填写评审意见（选填）"/>
 <a-space wrap style="margin-top:16px"><a-button type="link" :disabled="busy||editing||note===(r.decisions.note||'')" @click="run('note',note)">保存备注</a-button>
 <a-button v-for="v in ['定品','留样','淘汰']" :type="v==='定品'?'primary':'default'" :danger="v==='淘汰'" :disabled="busy||editing" @click="v==='淘汰'?confirmAction('decision',v):run('decision',v)" >{{v}}</a-button>
 </a-space></a-card></a-col></a-row>
 <a-card size="small" title="样品资料" v-if="tabs.length">
 <template #extra><a-space><a-button v-if="!editing&&r.rights[tab]===2&&!r.archived" @click="edit">编辑资料</a-button>
 <template v-if="editing"><a-button :disabled="busy" @click="editing=false">取消</a-button><a-button type="primary" :loading="busy" @click="run('save')">保存修改</a-button></template></a-space></template>
 <a-tabs v-model:activeKey="tab"><a-tab-pane v-for="g in tabs" :key="g" :disabled="editing&&tab!==g">
 <template #tab>{{groups[g]}} <a-badge :count="missing(g).length" color="orange"/></template></a-tab-pane></a-tabs>
 <a-alert v-if="missing(tab).length" :message="'待补充 · '+missing(tab).join('、')" type="warning" style="margin-bottom:16px"/>
 <a-descriptions v-if="!editing" bordered size="small" :column="2"><a-descriptions-item v-for="f in fields" :key="f.key" :label="f.label">
 <a-button v-if="r.files[r.values[f.key]]" type="link" @click="open(r.values[f.key])">{{r.files[r.values[f.key]].name}}</a-button>
 <span v-else>{{f.options?.[r.values[f.key]]??f.previousLabel??r.values[f.key]??'—'}}</span></a-descriptions-item></a-descriptions>
 <a-form v-else layout="vertical"><a-row :gutter="16"><a-col v-for="f in fields" :key="f.key" :xs="24" :lg="12"><a-form-item :label="f.label" :required="f.required">
 <a-space v-if="f.type==='select'" wrap><a-radio-group v-model:value="draft[f.key]"><a-radio v-for="(label,v) in f.options" :value="v">{{label}}</a-radio></a-radio-group>
 <a-button v-if="draft[f.key]" type="link" size="small" @click="draft[f.key]=''">清空选择</a-button></a-space>
 <template v-else-if="['image','file','excel'].includes(f.type)"><a-space wrap><span v-if="draft[f.key]">{{fileNames[f.key] || r.files[draft[f.key]]?.name}}</span><a-upload :show-upload-list="false" :disabled="busy" :before-upload="file=>selectFile(file,f)" :accept="f.type==='excel'?'.xls,.xlsx':f.type==='image'?'image/*':undefined" ><a-button :loading="busy">{{draft[f.key]?'替换附件':'上传附件'}}</a-button></a-upload><a-button v-if="draft[f.key]" type="link" :disabled="busy" @click="draft[f.key]=''">移除附件</a-button></a-space></template>
 <a-date-picker v-else-if="f.type==='date'" value-format="YYYY-MM-DD" v-model:value="draft[f.key]"/>
 <a-input-number v-else-if="f.type==='number'" string-mode :min="0" v-model:value="draft[f.key]"/>
 <a-input v-else v-model:value="draft[f.key]"/></a-form-item></a-col></a-row></a-form>
 <div v-if="tab==='basic'&&r.admin&&!editing"><a-divider/><a-space direction="vertical" :size="12"><strong>样品品类</strong><a-space wrap>
 <a-select :disabled="busy" style="width:220px" placeholder="选择品类" :value="cat||r.category||undefined" :options="categories.map(x=>({label:x.name,value:x.id}))" @change="v=>{cat=v;affected=undefined}"/>
 <a-button :disabled="!cat||busy" @click="run('preview',cat)">切换品类</a-button></a-space></a-space>
 <div v-if="affected" style="margin-top:16px"><p>{{affected.length?'不再适用 · '+affected.map(x=>x.label).join('、'):'没有需要清理的值'}}</p>
 <a-space wrap><a-button :disabled="busy" @click="cat='';affected=undefined">取消</a-button><a-button v-if="affected.length" danger @click="confirmAction('category',cat,'clear')">清空当前值并保留历史</a-button><a-button type="primary" @click="run('category',cat,'keep')">保留并切换</a-button></a-space></div></div>
 </a-card>
 <a-collapse v-if="r.history.length"><a-collapse-panel key="log" header="操作记录"><a-list :data-source="r.history"><template #renderItem="{item}"><a-list-item><a-space direction="vertical" size="small"><span>{{item.actor}} · {{labels[item.op]}} {{groups[item.group]||item.value}}　{{new Date(item.at).toLocaleString()}}</span>
 <span v-for="a in item.previous" :key="a.label">{{a.label}}{{item.op==='intakeCheck'?'':'修改前'}} ·
 <a-button v-if="a.fileKey && r.files[a.fileKey]" type="link" size="small" @click="open(a.fileKey)">{{r.files[a.fileKey].name}}</a-button>
 <template v-else>{{a.text||'附件不可用'}}</template></span></a-space></a-list-item></template></a-list></a-collapse-panel></a-collapse>`,
});
