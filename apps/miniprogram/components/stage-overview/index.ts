const { warehouseAction } = require('../../miniprogram_npm/@senche/constants/actions');
const {
  stageSections,
  expandedForms,
} = require('../../miniprogram_npm/@senche/utils/workflow-stage.js');
const { informationField, informationRecordTitle, primaryInformationTab } = require('../../miniprogram_npm/@senche/utils/sample-information.js');
const { accessLost, openSheetDocument, evidenceFile } = require('../../services/page-utils');
const api = require('../../services/warehouse-api');

function displayTime(at) {
  if (!at) return '';
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const digits = (value) => String(value).padStart(2, '0');
  return (
    date.getFullYear() +
    '-' +
    digits(date.getMonth() + 1) +
    '-' +
    digits(date.getDate()) +
    ' ' +
    digits(date.getHours()) +
    ':' +
    digits(date.getMinutes())
  );
}

const theme = {
  active: 'primary',
  needs_rework: 'warning',
  returned: 'warning',
  completed: 'success',
};
function recordStatus(stage, view, forms) {
  const ready = view.activeNodes?.some(n=>n.nodeKey===stage.id && n.status==='ready');
  const approval = view.nodeKey===stage.id && view.allowedActions?.includes('approve');
  if (stage.status === 'completed' || ready) {
    const hasValues = forms?.some(form=>form.fields.some(field=>field.files?.length ||
      !['','未填写','—'].includes(String(field.value ?? '').trim())));
    const hasRecords = forms?.some(form=>form.history.length);
    if (forms?.some(form=>form.fields.some(field=>field.missing)))
      return {statusLabel:'资料缺项',theme:'warning',actionLabel:'修改'};
    const statusLabel = !forms || hasRecords ? '已有记录' : hasValues ? '已有资料' : '暂无资料';
    return {statusLabel,theme:statusLabel==='暂无资料'?'default':'success',actionLabel:'修改'};
  }
  if (stage.status === 'returned' || stage.status === 'needs_rework') return {statusLabel:'待补充',theme:'warning',actionLabel:'填写'};
  if (stage.status === 'active') return {
    statusLabel:approval ? '待审核' : stage.missing.length ? '待填写' : '待办理',
    theme:'warning', actionLabel:approval ? '审核' : '填写',
  };
  if (stage.status === 'skipped') return {statusLabel:'已跳过',theme:'default'};
  if (stage.status === 'archived') return {statusLabel:'已归档',theme:'default'};
  return {statusLabel:'暂无资料',theme:'default'};
}
const scheduleTitles = {
  N5_PRODUCT_MEETING:'排期起算',
  N6A_BUYER_DETAIL:'买手排期',
  N6B_PRICING_BOM:'核价排期',
  N6C_QC_AUDIT:'品控排期',
  N6D_DESIGN:'设计排期',
  N6E_LOGISTICS:'配送排期',
  N7_EXEC_OFFICE:'订单排期',
  N8_CEO_APPROVE:'审批排期',
};
Component({
  properties: { sampleId: String, categoryKey: String, stageKey: String, providedView: Object, separateSchedule: Boolean },
  observers: {
    'sampleId,categoryKey,stageKey,providedView'(id) {
      if (id) this.load();
      else this.clearOverview('请选择样品');
    },
  },
  data: {
    summary: '',
    nextStep: '',
    definitionNumber: 0,
    historyPage: 1,
    hasMoreHistory: false,
    blind: false,
    sections: [],
    bindings: [],
    opened: '',
    forms: [],
    error: '',
    pending: false,
    loading: true,
    problem: '',
    downloading: false,
  },
  lifetimes: {
    detached() {
      this.request = null;
      this.overview = null;
      this.workflowView = null;
    },
  },
  methods: {
    clearOverview(error) {
      this.request = null;
      this.overview = null;
      this.workflowView = null;
      this.setData({
        loading: !error,
        opened: '',
        sections: [],
        bindings: [],
        forms: [],
        summary: '',
        nextStep: '',
        definitionNumber: 0,
        historyPage: 1,
        hasMoreHistory: false,
        blind: false,
        error,
        problem: '',
        pending: false,
        downloading: false,
      });
    },
    current(request) {
      if (!request || this.request !== request) return false;
      if (this.owner === api.draftOwner()) return true;
      this.clearOverview('登录身份已变更，请刷新样品');
      return false;
    },
    async load(force = false) {
      this.clearOverview('');
      this.owner = api.draftOwner();
      const request = (this.request = {});
      try {
        const result = !force && this.data.providedView?.overview?.id === this.data.sampleId
          ? this.data.providedView
          : await api.flowRequest(warehouseAction.workflowCurrentNode, {
            sampleId: this.data.sampleId,
            overview: true,
          });
        if (!this.current(request)) return;
        const overview = result?.overview;
        if (!overview || overview.id !== this.data.sampleId) {
          this.setData({
            loading: false,
            error: result ? '资料暂不可查看，请刷新样品' : '暂无可查看资料',
          });
          return;
        }
        this.overview = overview;
        this.workflowView = result;
        const selected = this.data.stageKey;
        const category = this.data.categoryKey;
        const groups = selected
          ? [{ title:'资料', rows:overview.infos.filter(n=>n.display && n.id===selected) }]
          : stageSections(overview);
        const sections = groups.map((section) => ({
          title: section.title,
          rows: section.rows.map((n) => ({
            ...n,
            title: category === 'schedule' && this.data.separateSchedule && !n.id.startsWith('node_') ? scheduleTitles[n.id] || '排期资料'
              : category ? informationRecordTitle(category,n.id,n.title) : n.title,
            theme: theme[n.status] || 'default',
            ...(category ? recordStatus(n,result) : {}),
            next: n.next.join(' / '),
            missingText: n.missing.join('、'),
          })),
        }));
        const bindings = (result.boundForms || [])
          .filter((b) => b.allowedActions.length)
          .map((b) => ({
            id: b.taskId + '-' + b.formVersionId,
            title: b.title,
            nodeKey: b.nodeKey,
            taskId: b.taskId,
            formVersionId: b.formVersionId,
            status: b.history.length ? '已提交' : b.formRevision ? '已暂存' : '待填写',
          }));
        this.setData({
          sections,
          bindings: category ? [] : bindings,
          loading: false,
          summary: overview.summary,
          nextStep: overview.nextStep || '',
          definitionNumber: overview.definitionNumber || 0,
          blind: overview.blind,
        });
        if (selected && sections[0]?.rows[0]?.hasDetails)
          await this.toggle({ currentTarget:{dataset:{node:selected}} });
      } catch (error) {
        if (this.current(request))
          this.setData({ loading: false, error: error.message || '资料加载失败' });
      }
    },
    retry() { return this.load(true); },
    async toggle(event) {
      const key = event.currentTarget.dataset.node;
      const overview = this.overview;
      const stage = overview?.infos.find((n) => n.id === key && n.display);
      if (!stage || !this.current(this.request)) return;
      const page = Number(event.currentTarget.dataset.page);
      const opened = this.data.opened === key && !page ? '' : key;
      const historyPage = page || 1;
      const pending = !!opened && stage.hasDetails;
      const request = (this.request = {});
      this.setData({
        opened,
        pending,
        historyPage,
        hasMoreHistory: false,
        forms: [],
        problem: '',
        downloading: false,
      });
      if (!pending) return;
      try {
        const result = await api.flowRequest(warehouseAction.workflowCurrentNode, {
          sampleId: overview.id,
          overview: true,
          stageKey: key,
          historyPage,
        });
        if (!this.current(request)) return;
        const category = this.data.categoryKey;
        const forms = expandedForms(overview, key, result?.overview, historyPage)
          .filter(form=>!category || !form.status || category===primaryInformationTab(key,overview)).map(
          (form, index) => ({
            ...form,
            fields: category && !form.status ? form.fields.filter(f=>informationField(category,key,f.id)) : form.fields,
            index,
            expanded: !form.fields.length || historyPage > 1,
            history: form.history.map((row) => ({
              ...row,
              at: displayTime(row.at),
              targets: row.targets?.join('、'),
            })),
          }),
        );
        const presentation = category ? recordStatus(stage,this.workflowView,forms) : null;
        this.setData({ forms, pending: false, hasMoreHistory: !!result?.overview?.hasMoreHistory,
          ...(presentation ? {
            'sections[0].rows[0].statusLabel':presentation.statusLabel,
            'sections[0].rows[0].theme':presentation.theme,
            'sections[0].rows[0].actionLabel':presentation.actionLabel,
          } : {}) });
      } catch (error) {
        if (!this.current(request)) return;
        if (accessLost(error)) return this.load(true);
        this.setData({ problem: error.message || '资料加载失败', pending: false });
      }
    },
    history(event) {
      if (!this.current(this.request)) return;
      const index = event.currentTarget.dataset.index;
      const form = this.data.forms[index];
      if (form) this.setData({ ['forms[' + index + '].expanded']: !form.expanded });
    },
    handle(event) {
      const { node, binding } = event.currentTarget.dataset;
      const f = binding && this.data.bindings.find((b) => b.id === binding);
      if (!this.current(this.request)) return;
      if (binding ? !f : !this.overview?.infos.some((n) => n.id === node && n.actionable)) return;
      const extra = f
        ? '&formVersionId=' +
          encodeURIComponent(f.formVersionId) +
          '&taskId=' +
          encodeURIComponent(f.taskId)
        : '';
      wx.navigateTo({
        url:
          '/pages/sample-form/index?id=' +
          encodeURIComponent(this.data.sampleId) +
          '&nodeKey=' +
          encodeURIComponent(f ? f.nodeKey : node) +
          extra,
      });
    },
    async openFile(event) {
      const key = event.currentTarget.dataset.file;
      const request = this.request;
      const stageKey = this.data.opened;
      if (!key || !stageKey || this.data.downloading || !this.current(request)) return;
      this.setData({ downloading: true });
      try {
        const file = await api.flowRequest(warehouseAction.workflowCurrentNode, {
          sampleId: this.data.sampleId,
          overview: true,
          stageKey,
          historyPage: this.data.historyPage,
          attachmentKey: key,
        });
        if (!this.current(request)) return;
        if (!file?.url || file.object_key !== key) throw new Error('附件不可用');
        await openSheetDocument({ ...evidenceFile(key, file.mime, 0), url: file.url }, () =>
          this.current(request),
        );
      } catch (error) {
        if (!this.current(request)) return;
        if (accessLost(error)) return this.load(true);
        wx.showToast({ title: error.message || '附件打开失败', icon: 'none' });
      } finally {
        if (this.current(request)) this.setData({ downloading: false });
      }
    },
  },
});
