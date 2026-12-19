const { beginPageRead, cancelPageRead, withAuthGuard, withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const api = require('../../services/warehouse-api');
const { backToList, catalogOptions, guardPage, toast } = require('../../services/page-utils');

type CategoryNode = {
  id: string; parentId: string; name: string; label: string; path: string[];
  hasChildren?: boolean; hasSamples?: boolean;
};
type RowEvent = { currentTarget: { dataset: { id: string } } };

Page(guardPage({
  data: { picking: false, allowed: false, loading: true, busy: false, error: '', activeId: '',
    current: null, trail: [], children: [], tree: [], expanded: [], menu: null, removing: null, edit: '', editName: '', editCode: '', editFood: false, editTop: false, editParent: '', editFoodOptions: ['非食品类', '食品类'], editError: '' },
  onLoad(options) {
    this.initialId = options.id || '';
    this.setData({ picking: options.mode === 'pick' });
    wx.setNavigationBarTitle({ title: this.data.picking ? '选择样品分类' : '分类管理' });
  },
  goBack: backToList,
  onShow() { return this.refresh(); },
  onHide() {
    cancelPageRead(this);
    this.nodes = [];
    this.setData({ loading: true, allowed: false, menu: null, removing: null, edit: '', current: null, tree: [], children: [], trail: [] });
  },
  onUnload() { this.gone = true; },
  async refresh() {
    const current = beginPageRead(this);
    try {
      const state = await api.getSnapshot();
      if (this.gone || !current()) return;
      const allowed = this.data.picking || withAuthGuard(api, state)('warehouse:category:manage', () => state.user.role === 'admin');
      this.nodes = allowed ? catalogOptions(state) : [];
      if (!allowed) this.setData({ menu: null, removing: null, edit: '' });
      this.setData({ allowed, loading: false, error: allowed ? '' : '仅管理员可维护分类' });
      this.enter(this.initialId || this.data.activeId);
      this.initialId = '';
    } catch (error) {
      if (this.gone || !current()) return;
      this.nodes = [];
      this.setData({ menu: null, removing: null, edit: '', tree: [], allowed: false, loading: false, error: error.message || '无法读取分类' });
    }
  },
  enter(id: string) {
    const nodes: CategoryNode[] = this.nodes || [];
    const current = nodes.find(node => node.id === id) || null;
    const activeId = current?.id || '';
    const trail: CategoryNode[] = [];
    for (let node = current; node; node = nodes.find(row => row.id === node.parentId)) trail.unshift(node);
    const expanded: string[] = this.data.expanded;
    const visible = new Set(['']);
    const tree = nodes.filter(node => {
      if (!visible.has(node.parentId)) return false;
      if (expanded.includes(node.id)) visible.add(node.id);
      return true;
    }).map(node => ({ ...node, expanded: expanded.includes(node.id) }));
    this.setData({ current, activeId, trail, tree, children: nodes.filter(node => node.parentId === activeId) });
  },
  toggleNode(event: RowEvent) {
    const id = event.currentTarget.dataset.id;
    const expanded: string[] = this.data.expanded;
    this.setData({ expanded: expanded.includes(id) ? expanded.filter(value => value !== id) : [...expanded, id] });
    this.enter(this.data.activeId);
  },
  navigate(event: RowEvent) { if (!this.data.busy) this.enter(event.currentTarget.dataset.id); },
  backToRoot() { if (!this.data.busy) this.enter(''); },
  pick() {
    if (!this.data.picking || !this.data.current || !this.data.allowed) return;
    this.getOpenerEventChannel().emit('categoryPicked', this.data.current);
    wx.navigateBack();
  },
  startAdd() { this.openEdit('add', null); },
  async openEdit(operation: string, node: CategoryNode | null) {
    if (this.data.picking || !this.data.allowed || this.data.busy) return;
    this.editNode = node;
    this.setData({ menu: null });
    const parentLabel = (operation === 'rename' ? node?.path.slice(0, -1).join(' / ') : node?.label) || '全部分类';
    this.setData({
      edit: operation,
      editName: operation === 'rename' ? node?.name : '',
      editCode: '',
      editFood: false,
      editTop: operation === 'add' ? !node : Boolean(node && node.path.length === 1),
      editParent: parentLabel,
      editError: '',
    });
    if (operation === 'rename' && node && api.getCategory) {
      try {
        const current = await api.getCategory(node.id);
        if (this.data.edit === operation && this.editNode === node) {
          this.setData({ editCode: current?.codePrefix || '', editFood: Boolean(current?.isFood) });
        }
      } catch (error) {
        if (this.data.edit === operation) this.setData({ editError: error.message || '分类信息读取失败' });
      }
    }
  },
  clearName() { if (this.data.edit && !this.data.busy) this.setData({ editName: '', editError: '' }); },
  closeEdit() { if (!this.data.busy) this.setData({ edit: '', editError: '' }); },
  inputName(event) { this.setData({ editName: event.detail.value, editError: '' }); },
  inputCode(event) { this.setData({ editCode: String(event.detail.value || '').toUpperCase(), editError: '' }); },
  pickFood(event) { this.setData({ editFood: Number(event.detail.value) === 1, editError: '' }); },
  actions(event: RowEvent) {
    if (!this.data.allowed || this.data.picking || this.data.busy) return;
    const node = this.nodes.find((entry: CategoryNode) => entry.id === event.currentTarget.dataset.id);
    if (node) this.setData({ menu: node });
  },
  closeMenu() { this.setData({ menu: null }); },
  menuAdd() { if (this.data.menu) this.openEdit('add', this.data.menu); },
  menuRename() { if (this.data.menu) this.openEdit('rename', this.data.menu); },
  askRemove() {
    const node = this.data.menu;
    if (!node || node.hasChildren || node.hasSamples || this.data.picking || !this.data.allowed) return;
    this.setData({ menu: null, removing: node });
  },
  cancelRemove() { if (!this.data.busy) this.setData({ removing: null }); },
  async remove() {
    const node = this.data.removing;
    if (node) await this.write({ operation: 'remove', id: node.id, previousName: node.name });
  },
  async save() {
    const node = this.editNode;
    const name = this.data.editName.trim();
    const codePrefix = this.data.editCode.trim().toUpperCase();
    if (!name) { this.setData({ editError: '请填写分类名称' }); return; }
    if (!/^[A-Z0-9]{1,16}$/.test(codePrefix)) { this.setData({ editError: '编码前缀须为 1–16 位大写字母或数字' }); return; }
    await this.write(this.data.edit === 'rename'
      ? { operation: 'rename', id: node.id, previousName: node.name, name, codePrefix,
          ...(this.data.editTop ? { isFood: this.data.editFood } : {}) }
      : { operation: 'add', parentId: node?.id || '', name, codePrefix,
          ...(this.data.editTop ? { isFood: this.data.editFood } : {}) });
  },
  async write(command) {
    if (!this.data.allowed || this.data.picking) return;
    return withSubmitLock(this, async () => {
      try {
        const result = await api.maintainCategory(command);
        if (this.gone) return;
        const id = result?.id || command.id;
        if (!id) throw new Error('未收到新增分类的确认结果，请核对后重试');
        if (command.operation === 'add' && command.parentId) {
          const expanded = new Set(this.data.expanded);
          for (let parent = this.nodes.find(node => node.id === command.parentId); parent;
            parent = this.nodes.find(node => node.id === parent.parentId)) expanded.add(parent.id);
          this.setData({ expanded: [...expanded] });
        }
        await this.refresh();
        if (this.gone) return;
        const row = this.nodes.find(node => node.id === id);
        if (!this.data.allowed || this.data.error || (command.operation === 'remove' ? Boolean(row) : row?.name !== command.name))
          throw new Error('分类写入结果未能回读，请刷新核对');
        this.setData({ edit: '', removing: null });
        toast('分类已更新');
      } catch (error) {
        if (this.gone) return;
        await this.refresh();
        this.setData(this.data.edit ? { editError: error.message } : { removing: null, error: error.message });
      }
    }, { editError: '', error: '' }, () => !this.gone);
  },
}));
