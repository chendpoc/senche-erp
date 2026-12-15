const api = require('../../services/warehouse-api');
const kinds = ['bom', 'design', 'risk'];
const statuses = { unselected: '待选品', preparing: '准备中', ready: '已就绪', reselect: '待重新选品', eliminated: '已淘汰' };
const results = { pending: '待审核', passed: '已通过', rejected: '未通过' };
Component({
  properties: { sampleId: { type: String, observer() { if (this.active) this.load(); } } },
  data: { state: null, statusLabel: '', kind: 'bom', labels: ['BOM 报价', '设计', '风控审核'], index: 0,
    history: [], draft: '', revision: 0, saving: false, error: '' },
  lifetimes: { attached() { this.active = true; this.load(); }, detached() { this.active = false; } },
  methods: {
    async load() {
      const id = this.properties.sampleId;
      this.setData({ state: null, history: [], draft: '', error: '' });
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
        .map(row => ({ ...row, label: results[row.result] }));
      this.setData({ index, kind, history, draft: history[0]?.content || '', revision: history[0]?.revision || 0 });
    },
    choose(e) { this.showKind(Number(e.detail.value)); },
    input(e) { this.setData({ draft: e.detail.value }); },
    async save(e) {
      if (this.data.saving || !this.data.state) return;
      const {action,result} = e.currentTarget.dataset;
      const {kind,revision,draft} = this.data;
      const fields = action === 'submit' ? {kind,revision,content:draft} : action === 'review' ? {kind,revision,result} : {};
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
