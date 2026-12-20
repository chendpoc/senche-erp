const { beginPageRead, cancelPageRead } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { warehouseAction } = require('../../miniprogram_npm/@senche/constants/actions');
const api = require("../../services/warehouse-api");
const { accessLost, listReadError } = require("../../services/page-utils");
const buckets = [
  { id: "", label: "全部" },
  { id: "supplement", label: "待补录" },
  { id: "submit", label: "待提交" },
  { id: "approve", label: "待审批" },
  { id: "rework", label: "被退回" },
];
const bucketLabels: Record<string, string> = {
  supplement: "待补录",
  submit: "待提交",
  approve: "待审批",
  rework: "被退回",
};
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
    this.setData({ rows: [], page: 1, hasMore: false });
    return this.load(false);
  },
  onHide() {
    cancelPageRead(this);
    this.setData({ rows: [] });
  },
  onUnload() {
    cancelPageRead(this);
  },
  select(event) {
    this.setData({ index: Number(event.detail.value), page: 1, rows: [], hasMore: false });
    return this.load(false);
  },
  more() {
    if (this.data.hasMore && !this.data.loading) return this.load(true);
  },
  retry() {
    return this.load(this.data.rows.length > 0 && this.data.hasMore);
  },
  async load(append: boolean) {
    const currentRead = beginPageRead(this);
    const page = append ? this.data.page + 1 : 1;
    const bucket = buckets[this.data.index].id;
    this.setData({ loading: true, error: "" });
    try {
      const result = await api.flowRequest(warehouseAction.workflowListTasks, {
        page,
        pageSize: 25,
        ...(bucket ? { bucket } : {}),
      });
      if (!currentRead()) return;
      const rows = (result.rows || []).map((row: Record<string, string>) => ({
        ...row,
        bucketLabel: bucketLabels[row.bucket] || "待办理",
      }));
      this.setData({
        page,
        rows: append ? [...this.data.rows, ...rows] : rows,
        hasMore: result.hasMore,
      });
    } catch (e) {
      if (currentRead()) this.setData({
        error: listReadError(e, '待办'),
        ...(accessLost(e) ? { rows: [], hasMore: false, page: 1 } : {}),
      });
    } finally {
      if (currentRead()) this.setData({ loading: false });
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
