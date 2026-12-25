const { labels, decisions, verdicts } = require('../../miniprogram_npm/@senche/constants/dossier');
const { read, write, fields } = require('../../services/dossier');
Component({
  properties: { initial: Object, meeting: Boolean },
  data: {
    result: { rows: [] },
    displayRows: [],
    activeDecision: '',
    selected: [],
    keyword: '',
    filters: { page: 1, decisions: {} },
    busy: false,
    conditions: [
      [labels.qa, '待审核', ...verdicts],
      [labels.bid, '待审核', ...verdicts],
      ['品审', '从未评审', ...decisions],
      ['资料', '待补充', '已完善'],
      ['实收', '已实收', '未实收'],
      ['库存', '有库存', '无库存'],
      ['保质期', '临期', '已过期', '正常'],
    ],
    indices: [0, 0, 0, 0, 0, 0, 0],
  },
  observers: {
    initial(value) {
      if (!value?.enabled) return;
      if (this.data.result.enabled) return this.reload();
      this.present(value);
    },
  },
  lifetimes: {
    attached() {
      if (this.data.meeting) this.setData({ 'filters.roster': 'all' });
    },
  },
  methods: {
    present(result) {
      const displayRows = (result.rows || []).map(row => {
        const decision = row.decisions?.decision || '';
        return {
          ...row,
          cover: row.cover || '',
          categoryLabel: row.categoryName || row.category || '',
          decisionLabel: decision || '待定',
          decisionClass: decision === '留样' ? 'erp-tag--warning' : decision === '定品' ? 'erp-tag--success' : decision === '淘汰' ? 'erp-tag--error' : '',
        };
      });
      this.setData({ result, displayRows });
    },
    async reload() {
      const seq = (this.seq = (this.seq || 0) + 1);
      this.setData({ busy: true, error: '' });
      try {
        const result = await read('_', 'list', this.data.filters);
        if (this.seq === seq) {
          this.present(result);
          this.setData({ selected: [], marks: {} });
        }
      } catch (e) {
        if (this.seq === seq) this.setData({ error: e.message });
      } finally {
        if (this.seq === seq) this.setData({ busy: false });
      }
    },
    search(e) {
      this.setData({ keyword: e.detail.value });
      if (!e.detail.value && this.data.filters.q) return this.find();
    },
    find() {
      this.setData({ 'filters.page': 1, 'filters.q': this.data.keyword });
      return this.reload();
    },
    filterDecision(e) {
      const value = e.currentTarget.dataset.value;
      this.setData({
        activeDecision: value,
        'filters.page': 1,
        'filters.roster': value === 'pending' ? 'false' : 'all',
        'filters.decisions.decision': value === 'pending' || value === 'all' ? '' : value,
      });
      return this.reload();
    },
    goLibrary() {
      wx.reLaunch({ url: '/pages/samples/index?tab=library' });
    },
    condition(e) {
      const n = Number(e.currentTarget.dataset.index),
        i = Number(e.detail.value),
        k = [
          'decisions.qa',
          'decisions.bid',
          'decisions.decision',
          'missing',
          'received',
          'stock',
          'expiry',
        ][n];
      const value = !i
        ? ''
        : n === 6
          ? ['', 'soon', 'expired', 'ok'][i]
          : n >= 3
            ? String(i === 1)
            : i === 1
              ? 'pending'
              : this.data.conditions[n][i];
      this.setData({ ['filters.' + k]: value, ['indices[' + n + ']']: i });
      this.find();
    },
    progress(e) {
      this.setData({
        'filters.roster': e.detail.value === 'library' ? '' : e.detail.value,
      });
      this.find();
    },
    page(e) {
      this.setData({
        'filters.page': this.data.filters.page + Number(e.currentTarget.dataset.delta),
      });
      this.reload();
    },
    open(e) {
      const id = encodeURIComponent(e.currentTarget.dataset.id);
      wx.navigateTo({
        url: this.data.meeting ? '/pages/meeting/index?id=' + id : '/pages/sample-detail/index?id=' + id,
      });
    },
    mark(e) {
      const i = e.currentTarget.dataset.index,
        marks = { ...this.data.marks };
      marks[i] = !marks[i];
      this.setData({
        marks,
        selected: this.data.result.rows.filter((r, n) => marks[n]),
      });
    },
    async batch(e) {
      if (this.data.busy) return;
      const revision = this.data.result.revision;
      const op = e.currentTarget.dataset.op,
        rows = this.data.selected;
      if (
        op === 'clear' &&
        !(
          await wx.showModal({
            title: '清空全部上会名单？',
            content:
              '共 ' + this.data.result.rosterTotal + ' 件，包含筛选外的样品。保留样品和历史结论。',
          })
        ).confirm
      )
        return;
      if (this.data.busy || this.data.result.revision !== revision) {
        this.setData({ error: '名单已更新，请重新核对' });
        return;
      }
      this.setData({ busy: true });
      const failed = [];
      try {
        if (op === 'clear') await write({ id: '_', revision }, op);
        else
          for (const row of rows)
            try {
              await write(row, op);
            } catch {
              failed.push(row.name);
            }
        await this.find();
        if (failed.length) this.setData({ error: '未更新 · ' + failed.join('、') });
      } catch (err) {
        if (op === 'clear') await this.find();
        if (!this.data.error) this.setData({ error: err.message });
      } finally {
        this.setData({ busy: false });
      }
    },
    async slide(e) {
      if (!e.currentTarget.dataset.end && (this.data.busy || this.data.turning)) return;
      const token = (this.slideToken = (this.slideToken || 0) + 1);
      if (e.currentTarget.dataset.end) {
        this.setData({ presenting: null, slideError: '', turning: false });
        return;
      }
      let index = Number(e.currentTarget.dataset.index);
      let { page } = this.data.filters;
      let { result } = this.data;
      this.setData({ slideError: '' });
      try {
        if (index < 0 || index >= result.rows.length) {
          this.setData({ turning: true });
          page += index < 0 ? -1 : 1;
          result = await read('_', 'list', { ...this.data.filters, page });
          if (this.slideToken !== token) return;
          index = index < 0 ? result.rows.length - 1 : 0;
        }
        const row = result.rows[index];
        if (!row) throw Error('名单已更新，请重新查询');
        this.setData({
          result,
          'filters.page': page,
          selected: [],
          marks: {},
          presenting: row,
          slideIndex: index,
          position: (page - 1) * 30 + index + 1,
          picture: '',
          basics: [],
          turning: false,
        });
        const detail = await read(row.id);
        if (this.slideToken !== token) return;
        const basics = fields(detail, 'basic', detail.values)
          .filter((f) => f.key !== 'picture' && f.key !== 'name')
          .map((f) => ({ label: f.label, value: f.labelValue }));
        if (detail.categoryName) basics.unshift({ label: '品类', value: detail.categoryName });
        this.setData({ basics });
        const key = detail.values.picture;
        if (key && detail.files[key]?.mime.startsWith('image/')) {
          const file = await read(row.id, 'detail', {}, key);
          if (this.slideToken === token) this.setData({ picture: file.url });
        }
      } catch (err) {
        if (this.slideToken === token) this.setData({ slideError: err.message, turning: false });
      }
    },
  },
});
