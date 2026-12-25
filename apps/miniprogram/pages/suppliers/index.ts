const { beginPageRead, cancelPageRead, withAuthGuard } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const server = require('../../services/server-api');
const { accessLost, guardPage } = require('../../services/page-utils');
const { toPageErrorMessage } = require('../../services/ui-request');
const { listSelectableSuppliers } = require('../../services/supplier-api');
const { permissionCode } = require('../../miniprogram_npm/@senche/constants/permissions');
import type { listSelectableSuppliers as readChoices } from '../../services/supplier-api';

type Choice = Awaited<ReturnType<typeof readChoices>>[number];
type Filters = { riskStatus: '' | 'normal' | 'risky' };
type FieldEvent = { detail: { value: string } };
type FilterEvent = { currentTarget: { dataset: { value: Filters['riskStatus'] } } };
const emptyFilters = (): Filters => ({ riskStatus: '' });
const riskLabels = { normal: '风险正常', risky: '风险', blacklisted: '黑名单' };

Page(guardPage({
  data: {
    visible: false,
    allowed: false,
    listStatus: 'loading',
    rows: [] as Choice[],
    meetingVisible: false,
    searchInput: '',
    search: '',
    filters: emptyFilters(),
    draftFilters: emptyFilters(),
    filterVisible: false,
    hasFilters: false,
    hasCriteria: false,
    criteriaText: '',
    page: 1,
    pageSize: 10,
    total: null as number | null,
    hasMore: false,
    pageText: '第 1 页',
    error: '',
  },
  onShow() {
    this.visible = true;
    this.setData({ visible: true });
    return this.refresh();
  },
  onHide() {
    this.choices = [];
    this.visible = false;
    cancelPageRead(this);
    this.setData({
      visible: false,
      allowed: false,
      listStatus: 'loading',
      rows: [],
      total: null,
      hasMore: false,
      filterVisible: false,
      error: '',
    });
  },
  onUnload() {
    this.gone = true;
    this.choices = [];
    this.visible = false;
    cancelPageRead(this);
  },
  showChoices() {
    const { search, filters, page, pageSize } = this.data;
    const status = filters.riskStatus;
    const choices: Choice[] = this.choices || [];
    const matches = choices.filter(row => (!status || row.riskStatus === status) &&
      row.name.toLowerCase().includes(search.toLowerCase()));
    this.setData({
      rows: matches.slice((page - 1) * pageSize, page * pageSize).map(row => ({
        ...row, riskLabel: riskLabels[row.riskStatus], riskClass: row.riskStatus === 'normal' ? '' : 'erp-tag--warning',
      })),
      total: matches.length, hasMore: matches.length > page * pageSize,
      pageText: `第 ${page} 页 共 ${Math.ceil(matches.length / pageSize)} 页`,
      hasFilters: Boolean(status), hasCriteria: Boolean(search || status),
      criteriaText: [search, status && riskLabels[status]].filter(Boolean).join(' · '),
    });
  },
  async refresh() {
    const current = beginPageRead(this);
    this.choices = [];
    this.setData({ listStatus: 'loading', error: '' });
    try {
      await server.startSession();
      const user = server.currentUser();
      const actor = user?.id;
      const permissions = server.permissions();
      const allowed = Boolean(user) && user.active !== false &&
        withAuthGuard(server, { permissions })(permissionCode.warehouseSupplierManage, false);
      if (!current() || this.gone || !this.visible) return;
      if (!allowed) {
        this.setData({
          allowed: false,
          listStatus: 'denied',
          rows: [],
          total: null,
          hasMore: false,
          error: '暂无权限查看供应商，请联系管理员开通权限',
        });
        return;
      }
      const choices = await listSelectableSuppliers();
      if (!current() || this.gone || !this.visible || server.currentUser()?.id !== actor) return;
      this.choices = choices;
      this.setData({
        allowed: true, page: 1, listStatus: 'ready', error: '',
        meetingVisible: server.roleIds().some(id => id === 'super_admin' || id === 'warehouse_manager') &&
          server.hasPerm(permissionCode.samplePresentationView),
      });
      this.showChoices();
    } catch (error) {
      if (!current() || this.gone || !this.visible) return;
      const denied = accessLost(error);
      this.setData({
        allowed: !denied,
        listStatus: denied ? 'denied' : 'error',
        rows: [],
        total: null,
        hasMore: false,
        filterVisible: false,
        error: denied ? '登录状态或供应商权限已失效，请重新登录或联系管理员' : toPageErrorMessage(error, '供应商暂时无法加载，请重试'),
      });
    }
  },
  retry() {
    if (this.data.listStatus !== 'loading') return this.refresh();
  },
  inputSearch(event: FieldEvent) {
    this.setData({ searchInput: event.detail.value });
  },
  applySearch() {
    if (!this.data.allowed || this.data.listStatus === 'loading') return;
    const search = this.data.searchInput.trim();
    this.setData({ search, searchInput: search, page: 1 });
    this.showChoices();
  },
  clearSearch() {
    if (!this.data.allowed || this.data.listStatus === 'loading') return;
    this.setData({ search: '', searchInput: '', page: 1 });
    this.showChoices();
  },
  openFilter() {
    if (!this.data.allowed || this.data.listStatus === 'loading') return;
    this.setData({ draftFilters: { ...this.data.filters }, filterVisible: true });
  },
  closeFilter() {
    this.setData({ filterVisible: false, draftFilters: { ...this.data.filters } });
  },
  noop() {},
  selectFilter(event: FilterEvent) {
    const { value } = event.currentTarget.dataset;
    this.setData({ 'draftFilters.riskStatus': value });
  },
  resetFilters() {
    this.setData({ draftFilters: emptyFilters() });
  },
  applyFilters() {
    if (!this.data.allowed || this.data.listStatus === 'loading') return;
    this.setData({ filters: { ...this.data.draftFilters }, filterVisible: false, page: 1 });
    this.showChoices();
  },
  clearCriteria() {
    if (!this.data.allowed || this.data.listStatus === 'loading') return;
    this.setData({ search: '', searchInput: '', filters: emptyFilters(), draftFilters: emptyFilters(), page: 1 });
    this.showChoices();
  },
  previousPage() {
    if (!this.data.allowed || this.data.listStatus === 'loading' || this.data.page <= 1) return;
    this.setData({ page: this.data.page - 1 });
    this.showChoices();
  },
  nextPage() {
    if (!this.data.allowed || this.data.listStatus === 'loading' || !this.data.hasMore) return;
    this.setData({ page: this.data.page + 1 });
    this.showChoices();
  },
}));
