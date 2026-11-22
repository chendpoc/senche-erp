const api = require('../../services/warehouse-api');
const { toast, confirm, backToList } = require('../../services/page-utils');
const { prompt, choose, guardPage } = require('../../services/page-utils');
Page(guardPage({
  data: { loading: true, sample: null, tab: 'archive', user: {}, logs: [], busy: false, cardVisible: false, codeVisible: false, sellingPoints: [], tabs: [{ value: 'archive', label: '样品档案' }, { value: 'logistics', label: '寄样物流' }, { value: 'history', label: '操作记录' }] },
  onLoad(options) { this.id = options.id; this.unitId = options.unitId || ''; if (options.saved) toast('样品资料已保存'); },
  async onShow() { await this.refresh(); },
  async refresh() {
    const result = await api.getSample(this.id);
    if (!result) { this.setData({ loading: false, sample: null }); return; }
    const { sample } = result;
    result.units = (result.units || sample.units || []).map((u) => ({...u, selected: u.id === this.unitId, label:({stored:'在库',consumed:'已消耗',returned:'已退样',scrapped:'已报废'})[u.status] || u.status}));
    result.exceptions = result.exceptions || sample.exceptions || [];
    result.receipts = result.receipts || sample.receipts || [];
    const timeline = [];
    if (sample.receipt) timeline.push({ title: sample.settled ? '核收已结清' : '已部分入库，仍待收齐', text: `${sample.receipt.receiver} · 实收 ${sample.receipt.quantity} 件 · ${sample.shelfName}`, time: sample.receipt.receivedAt });
    if (sample.status !== 'pending') {
      timeline.push({ title: sample.settled ? '核收已结清' : (sample.receipt ? '已部分入库' : '运输中'), text: sample.settled ? ('累计实收 ' + sample.receivedQuantity + ' 件，历史差额 ' + sample.historicalGap + ' 件') : ('仍待管理员核收 ' + sample.remainingQuantity + ' 件'), time: sample.receipt ? sample.receipt.receivedAt : '预计 1–2 天送达（演示）' });
      timeline.push({ title: '已寄出', text: `${sample.carrier}已揽收`, time: sample.shippedAt });
    }
    timeline.push({ title: '待寄出', text: `${sample.ownerName}已填报寄样信息`, time: sample.createdAt });
    this.setData({ ...result, timeline, tabs: [{value:'archive',label:'样品档案'}].concat(sample.logisticsVisible ? [{value:'logistics',label:'寄样物流'}] : []).concat([{value:'history',label:'操作记录'}]), tab: !sample.logisticsVisible && this.data.tab === 'logistics' ? 'archive' : this.data.tab, loading: false, sellingPoints: String(sample.sellingPoints || '').split(/[；;\n]+/).map((s) => s.trim()).filter(Boolean) });
  },
  changeTab(e) { this.setData({ tab: e.currentTarget.dataset.tab }); },
  edit() { wx.navigateTo({ url: `/pages/sample-form/index?id=${encodeURIComponent(this.id)}` }); },
  receive() { wx.navigateTo({ url: `/pages/sample-receive/index?id=${encodeURIComponent(this.id)}` }); },
  async ship() {
    if (this.data.busy || !await confirm('确认样品已寄出', `${this.data.sample.carrier} ${this.data.sample.trackingNo}\n确认后状态更新为「运输中」。`, '确认寄出')) return;
    this.setData({ busy: true });
    try { await api.shipSample(this.id); await this.refresh(); this.setData({ tab: 'logistics' }); toast('已记录寄出'); } finally { this.setData({ busy: false }); }
  },
  async remove() {
    if (this.data.busy || !await confirm('归档样品', '仅从普通样品库隐藏；库存、待办和操作记录保留，管理员仍可继续处理。', '删除')) return;
    this.setData({ busy: true });
    try { await api.deleteSample(this.id); wx.reLaunch({ url: '/pages/samples/index' }); } finally { this.setData({ busy: false }); }
  },
  toggleUnit(e) { const id = e.currentTarget.dataset.id; this.setData({units:this.data.units.map((u) => ({...u,selected:u.id === id ? !u.selected : u.selected}))}); },
  async dispose() {
    const ids = this.data.units.filter((u) => u.selected && u.status === 'stored').map((u) => u.id);
    if (!ids.length) { toast('请先选择在库单件'); return; }
    const action = await choose('处置 ' + ids.length + ' 件实物',[{label:'消耗',id:'consumed'},{label:'退样',id:'returned'},{label:'报废',id:'scrapped'}]); if (!action) return;
    const reason = await prompt('填写处置原因'); if (!reason) return;
    let destination = '';
    if (action.id === 'returned') { destination = await prompt('退样去向 / 收件人及运单说明'); if (!destination) return; }
    if (!await confirm('确认处置单件', '本次选择 ' + ids.length + ' 件，确认后减少在库数量。')) return;
    await api.disposeUnits(this.id,ids,action.id,reason,destination); await this.refresh(); toast('实物处置已记录');
  },
  async exceptionOpen() {
    const kind = await choose('异常类型',[{label:'少件 / 未收到',id:'quantity'},{label:'破损',id:'damaged'},{label:'错货',id:'wrong'},{label:'其他',id:'other'}]); if (!kind) return;
    const note = await prompt('异常说明（仅填公共业务信息）'); if (!note) return;
    const state = await api.getSnapshot();
    const who = await choose('指定负责人',state.users.filter((u) => u.active !== false).map((u) => ({label:u.name,id:u.id}))); if (!who) return;
    await api.openException(this.id,{kind:kind.id,note,assigneeId:who.id}); await this.refresh();
  },
  async exceptionNote(e) { const note = await prompt('追加跟进说明'); if (!note) return; await api.addExceptionNote(e.currentTarget.dataset.id,note); await this.refresh(); },
  async exceptionClose(e) {
    const resolution = await prompt('填写实际处理结果'); if (!resolution) return;
    let shortClose = false;
    const ex = this.data.exceptions.find((x) => x.id === e.currentTarget.dataset.id);
    if (ex.kind === 'quantity' && this.data.sample.remainingQuantity > 0) {
      if (!await confirm('确认按实收结清', '仍缺 ' + this.data.sample.remainingQuantity + ' 件。确认不再到货后结束收货，原申报和缺件历史保留。')) return;
      shortClose = true;
    }
    await api.resolveException(ex.id,{resolution,shortClose}); await this.refresh();
  },
  copyCode() { wx.setClipboardData({ data: this.data.sample.code }); },
  copyTracking() { wx.setClipboardData({ data: this.data.sample.trackingNo }); },
  previewImage(e) { const urls = this.data.sample.imageUrls || this.data.sample.images; wx.previewImage({ current: urls[e.currentTarget.dataset.index], urls }); },
  openCard() { this.setData({ cardVisible: true }); },
  closeCard() { this.setData({ cardVisible: false }); },
  copyCard() { const s = this.data.sample; wx.setClipboardData({ data: `${s.name}\n${s.brand}\n${s.code}\n${this.data.sellingPoints.map((p, i) => `${i + 1}. ${p}`).join('\n')}` }); },
  openCode() { this.setData({ codeVisible: true }); },
  closeCode() { this.setData({ codeVisible: false }); },
  goBack: backToList,
}));
