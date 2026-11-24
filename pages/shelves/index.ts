const warehouse = require('../../services/warehouse-api');
const { confirm, detail, guardPage, toast } = require('../../services/page-utils');

type Shelf = { id: string; name: string; code: string; count: number; stockQuantity: number };
type RowEvent = { currentTarget: { dataset: { id: string } } };

Page(guardPage({
  data: { admin: false, loading: true, busy: false, error: '', shelves: [], shelf: null, rows: [],
    viewing: false, codeVisible: false, tag: null, payload: '', edit: '', name: '', editError: '' },
  onLoad(options) {
    this.shelfId = options.id || '';
    this.setData({ viewing: Boolean(this.shelfId) });
    wx.setNavigationBarTitle({ title: this.shelfId ? '货架样品' : '货架管理' });
  },
  onShow() { return this.refresh(); },
  onUnload() { this.gone = true; },
  async refresh() {
    const token = this.token = (this.token || 0) + 1;
    try {
      const state = await warehouse.getSnapshot();
      if (this.gone || token !== this.token) return;
      const admin = state.user.role === 'admin';
      const shelves: Shelf[] = state.shelves;
      const shelf = shelves.find(item => item.id === this.shelfId) || null;
      const records = admin ? state.samples.concat(state.archivedSamples || []) : state.samples;
      const rows = shelf ? records.flatMap(sample => {
        const quantity = (sample.units || []).filter(unit => unit.status === 'stored' && unit.shelfId === shelf.id).length;
        return quantity ? [{ id: sample.id, name: sample.name, code: sample.code, archived: sample.deleted, quantity }] : [];
      }) : [];
      const error = this.shelfId && !shelf ? '货架已删除或不可查看' : (!admin && !this.shelfId ? '仅管理员可维护货架' : '');
      const tag = this.data.codeVisible ? shelves.find(item => item.id === this.data.tag?.id) || null : null;
      this.setData({ admin, shelves: admin ? shelves : [], shelf, rows, tag, codeVisible: Boolean(tag),
        payload: tag ? 'senche://shelf/' + tag.id : '', error, loading: false });
    } catch (error) {
      if (this.gone || token !== this.token) return;
      this.setData({ admin: false, shelves: [], rows: [], shelf: null, tag: null, codeVisible: false, edit: '',
        payload: '', loading: false, error: error.message || '无法读取货架' });
    }
  },
  viewShelf(event: RowEvent) {
    wx.navigateTo({ url: '/pages/shelves/index?id=' + encodeURIComponent(event.currentTarget.dataset.id) });
  },
  openSample(event: RowEvent) { detail(event.currentTarget.dataset.id); },
  showCode(event: RowEvent) {
    const id = event.currentTarget.dataset.id;
    const shelf = this.data.shelf?.id === id ? this.data.shelf : this.data.shelves.find((row: Shelf) => row.id === id);
    if (shelf) this.setData({ codeVisible: true, tag: shelf, payload: 'senche://shelf/' + shelf.id });
  },
  hideCode() { this.setData({ codeVisible: false, tag: null, payload: '' }); },
  openAdd() { this.openEdit('add', null); },
  openEdit(operation: string, shelf: Shelf | null) {
    if (!this.data.admin || this.data.busy) return;
    this.editShelf = shelf;
    this.setData({ edit: operation, name: shelf?.name || '', editError: '' });
  },
  closeEdit() { if (!this.data.busy) this.setData({ edit: '', editError: '' }); },
  changeName(event) { this.setData({ name: event.detail.value, editError: '' }); },
  async actions(event: RowEvent) {
    if (!this.data.admin || this.data.busy) return;
    const row = this.data.shelves.find((shelf: Shelf) => shelf.id === event.currentTarget.dataset.id);
    if (!row) return;
    const selected = await new Promise(resolve => wx.showActionSheet({ itemList: ['重命名', '删除货架'],
      success: result => resolve(result.tapIndex), fail: () => resolve(-1) }));
    if (selected === 0) this.openEdit('rename', row);
    if (selected !== 1) return;
    if (row.count || row.stockQuantity) { toast('货架仍有关联档案或在库实物'); return; }
    if (await confirm('删除空货架', '删除「' + row.name + '」后，原货架码将失效。', '删除')) {
      await this.write({ operation: 'remove', id: row.id, previousName: row.name });
    }
  },
  async save() {
    const name = this.data.name.trim();
    if (!name) { this.setData({ editError: '请填写货架名称' }); return; }
    const shelf = this.editShelf;
    await this.write(this.data.edit === 'rename'
      ? { operation: 'rename', id: shelf.id, previousName: shelf.name, name }
      : { operation: 'add', name });
  },
  async write(command) {
    if (!this.data.admin || this.data.busy) return;
    this.setData({ busy: true, editError: '', error: '' });
    try {
      await warehouse.maintainShelf(command);
      if (this.gone) return;
      this.setData({ edit: '' });
      await this.refresh();
      toast('货架已更新');
    } catch (error) {
      if (this.gone) return;
      await this.refresh();
      this.setData(this.data.edit ? { editError: error.message } : { error: error.message });
    } finally { if (!this.gone) this.setData({ busy: false }); }
  },
}));
