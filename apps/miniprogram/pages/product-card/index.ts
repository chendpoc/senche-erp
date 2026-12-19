const { beginPageRead, cancelPageRead } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { webAction } = require('../../miniprogram_npm/@senche/constants/actions');
const warehouse = require("../../services/warehouse-api");
const stageLabels: Record<string, string> = {
  N2_WAREHOUSE_IN: "收样入库",
  N3_SAMPLE_AUDIT: "样品初审",
  N4_PRE_PRICING: "核价初筛",
  N4_CONFIRM_MEETING: "确认上会",
  N5_PRODUCT_MEETING: "产品会评审",
  N6A_BUYER_DETAIL: "买手补充资料",
  N6B_PRICING_BOM: "正式核价",
  N6C_QC_AUDIT: "品控质检",
  N6D_DESIGN: "设计出图",
  N6E_LOGISTICS: "仓配确认",
  N7_EXEC_OFFICE: "总办排期",
  N8_CEO_APPROVE: "下单审批",
};
Page({
  data: {
    sample: null,
    parameters: [],
    progress: "",
    progressLabel: "",
    error: "",
    loading: true,
  },
  onLoad(options) {
    this.code = options.code;
  },
  async onShow() {
    const currentRead = beginPageRead(this);
    this.setData({ sample: null, parameters: [], loading: true, error: "" });
    try {
      const result = await warehouse.flowRequest(webAction.flow.qrcodeResolve, {
        code: this.code,
        mode: "presentation",
      });
      if (!currentRead()) return;
      if (!result.available) throw new Error(result.message);
      const s = result.sample;
      const activeNodes = s.progress?.activeNodes || [];
      this.setData({
        sample: s,
        progress: activeNodes.join("、"),
        progressLabel: activeNodes.map((key: string) => stageLabels[key] || "").filter(Boolean).join("、"),
        parameters: Object.entries(s.parameters || {}).map(([key, value]) => ({
          key,
          value: String(value ?? "—"),
        })),
      });
    } catch (e) {
      if (currentRead()) this.setData({ error: e.message });
    } finally {
      if (currentRead()) this.setData({ loading: false });
    }
  },
  onHide() {
    cancelPageRead(this);
    this.setData({ sample: null, parameters: [], progress: "", progressLabel: "" });
  },
  onUnload() {
    cancelPageRead(this);
  },
});
