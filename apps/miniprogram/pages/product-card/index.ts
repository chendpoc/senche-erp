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
    const request = (this.request = {});
    this.setData({ sample: null, parameters: [], loading: true, error: "" });
    try {
      const result = await warehouse.flowRequest("qrcode.resolve", {
        code: this.code,
        mode: "presentation",
      });
      if (request !== this.request) return;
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
      if (request === this.request) this.setData({ error: e.message });
    } finally {
      if (request === this.request) this.setData({ loading: false });
    }
  },
  onHide() {
    this.request = null;
    this.setData({ sample: null, parameters: [], progress: "" });
  },
  onUnload() {
    this.request = null;
  },
});
