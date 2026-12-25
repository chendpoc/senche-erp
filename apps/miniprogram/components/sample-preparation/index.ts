type Kind = 'bom' | 'design' | 'risk';
type Value = string | number | boolean | string[] | null;
type Values = Record<string, Value>;
type Option = string | {label: string; value: string};
interface Field {
  field_key: string; label: string; type: string; permission: string;
  value?: Value; validation?: {options?: Option[]}; options?: Option[];
}
interface Revision {
  kind: Kind; revision: number; result: keyof typeof results; fields?: Field[];
  values?: Values; formVersionId?: string; content?: string;
}
interface Preparation {
  status: Parameters<typeof preparationLabel>[0]; canReady?: boolean; forms: Revision[];
  definitions?: {kind: Kind; fields: Field[]; formVersionId: string}[];
}
interface Data {
  state: Preparation | null; statusLabel: string; kind: Kind; labels: string[]; index: number;
  history: Revision[]; fields: ReturnType<typeof project>; formVersionId: string; revision: number;
  saving: boolean; error: string;
}
interface Instance {
  active: boolean; properties: {sampleId: string}; data: Data; setData(patch: Partial<Data>): void;
  load(): Promise<void>; showKind(index: number): void;
}
declare const Component: (options: Record<string,unknown>) => void;
declare const wx: {
  showModal(options: {title: string}): Promise<{confirm: boolean}>;
  chooseMessageFile(options: {count: number; type: string; success(result: {tempFiles: {path: string; name: string; size: number}[]}): void; fail(error: unknown): void}): void;
  showToast(options: {title: string; icon: 'none'}): void;
};
const { warehouseAction } = require('../../miniprogram_npm/@senche/constants/actions');
const { evidenceFile, openSheetDocument } = require('../../services/page-utils');
const api: {
  draftOwner(): string;
  callAction(action: string, args: unknown[]): Promise<{url: string;mime: string;object_key: string}>;
  uploadFlowFile(file: {path: string; name: string; size: number}, id: string): Promise<string>;
  getPreparation(id: string): Promise<Preparation>;
  savePreparation(id: string, action: string, fields: object): Promise<unknown>;
} = require('../../services/warehouse-api');
const kinds: Kind[] = ['bom', 'design', 'risk'];
const { preparationLabel }: typeof import('../../miniprogram_npm/@senche/constants/sample-status') = require('../../miniprogram_npm/@senche/constants/sample-status');
const results = { pending: '待审核', passed: '已通过', rejected: '未通过' };
const inputTypes = new Set(['short_text', 'long_text', 'number', 'decimal', 'date', 'select', 'multi_select', 'file']);
function project(fields: Field[] | undefined, values: Values) {
  return (fields || []).filter(f => f.permission !== 'hidden').map(f => {
    const value = Object.hasOwn(values, f.field_key) ? values[f.field_key] : f.value;
    const options = (f.validation?.options || f.options || []).map(option => {
      const entry = typeof option === 'string' ? {label:option,value:option} : option;
      return {...entry, checked:Array.isArray(value) && value.includes(entry.value)};
    });
    const empty = value == null || value === '' || (Array.isArray(value) && !value.length);
    const writable = inputTypes.has(f.type) && (f.permission === 'editable' ||
      (empty && ['fill_once','supplement_only'].includes(f.permission)));
    const displayValue = (v: Value | undefined) => options.find(option => option.value === v)?.label ?? String(v ?? '');
    return {...f,value:value ?? '',options,writable,display:f.type === 'file' && value ? '已上传' : Array.isArray(value) ? value.map(displayValue).join('、') : displayValue(value)};
  });
}
Component({
  properties: { selectionStage: String, sampleId: { type: String, observer(this: Instance) { if (this.active) this.load(); } } },
  data: { state: null, statusLabel: '', kind: 'bom', labels: ['买手报价', '设计', '风控审核'], index: 0,
    history: [], fields: [], formVersionId: '', revision: 0, saving: false, error: '' },
  lifetimes: { attached(this: Instance) { this.active = true; this.load(); }, detached(this: Instance) { this.active = false; } },
  methods: {
    async load(this: Instance) {
      const id = this.properties.sampleId;
      this.setData({ state: null, history: [], fields: [], formVersionId: '', error: '' });
      if (!id) return;
      try {
        const state = await api.getPreparation(id);
        if (!this.active || id !== this.properties.sampleId) return;
        const workbook = state.definitions?.some(item => item.formVersionId === 'preparation-bom/workbook');
        this.setData({ state, statusLabel: preparationLabel(state.status, state.canReady),
          labels: workbook ? ['买手报价'] : ['买手报价', '设计', '风控审核'] });
        this.showKind(workbook ? 0 : this.data.index);
      } catch (e) { if (this.active && id === this.properties.sampleId) this.setData({error:e instanceof Error ? e.message : '读取准备状态失败'}); }
    },
    showKind(this: Instance, index: number) {
      if (!this.data.state) return;
      const kind = kinds[index];
      const history = this.data.state.forms.filter(row => row.kind === kind).sort((a,b) => b.revision-a.revision)
        .map(row => ({ ...row, label: results[row.result], viewFields: project(row.fields, row.values || {}) }));
      const definition = this.data.state.definitions?.find(item => item.kind === kind);
      const latest = history[0];
      const inputs = definition?.formVersionId === 'preparation-bom/1'
        ? definition.fields.filter(field => field.field_key !== 'buyer_bom_lines') : definition?.fields;
      const fields = project(inputs, latest?.formVersionId === definition?.formVersionId ? latest?.values || {} : {});
      this.setData({ index, kind, history, fields, formVersionId: definition?.formVersionId || '', revision: latest?.revision || 0 });
    },
    choose(this: Instance, e: {detail:{value:string}}) { this.showKind(Number(e.detail.value)); },
    input(this: Instance, e: {currentTarget:{dataset:{fieldIndex: number}}, detail:{value:string|string[]}}) {
      const index = Number(e.currentTarget.dataset.fieldIndex);
      const field = this.data.fields[index];
      if (!field?.writable) return;
      let value: Value = e.detail.value;
      if (field.type === 'select') value = field.options[Number(value)]?.value ?? null;
      if (field.type === 'number' || field.type === 'decimal') value = value === '' ? null : Number(value);
      const fields = this.data.fields.slice();
      fields[index] = {...field, value: value ?? '', display: field.options.find(o => o.value === value)?.label ?? String(value ?? '')};
      this.setData({fields});
    },
    removeFile(this: Instance, e: {currentTarget:{dataset:{fieldIndex:number}}}) {
      if (this.data.saving) return;
      const index = Number(e.currentTarget.dataset.fieldIndex);
      const fields = this.data.fields.slice();
      if (!fields[index]?.writable || fields[index].type !== 'file') return;
      fields[index] = {...fields[index],value:'',display:''};
      this.setData({fields});
    },
    async openFile(this: Instance, e: {currentTarget:{dataset:{file:string}}}) {
      const fileId = e.currentTarget.dataset.file;
      const id = this.properties.sampleId;
      const owner = api.draftOwner();
      const active = () => this.active && id === this.properties.sampleId && owner === api.draftOwner();
      if (!owner || !fileId) return;
      try {
        const file = await api.callAction(warehouseAction.uploadsDownload,[{object_key:fileId}]);
        if (!active()) return;
        if (!file?.url || file.object_key !== fileId) throw new Error('附件不可用');
        await openSheetDocument({...evidenceFile(fileId,file.mime,0),url:file.url},active);
      } catch (cause) {
        if (active()) wx.showToast({title:cause instanceof Error ? cause.message : '附件打开失败',icon:'none'});
      }
    },
    async upload(this: Instance, e: {currentTarget:{dataset:{fieldIndex:number}}}) {
      if (this.data.saving) return;
      const index = Number(e.currentTarget.dataset.fieldIndex);
      const id = this.properties.sampleId;
      this.setData({saving:true});
      try {
        const file = await new Promise<{path:string;name:string;size:number}>((resolve,reject) =>
          wx.chooseMessageFile({count:1,type:'all',success:r=>resolve(r.tempFiles[0]),fail:reject}));
        const value = await api.uploadFlowFile(file,id);
        if (!this.active || id !== this.properties.sampleId) return;
        const fields = this.data.fields.slice();
        fields[index] = {...fields[index],value,display:'已上传'};
        this.setData({fields});
      } catch (cause) {
        if (this.active) wx.showToast({title:cause instanceof Error ? cause.message : '上传失败',icon:'none'});
      } finally {
        if (this.active) this.setData({saving:false});
      }
    },
    async save(this: Instance, e: {currentTarget:{dataset:{action:string;result?:string}}}) {
      if (this.data.saving || !this.data.state) return;
      const {action,result} = e.currentTarget.dataset;
      const {kind,revision,formVersionId} = this.data;
      if (action === 'submit' && !formVersionId) return;
      const values = Object.fromEntries(this.data.fields.filter(f => f.writable).map(f =>
        [f.field_key, f.value === '' ? null : f.value]));
      const fields = action === 'submit' ? {kind,revision,formVersionId,values} : action === 'review' ? {kind,revision,result} : {};
      const id = this.properties.sampleId;
      this.setData({saving:true});
      try {
        if (action === 'eliminate' && !(await wx.showModal({title:'确认淘汰此样品？'})).confirm) return;
        await api.savePreparation(id,action,fields);
        if (this.active && id === this.properties.sampleId) await this.load();
      } catch(e) { if(this.active) wx.showToast({ title:e instanceof Error ? e.message : '操作失败',icon:'none' }); }
      finally { if(this.active) this.setData({saving:false}); }
    },
  },
});
