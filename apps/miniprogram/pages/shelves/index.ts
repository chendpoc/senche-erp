const { shelfStock } = require('../../services/shelf-stock');
const { beginPageRead, cancelPageRead, withAuthGuard, withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const warehouse = require('../../services/warehouse-api');
const { backToList, detail, guardPage, sampleThumbnail, toast } = require('../../services/page-utils');

type Shelf = { id: string; name: string; code: string; area?: string; enabled?: boolean; statusLabel: string; count: number; stockQuantity: number };
type RowEvent = { currentTarget: { dataset: { id: string } } };

Page(guardPage({
  data: { admin: false, loading: true, busy: false, error: '', shelves: [], filteredShelves: [], shelf: null, rows: [], filtered: [], search: '', shelfSearch: '',
    viewing: false, menu: null, removing: null, codeVisible: false, tag: null, payload: '', edit: '', name: '', editError: '' },
  onLoad(options) {
    this.shelfId = options.id || '';
    this.setData({ viewing: Boolean(this.shelfId) });
    wx.setNavigationBarTitle({ title: this.shelfId ? '货架详情' : '货架' });
  },
  goBack: backToList,
  onShow() { return this.refresh(); },
  onHide() {
    cancelPageRead(this);
    this.setData({ loading: true, admin: false, shelves: [], filteredShelves: [], rows: [], filtered: [], shelf: null, tag: null, menu: null, removing: null,
      search: '', shelfSearch: '', codeVisible: false, edit: '', payload: '' });
  },
  onUnload() { this.gone = true; },
  async refresh() {
    const current = beginPageRead(this);
    try {
      const state = warehouse.getShelves ? await warehouse.getShelves(this.shelfId) : await warehouse.getSnapshot();
      if (this.gone || !current()) return;
      const admin = withAuthGuard(warehouse, state)('warehouse:shelf:manage', () => state.user.role === 'admin');
      const shelves: Shelf[] = state.shelves.map(item => ({
        ...item,
        statusLabel: item.enabled === true ? '启用' : (item.enabled === false ? '停用' : '—'),
      }));
      if (!admin) this.setData({ menu: null, removing: null, edit: '' });
      const shelf = shelves.find(item => item.id === this.shelfId) || null;
      const records = admin ? state.samples.concat(state.archivedSamples || []) : state.samples;
      const rows = shelf ? records.flatMap(sample => {
        const stock = shelfStock(sample, shelf.id);
        if (!stock.length) return [];
        const received = stock.map(unit => unit.receivedAt || '').filter(Boolean).sort().pop() || '';
        return [{ id: sample.id, sampleId: sample.id, name: sample.name, code: sample.code, archived: sample.deleted, quantity: stock.reduce((sum, item) => sum + item.quantity, 0),
          owner: sample.ownerName, thumb: sampleThumbnail(sample), icon: sample.icon, received: received.slice(0, 10) }];
      }) : [];
      const error = this.shelfId && !shelf ? '货架已删除或不可查看' : (!admin && !this.shelfId ? '仅管理员可维护货架' : '');
      const tag = this.data.codeVisible ? shelves.find(item => item.id === this.data.tag?.id) || null : null;
      const visibleShelves = admin ? shelves : [];
      this.setData({ filtered: this.matchRows(rows, this.data.search), admin, shelves: visibleShelves,
        filteredShelves: this.matchShelves(visibleShelves, this.data.shelfSearch), shelf, rows, tag, codeVisible: Boolean(tag),
        payload: tag ? 'senche://shelf/' + tag.id : '', error, loading: false });
    } catch (error) {
      if (this.gone || !current()) return;
      this.setData({ admin: false, shelves: [], filteredShelves: [], rows: [], filtered: [], shelf: null, tag: null, menu: null, removing: null, codeVisible: false, edit: '',
        payload: '', loading: false, error: error.message || '无法读取货架' });
    }
  },
  matchRows(rows, text: string) {
    const keyword = text.trim().toLowerCase();
    return rows.filter(row => [row.name, row.code].some(value => String(value || '').toLowerCase().includes(keyword)));
  },
  matchShelves(rows: Shelf[], text: string) {
    const keyword = text.trim().toLowerCase();
    return rows.filter(row => [row.name, row.code, row.area].some(value => String(value || '').toLowerCase().includes(keyword)));
  },
  searchShelf(event) {
    const search = event.detail.value;
    this.setData({ search, filtered: this.matchRows(this.data.rows, search) });
  },
  searchShelves(event) {
    const shelfSearch = event.detail.value;
    this.setData({ shelfSearch, filteredShelves: this.matchShelves(this.data.shelves, shelfSearch) });
  },
  thumbnailError(event: RowEvent) {
    const rows = this.data.rows.map(row => row.id === event.currentTarget.dataset.id ? { ...row, thumb: '' } : row);
    this.setData({ rows, filtered: this.matchRows(rows, this.data.search) });
  },
  viewShelf(event: RowEvent) {
    wx.navigateTo({ url: '/pages/shelves/index?id=' + encodeURIComponent(event.currentTarget.dataset.id) });
  },
  openSample(event: RowEvent) { detail(event.currentTarget.dataset.id); },
  showCode(event: RowEvent) {
    const id = event.currentTarget.dataset.id;
    const shelf = this.data.shelf?.id === id ? this.data.shelf : this.data.shelves.find((row: Shelf) => row.id === id);
    if (shelf) this.setData({ menu: null, codeVisible: true, tag: shelf, payload: 'senche://shelf/' + shelf.id });
  },
  hideCode() { this.setData({ codeVisible: false, tag: null, payload: '' }); },
  openAdd() { this.openEdit('add', null); },
  openEdit(operation: string, shelf: Shelf | null) {
    if (!this.data.admin || this.data.busy) return;
    this.editShelf = shelf;
    this.setData({ menu: null, edit: operation, name: shelf?.name || '', editError: '' });
  },
  clearName() { if (this.data.edit && !this.data.busy) this.setData({ name: '', editError: '' }); },
  closeEdit() { if (!this.data.busy) this.setData({ edit: '', editError: '' }); },
  changeName(event) { this.setData({ name: event.detail.value, editError: '' }); },
  actions(event: RowEvent) {
    if (!this.data.admin || this.data.busy) return;
    const row = this.data.shelves.find((shelf: Shelf) => shelf.id === event.currentTarget.dataset.id);
    if (row) this.setData({ menu: row });
  },
  closeMenu() { this.setData({ menu: null }); },
  menuRename() { if (this.data.menu) this.openEdit('rename', this.data.menu); },
  askRemove() {
    const shelf = this.data.menu;
    if (!shelf || shelf.count || shelf.stockQuantity || !this.data.admin) return;
    this.setData({ menu: null, removing: shelf });
  },
  cancelRemove() { if (!this.data.busy) this.setData({ removing: null }); },
  async remove() {
    const shelf = this.data.removing;
    if (shelf) await this.write({ operation: 'remove', id: shelf.id, previousName: shelf.name });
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
    if (!this.data.admin) return;
    return withSubmitLock(this, async () => {
      try {
        const result = await warehouse.maintainShelf(command);
        if (this.gone) return;
        const id = result?.id || command.id;
        if (!id) throw new Error('未收到新增货架的确认结果，请核对后重试');
        await this.refresh();
        if (this.gone) return;
        const row = this.data.shelves.find(item => item.id === id);
        if (!this.data.admin || this.data.error || (command.operation === 'remove' ? Boolean(row) : row?.name !== command.name))
          throw new Error('货架写入结果未能回读，请刷新核对');
        this.setData({ edit: '', removing: null });
        toast('货架已更新');
      } catch (error) {
        if (this.gone) return;
        await this.refresh();
        this.setData(this.data.edit ? { editError: error.message } : { removing: null, error: error.message });
      }
    }, { editError: '', error: '' }, () => !this.gone);
  },
}));
