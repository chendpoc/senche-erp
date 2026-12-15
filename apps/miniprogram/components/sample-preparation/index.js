const api = require('../../services/warehouse-api');
const kinds = ['bom', 'design', 'risk'];
const statuses = { unselected: '待选品', preparing: '准备中', ready: '已就绪', reselect: '待重新选品', eliminated: '已淘汰' };
const results = { pending: '待审核', passed: '已通过', rejected: '未通过' };
const inputTypes = new Set(['short_text', 'long_text', 'number', 'decimal', 'date', 'select', 'multi_select']);
function project(fields, values) {
  return (fields || []).filter(f => f.permission !== 'hidden').map(f => {
    const value = Object.hasOwn(values, f.field_key) ? values[f.field_key] : f.value;
    const options = (f.validation?.options || f.options || []).map(option => {
      const entry = typeof option === 'string' ? {label:option,value:option} : option;
      return {...entry, checked:Array.isArray(value) && value.includes(entry.value)};
    });
    const empty = value == null || value === '' || (Array.isArray(value) && !value.length);
    const writable = inputTypes.has(f.type) && (f.permission === 'editable' ||
      (empty && ['fill_once','supplement_only'].includes(f.permission)));
    const displayValue = v => options.find(option => option.value === v)?.label ?? String(v ?? '');
    return {...f,value:value ?? '',options,writable,display:Array.isArray(value) ? value.map(displayValue).join('、') : displayValue(value)};
  });
}
Component({
  properties: { sampleId: { type: String, observer() { if (this.active) this.load(); } } },
  data: { state: null, statusLabel: '', kind: 'bom', labels: ['BOM 报价', '设计', '风控审核'], index: 0,
    history: [], fields: [], formVersionId: '', revision: 0, saving: false, error: '' },
  lifetimes: { attached() { this.active = true; this.load(); }, detached() { this.active = false; } },
  methods: {
    async load() {
      const id = this.properties.sampleId;
      this.setData({ state: null, history: [], fields: [], formVersionId: '', error: '' });
      if (!id) return;
      try {
        const state = await api.getPreparation(id);
        if (!this.active || id !== this.properties.sampleId) return;
        this.setData({ state, statusLabel: statuses[state.status] });
        this.showKind(this.data.index);
      } catch (e) { if (this.active && id === this.properties.sampleId) this.setData({error:e.message || '读取准备状态失败'}); }
    },
    showKind(index) {
      const kind = kinds[index];
      const history = this.data.state.forms.filter(row => row.kind === kind).sort((a,b) => b.revision-a.revision)
        .map(row => ({ ...row, label: results[row.result], viewFields: project(row.fields, row.values || {}) }));
      const definition = this.data.state.definitions?.find(item => item.kind === kind);
      const latest = history[0];
      const fields = project(definition?.fields, latest?.formVersionId === definition?.formVersionId ? latest?.values || {} : {});
      this.setData({ index, kind, history, fields, formVersionId: definition?.formVersionId || '', revision: latest?.revision || 0 });
    },
    choose(e) { this.showKind(Number(e.detail.value)); },
    input(e) {
      const index = Number(e.currentTarget.dataset.fieldIndex);
      const field = this.data.fields[index];
      if (!field?.writable) return;
      let value = e.detail.value;
      if (field.type === 'select') value = field.options[Number(value)]?.value;
      if (field.type === 'number' || field.type === 'decimal') value = value === '' ? null : Number(value);
      const fields = this.data.fields.slice();
      fields[index] = {...field, value, display: field.options.find(o => o.value === value)?.label ?? String(value ?? '')};
      this.setData({fields});
    },
    async save(e) {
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
      } catch(e) { if(this.active) wx.showToast({ title:e.message || '操作失败',icon:'none' }); }
      finally { if(this.active) this.setData({saving:false}); }
    },
  },
});
