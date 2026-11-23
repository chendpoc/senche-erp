const api = require('../../services/warehouse-api');
const { toast, confirm, backToList } = require('../../services/page-utils');
const { prompt, choose, guardPage } = require('../../services/page-utils');
Page(guardPage({
  data: { loading: true, allowed: false, entries: [], shelves: [], selectedCount: 0, saving: false, receiver: '', finished: false, receivedCount: 0, error: '', parcelQuery: '' },
  onLoad(options) { this.sampleId = options.id || ''; },
  async onShow() {
    const state = await api.getSnapshot();
    if (state.user.role !== 'admin') { this.setData({ allowed: false, loading: false }); return; }
    const candidates = state.samples.concat(state.archivedSamples || []).filter((s) => s.status === 'transit' && (!this.sampleId || s.id === this.sampleId));
    const previous = this.data.entries;
    const entries = candidates.map((sample) => {
      const old = previous.find((entry) => entry.id === sample.id);
      return { visible: true, id: sample.id, name: sample.name, code: sample.code, expectedQuantity: sample.remainingQuantity, parcelText: (sample.parcel ? sample.parcel.carrier + ' ' + sample.parcel.trackingNo : ''), quantity: old ? old.quantity : String(sample.remainingQuantity), checked: old ? old.checked : Boolean(this.sampleId), shelfIndex: old ? old.shelfIndex : 0, shelfId: old ? old.shelfId : (state.shelves[0] || {}).id || '', note: old ? old.note : '' };
    });
    entries.forEach((e) => { e.visible = !this.data.parcelQuery || e.parcelText.includes(this.data.parcelQuery); });
    this.setData({ allowed: true, loading: false, entries, shelves: state.shelves, receiver: state.user.name }); this.updateCount();
  },
  parcelSearch(e) { const parcelQuery = e.detail.value; this.setData({parcelQuery, entries:this.data.entries.map((x) => ({...x,visible:!parcelQuery || x.parcelText.includes(parcelQuery)}))}); this.updateCount(); },
  updateCount() { const selectedCount = this.data.entries.filter((e) => e.visible && e.checked).length; this.setData({ selectedCount, allSelected: Boolean(this.data.entries.some((e) => e.visible) && selectedCount === this.data.entries.filter((e) => e.visible).length) }); },
  toggle(e) { const index = e.currentTarget.dataset.index; this.setData({ [`entries[${index}].checked`]: !this.data.entries[index].checked }); this.updateCount(); },
  toggleAll() { const checked = !this.data.allSelected; this.setData({ entries: this.data.entries.map((entry) => ({ ...entry, checked: entry.visible ? checked : entry.checked })) }); this.updateCount(); },
  input(e) { const { index, field } = e.currentTarget.dataset; this.setData({ [`entries[${index}].${field}`]: e.detail.value, error: '' }); },
  changeShelf(e) { const index = e.currentTarget.dataset.index; const shelfIndex = Number(e.detail.value); this.setData({ [`entries[${index}].shelfIndex`]: shelfIndex, [`entries[${index}].shelfId`]: this.data.shelves[shelfIndex].id }); },
  async submit() {
    if (this.data.saving) return;
    const entries = this.data.entries.filter((e) => e.checked && (!this.data.parcelQuery || e.parcelText.includes(this.data.parcelQuery)));
    if (!this.data.shelves.length) { toast('当前没有可选货架'); return; }
    if (!entries.length) { toast('请先选择需要入库的样品'); return; }
    const invalid = entries.find((e) => !Number.isInteger(Number(e.quantity)) || Number(e.quantity) < 1 || Number(e.quantity) > e.expectedQuantity);
    if (invalid) { const error = `${invalid.name}：本次实收应为正整数且不超过待收量`; this.setData({ error }); toast(error); return; }
    const differences = entries.filter((e) => Number(e.quantity) !== e.expectedQuantity);
    if (differences.some((e) => !e.note.trim())) { const error = '实收数量与寄样数量不一致，请填写差异备注'; this.setData({ error }); toast(error); return; }
    const message = `将由 ${this.data.receiver} 确认 ${entries.length} 件样品档案入库，共实收 ${entries.reduce((n, e) => n + Number(e.quantity), 0)} 件实物。${differences.length ? `\n其中 ${differences.length} 件档案存在数量差异，已附备注。` : ''}`;
    if (!await confirm('确认签收入库', message, '确认入库')) return;
    this.setData({ saving: true, error: '' });
    try {
      const signature = JSON.stringify(entries);
      if (this.commandSignature !== signature) { this.commandSignature = signature; this.commandId = 'receive-' + Date.now() + '-' + Math.random().toString(36).slice(2); }
      const received = await api.receiveSamples(entries, this.commandId);
      this.setData({ finished: true, receivedCount: received.length, partial: entries.some((e) => Number(e.quantity) < e.expectedQuantity) });
    } finally { this.setData({ saving: false }); }
  },
  goBack: backToList,
  toWorkbench() { wx.reLaunch({ url: '/pages/samples/index' }); },
}));
