const { warehouseAction } = require('../../miniprogram_npm/@senche/constants/actions');
const {
  stageSections,
  expandedForms,
} = require('../../miniprogram_npm/@senche/utils/workflow-stage.js');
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
Component({
  properties: { sampleId: String },
  observers: {
    sampleId(id) {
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
    },
  },
  methods: {
    clearOverview(error) {
      this.request = null;
      this.overview = null;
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
    async load() {
      this.clearOverview('');
      this.owner = api.draftOwner();
      const request = (this.request = {});
      try {
        const result = await api.flowRequest(warehouseAction.workflowCurrentNode, {
          sampleId: this.data.sampleId,
          overview: true,
        });
        if (!this.current(request)) return;
        const overview = result?.overview;
        if (!overview || overview.id !== this.data.sampleId) {
          this.setData({
            loading: false,
            error: result ? '全流程暂不可查看，请刷新样品' : '样品尚未启动流程',
          });
          return;
        }
        this.overview = overview;
        const sections = stageSections(overview).map((section) => ({
          title: section.title,
          rows: section.rows.map((n) => ({
            ...n,
            theme: theme[n.status] || 'default',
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
          bindings,
          loading: false,
          summary: overview.summary,
          nextStep: overview.nextStep || '',
          definitionNumber: overview.definitionNumber || 0,
          blind: overview.blind,
        });
      } catch (error) {
        if (this.current(request))
          this.setData({ loading: false, error: error.message || '全流程加载失败' });
      }
    },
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
        const forms = expandedForms(overview, key, result?.overview, historyPage).map(
          (form, index) => ({
            ...form,
            index,
            expanded: !form.fields.length || historyPage > 1,
            history: form.history.map((row) => ({
              ...row,
              at: displayTime(row.at),
              targets: row.targets?.join('、'),
            })),
          }),
        );
        this.setData({ forms, pending: false, hasMoreHistory: !!result?.overview?.hasMoreHistory });
      } catch (error) {
        if (!this.current(request)) return;
        if (accessLost(error)) return this.load();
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
        if (accessLost(error)) return this.load();
        wx.showToast({ title: error.message || '附件打开失败', icon: 'none' });
      } finally {
        if (this.current(request)) this.setData({ downloading: false });
      }
    },
  },
});
