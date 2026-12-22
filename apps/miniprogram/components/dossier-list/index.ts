const { read, write } = require('../../services/dossier');
Component({
  properties: { initial: Object, meeting: Boolean },
  data: {
    result: { rows: [] },
    selected: [],
    filters: { page: 1, decisions: {} },
    busy: false,
    conditions: [
      ['资质审核', '待审核', '通过', '不通过'],
      ['报价审核', '待审核', '通过', '不通过'],
      ['品审', '未评审', '定品', '留样', '淘汰'],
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
      this.setData({ result: value });
    },
  },
  lifetimes: {
    attached() {
      if (this.data.meeting) this.setData({ 'filters.roster': 'all' });
    },
  },
  methods: {
    async reload() {
      const seq = (this.seq = (this.seq || 0) + 1);
      this.setData({ busy: true, error: '' });
      try {
        const result = await read('_', 'list', this.data.filters);
        if (this.seq === seq) this.setData({ result, selected: [], marks: {} });
      } catch (e) {
        if (this.seq === seq) this.setData({ error: e.message });
      } finally {
        if (this.seq === seq) this.setData({ busy: false });
      }
    },
    search(e) {
      this.setData({ 'filters.q': e.detail.value });
    },
    find() {
      this.setData({ 'filters.page': 1 });
      return this.reload();
    },
    condition(e) {
      const n = Number(e.currentTarget.dataset.index),
        i = Number(e.detail.value),
        k = ['decisions.qa', 'decisions.bid', 'decisions.decision', 'missing', 'received', 'stock', 'expiry'][
          n
        ];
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
      this.setData({ 'filters.roster': e.detail.value === 'library' ? '' : e.detail.value });
      this.find();
    },
    page(e) {
      this.setData({ 'filters.page': this.data.filters.page + Number(e.currentTarget.dataset.delta) });
      this.reload();
    },
    open(e) {
      wx.navigateTo({
        url: '/pages/sample-detail/index?id=' + encodeURIComponent(e.currentTarget.dataset.id),
      });
    },
    mark(e) {
      const i = e.currentTarget.dataset.index,
        marks = { ...this.data.marks };
      marks[i] = !marks[i];
      this.setData({ marks, selected: this.data.result.rows.filter((r, n) => marks[n]) });
    },
    async batch(e) {
      if (this.data.busy) return;
      const revision = this.data.result.revision;
      const op = e.currentTarget.dataset.op,
        rows = this.data.selected;
      if (
        op === 'clear' &&
        !(await wx.showModal({ title: '清空上会名单？', content: '保留样品和历史结论' })).confirm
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
        this.setData({ error: err.message });
      } finally {
        this.setData({ busy: false });
      }
    },
    slide(e) {
      this.setData({
        presenting: this.data.result.rows[Number(e.currentTarget.dataset.index)] || null,
        slideIndex: Number(e.currentTarget.dataset.index),
      });
    },
  },
});
