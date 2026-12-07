const api = require("../../services/warehouse-api");
const buckets = [
  { id: "", label: "全部" },
  { id: "supplement", label: "待补录" },
  { id: "submit", label: "待提交" },
  { id: "approve", label: "待审批" },
  { id: "rework", label: "被退回" },
];
Page({
  data: {
    buckets,
    index: 0,
    page: 1,
    rows: [],
    hasMore: false,
    loading: true,
    error: "",
  },
  onShow() {
    this.setData({ rows: [], page: 1 });
    return this.load(false);
  },
  onHide() {
    this.request = null;
    this.setData({ rows: [] });
  },
  onUnload() {
    this.request = null;
  },
  select(event) {
    this.setData({ index: Number(event.detail.value), page: 1, rows: [] });
    return this.load(false);
  },
  more() {
    if (this.data.hasMore && !this.data.loading) return this.load(true);
  },
  retry() {
    return this.load(false);
  },
  async load(append: boolean) {
    const request = (this.request = {});
    const page = append ? this.data.page + 1 : 1;
    const bucket = buckets[this.data.index].id;
    this.setData({ loading: true, error: "" });
    try {
      const result = await api.flowRequest("workflow.listTasks", {
        page,
        pageSize: 25,
        ...(bucket ? { bucket } : {}),
      });
      if (request !== this.request) return;
      this.setData({
        page,
        rows: append ? [...this.data.rows, ...result.rows] : result.rows,
        hasMore: result.hasMore,
      });
    } catch (e) {
      if (request === this.request) this.setData({ error: e.message });
    } finally {
      if (request === this.request) this.setData({ loading: false });
    }
  },
  open(event) {
    const row = this.data.rows[Number(event.currentTarget.dataset.index)];
    if (row)
      wx.navigateTo({
        url:
          "/pages/sample-form/index?id=" +
          encodeURIComponent(row.sampleId) +
          "&nodeKey=" +
          encodeURIComponent(row.nodeKey),
      });
  },
});
