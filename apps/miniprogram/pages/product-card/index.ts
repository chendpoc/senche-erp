const { beginPageRead, cancelPageRead } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { webAction } = require('../../miniprogram_npm/@senche/constants/actions');
const warehouse = require("../../services/warehouse-api");
Page({
  data: {
    sample: null,
    parameters: [],
    progress: "",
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
      this.setData({
        sample: s,
        progress: (s.progress?.activeNodes || []).join("、"),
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
    this.setData({ sample: null, parameters: [], progress: "" });
  },
  onUnload() {
    cancelPageRead(this);
  },
});
