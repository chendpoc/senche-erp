const { decisions, verdicts } = require('../../miniprogram_npm/@senche/constants/dossier');
const { reviewSummary, dossierChanges, showRejoin } = require('../../miniprogram_npm/@senche/utils/dossier');
const api = require('../../services/warehouse-api');
const { names, labels, fields, read, write } = require('../../services/dossier');
Component({
  properties: { record: Object, section: String },
  data: {
    active: '',
    draft: {},
    editing: false,
    busy: false,
    choices: decisions,
    verdict: verdicts,
  },
  observers: {
    'record, section'(r, section) {
      if (!r?.enabled) return;
      this.categoryRequest = (this.categoryRequest || 0) + 1;
      const values = r.values;
      const reviews = ['qa', 'bid'].map((key) => ({
        key,
        title: labels[key],
        summary: reviewSummary(key, values),
        status: r.decisions[key] || '待审核',
        canWrite: r.rights[key === 'qa' ? 'qualification' : 'pricing'] === 2,
      }));
      const active = r.rights[section] ? section : '';
      const reviewKey = active === 'qualification' ? 'qa' : active === 'pricing' ? 'bid' : '';
      const note =
        r.admin && r.id === this.lastId && this.data.note !== this.savedNote
          ? this.data.note
          : r.decisions.note || '';
      this.lastId = r.id;
      this.savedNote = r.decisions.note || '';
      this.setData({
        group: { title: names[active] || '' },
        reviews,
        rejoin: showRejoin(r),
        busy: false,
        active,
        reviewKey,
        canReview: Boolean(reviewKey && r.admin && r.rights[active] === 2 && !r.archived),
        reviewStatus: reviewKey ? r.decisions[reviewKey] || '待审核' : '',
        note,
        editing: false,
        draft: {},
        fields: fields(r, active, r.values),
        error: '',
        categories: null,
        category: null,
      });
    },
  },
  methods: {
    showGroup(e) {
      this.triggerEvent('section', { value: e.currentTarget.dataset.key });
    },
    edit() {
      if (this.data.record?.rights?.[this.data.active] !== 2 || this.data.record?.archived || this.data.busy) return;
      this.setData({
        editing: true,
        fileNames: {},
        draft: { ...this.data.record.values },
      });
    },
    cancel() {
      this.setData({
        editing: false,
        fields: fields(this.data.record, this.data.active, this.data.record.values),
        error: '',
      });
    },
    input(e) {
      if (this.data.busy) return;
      const { key, value } = e.currentTarget.dataset;
      const draft = { ...this.data.draft, [key]: value ?? e.detail.value };
      this.setData({
        draft,
        fields: fields(this.data.record, this.data.active, draft),
      });
    },
    noteInput(e) {
      this.setData({ note: e.detail.value });
    },
    async run(e) {
      const { op, value, policy } = e.currentTarget.dataset;
      const { record: r, busy, active, fields: list, draft, note } = this.data;
      if (busy || !r?.enabled) return;
      if (op === 'save' && (r.rights[active] !== 2 || r.archived)) return;
      if (['qa', 'bid'].includes(op)) {
        const group = op === 'qa' ? 'qualification' : 'pricing';
        if (!r.admin || r.rights[group] !== 2 || (active && (!this.data.canReview || this.data.reviewKey !== op))) return;
      }
      if (value === '不通过' || value === '淘汰' || policy === 'clear') {
        const action = policy === 'clear' ? '清空不适用的资料并切换品类' : value;
        const response = await wx.showModal({
          title: '确认' + action + '？',
          content:
            r.name + ' · ' + labels[op] + (policy === 'clear' ? '（保留历史记录和附件）' : ''),
          confirmText: '确认',
          confirmColor: '#d54941',
        });
        if (
          !response.confirm ||
          this.data.busy ||
          r.id !== this.data.record.id ||
          r.revision !== this.data.record.revision
        )
          return;
      }
      const data = {};
      if (value !== undefined) data.value = value;
      if (op === 'note') data.value = note;
      if (op === 'decision') data.note = note;
      if (op === 'category') Object.assign(data, { value: this.data.category.id, policy });
      if (op === 'save') {
        data.group = active;
        data.changes = dossierChanges(list, draft, r.values);
      }
      const fingerprint = JSON.stringify([r.id, r.revision, op, data]);
      if (this.intent?.fingerprint !== fingerprint)
        this.intent = {
          fingerprint,
          key: 'record-' + Date.now() + '-' + Math.random().toString(36).slice(2),
        };
      this.setData({ busy: true, busyOp: op, busyValue: value ?? '', error: '' });
      try {
        const result = await write(r, op, data, this.intent.key);
        this.intent = null;
        this.triggerEvent('reload', { record: result?.record, previous: r.revision });
      } catch (error) {
        this.setData({
          busy: false,
          error:
            error.code === 'VERSION_CONFLICT'
              ? '资料已更新，本次修改未保存。'
              : error.message || '保存失败，请重试',
        });
      }
    },
    async chooseCategory() {
      try {
        const { rows } = await api.call('master/categories/lookup');
        this.setData({
          categories: rows.filter((c) => c.id !== this.data.record.category),
        });
      } catch (e) {
        this.setData({ error: e.message });
      }
    },
    async previewCategory(e) {
      const category = this.data.categories[Number(e.detail.value)];
      const seq = ++this.categoryRequest;
      this.setData({ category: null, error: '' });
      try {
        const { affected } = await read(this.data.record.id, 'preview', {
          value: category.id,
        });
        if (seq !== this.categoryRequest) return;
        this.setData({
          category,
          affected: affected.map((f) => f.label).join('、'),
        });
      } catch (err) {
        if (seq === this.categoryRequest) this.setData({ error: err.message });
      }
    },
    cancelCategory() {
      this.categoryRequest++;
      this.setData({ categories: null, category: null });
    },
    upload(e) {
      if (this.data.busy) return;
      const { key, type } = e.currentTarget.dataset;
      this.triggerEvent('pickfile', {
        key,
        type,
        draft: this.data.draft,
        names: this.data.fileNames || {},
      });
    },
    resumeFile({ draft, names, error = '', busy = false }) {
      const { record, active } = this.data;
      this.setData({
        editing: true,
        busy,
        error,
        draft,
        fileNames: names,
        fields: fields(record, active, draft),
      });
    },
    async openFile(e) {
      const r = this.data.record,
        key = e.currentTarget.dataset.key;
      try {
        await require('../../services/dossier').openAttachment(r, key, (error) =>
          this.setData({ error }),
        );
      } catch (err) {
        this.setData({ error: err.message });
      }
    },
    qrRefresh() {
      this.triggerEvent('reload');
    },
  },
});
