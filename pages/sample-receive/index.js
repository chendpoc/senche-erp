const api = require('../../services/mock-api');
const { toast, confirm, backToList } = require('../../services/page-utils');
Page({
  data: { loading: true, allowed: false, entries: [], shelves: [], selectedCount: 0, saving: false, receiver: '', finished: false, receivedCount: 0, error: '' },
  onLoad(options) { this.sampleId = options.id || ''; },
  async onShow() {
    const state = await api.getSnapshot();
    if (state.user.role !== 'admin') { this.setData({ allowed: false, loading: false }); return; }
    const candidates = state.samples.filter((s) => s.status === 'transit' && (!this.sampleId || s.id === this.sampleId));
    const previous = this.data.entries;
    const entries = candidates.map((sample) => {
      const old = previous.find((entry) => entry.id === sample.id);
      return { id: sample.id, name: sample.name, code: sample.code, expectedQuantity: sample.quantity, quantity: old ? old.quantity : String(sample.quantity), checked: old ? old.checked : Boolean(this.sampleId), shelfIndex: old ? old.shelfIndex : 0, shelfId: old ? old.shelfId : state.shelves[0].id, note: old ? old.note : '' };
    });
    this.setData({ allowed: true, loading: false, entries, shelves: state.shelves, receiver: state.user.name }); this.updateCount();
  },
  updateCount() { const selectedCount = this.data.entries.filter((e) => e.checked).length; this.setData({ selectedCount, allSelected: Boolean(this.data.entries.length && selectedCount === this.data.entries.length) }); },
  toggle(e) { const index = e.currentTarget.dataset.index; this.setData({ [`entries[${index}].checked`]: !this.data.entries[index].checked }); this.updateCount(); },
  toggleAll() { const checked = !this.data.allSelected; this.setData({ entries: this.data.entries.map((entry) => ({ ...entry, checked })) }); this.updateCount(); },
  input(e) { const { index, field } = e.currentTarget.dataset; this.setData({ [`entries[${index}].${field}`]: e.detail.value, error: '' }); },
  changeShelf(e) { const index = e.currentTarget.dataset.index; const shelfIndex = Number(e.detail.value); this.setData({ [`entries[${index}].shelfIndex`]: shelfIndex, [`entries[${index}].shelfId`]: this.data.shelves[shelfIndex].id }); },
  async submit() {
    if (this.data.saving) return;
    const entries = this.data.entries.filter((e) => e.checked);
    if (!entries.length) { toast('请先选择需要入库的样品'); return; }
    const invalid = entries.find((e) => !Number.isInteger(Number(e.quantity)) || Number(e.quantity) < 1);
    if (invalid) { const error = `${invalid.name}：实收数量应为正整数`; this.setData({ error }); toast(error); return; }
    const differences = entries.filter((e) => Number(e.quantity) !== e.expectedQuantity);
    if (differences.some((e) => !e.note.trim())) { const error = '实收数量与寄样数量不一致，请填写差异备注'; this.setData({ error }); toast(error); return; }
    const message = `将由 ${this.data.receiver} 确认 ${entries.length} 件样品档案入库，共实收 ${entries.reduce((n, e) => n + Number(e.quantity), 0)} 件实物。${differences.length ? `\n其中 ${differences.length} 件档案存在数量差异，已附备注。` : ''}`;
    if (!await confirm('确认签收入库', message, '确认入库')) return;
    this.setData({ saving: true, error: '' });
    try { const received = await api.receiveSamples(entries); this.setData({ finished: true, receivedCount: received.length }); } finally { this.setData({ saving: false }); }
  },
  goBack: backToList,
  toWorkbench() { wx.reLaunch({ url: '/pages/samples/index' }); },
});
