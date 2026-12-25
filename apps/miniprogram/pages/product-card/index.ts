const { beginPageRead, cancelPageRead } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { webAction } = require('../../miniprogram_npm/@senche/constants/actions');
const warehouse = require('../../services/warehouse-api');

const stageLabels: Record<string, string> = {
  N2_WAREHOUSE_IN: '收样入库',
  N3_SAMPLE_AUDIT: '样品初审',
  N4_PRE_PRICING: '核价初筛',
  N4_CONFIRM_MEETING: '确认上会',
  N5_PRODUCT_MEETING: '产品会评审',
  N6A_BUYER_DETAIL: '买手补充资料',
  N6B_PRICING_BOM: '正式核价',
  N6C_QC_AUDIT: '品控质检',
  N6D_DESIGN: '设计出图',
  N6E_LOGISTICS: '仓配确认',
  N7_EXEC_OFFICE: '总办排期',
  N8_CEO_APPROVE: '下单审批',
};
const parameterLabels: Record<string, string> = {
  product_parameters: '产品参数',
  length_mm: '长度（mm）',
  width_mm: '宽度（mm）',
  height_mm: '高度（mm）',
  product_volume_m3: '体积（m³）',
  gross_weight_kg: '毛重（kg）',
};
const priceFields = [
  { key: 'pricing_complete', label: '核价状态' },
  { key: 'buyer_quoted_price', label: '买手报价' },
  { key: 'pricing_guidance_price', label: '核价指导价' },
  { key: 'final_price', label: '最终价格' },
  { key: 'cost', label: '参考价' },
];

function priceRows(sample) {
  return priceFields.filter(({ key }) => Object.prototype.hasOwnProperty.call(sample, key)).map(({ key, label }) => ({
    key,
    label,
    value: key === 'pricing_complete'
      ? (sample[key] === true ? '已核价' : sample[key] === false ? '未核价' : '—')
      : sample[key] == null || sample[key] === '' ? '—' : String(sample[key]),
  }));
}

function parameterRows(sample) {
  if (sample.parameters && typeof sample.parameters === 'object' && !Array.isArray(sample.parameters)) {
    return Object.entries(sample.parameters).map(([key, value]) => ({
      key,
      label: parameterLabels[key] || key,
      value: value == null || value === '' ? '—' : String(value),
    }));
  }
  return sample.spec ? [{ key: 'spec', label: '规格参数', value: String(sample.spec) }] : [];
}

Page({
  data: {
    sample: null,
    parameters: [],
    priceRows: [],
    progress: '',
    progressLabel: '',
    priceRestricted: false,
    priceHint: '',
    error: '',
    loading: true,
  },
  onLoad(options: { code?: string; id?: string }) {
    this.code = String(options?.code || '').trim();
    this.sampleId = String(options?.id || '').trim();
  },
  async onShow() {
    const currentRead = beginPageRead(this);
    this.setData({
      sample: null,
      parameters: [],
      priceRows: [],
      progress: '',
      progressLabel: '',
      priceRestricted: false,
      priceHint: '',
      loading: true,
      error: '',
    });
    if (!this.code && !this.sampleId) {
      this.setData({ loading: false, error: '缺少样品编码或档案标识，请从样品档案重新打开' });
      return;
    }
    try {
      const result = this.sampleId
        ? await warehouse.getSample(this.sampleId)
        : await warehouse.flowRequest(webAction.flow.qrcodeResolve, {
          code: this.code,
          mode: 'presentation',
        });
      if (!currentRead()) return;
      if (!this.sampleId && !result?.available) throw new Error(result?.message || '产品卡暂不可查看');
      const source = result?.sample;
      if (!source) throw new Error('未找到可查看的样品');
      const activeNodes = Array.isArray(source.progress?.activeNodes) ? source.progress.activeNodes : [];
      const prices = priceRows(source);
      const priceRestricted = warehouse.currentUser()?.role === 'buyer';
      this.setData({
        sample: {
          id: source.id || this.sampleId || '',
          name: source.name || '—',
          code: source.code || '—',
          statusLabel: source.statusLabel || source.inventoryLabel || source.status || '—',
        },
        progress: activeNodes.join('、'),
        progressLabel: activeNodes.map((key: string) => stageLabels[key] || '').filter(Boolean).join('、') ||
          (this.sampleId ? source.stageLabel || source.selectionLabel || '' : ''),
        parameters: parameterRows(source),
        priceRows: prices,
        priceRestricted,
        priceHint: priceRestricted ? '当前角色不展示部分价格字段' : prices.length ? '' : '暂无价格信息',
      });
    } catch (error) {
      if (currentRead()) this.setData({ error: error?.message || '产品卡读取失败，请重试' });
    } finally {
      if (currentRead()) this.setData({ loading: false });
    }
  },
  retry() {
    return this.onShow();
  },
  goBack() {
    const pages = getCurrentPages();
    if (pages.length > 1) {
      wx.navigateBack();
      return;
    }
    wx.reLaunch({
      url: this.sampleId
        ? '/pages/sample-detail/index?id=' + encodeURIComponent(this.sampleId)
        : '/pages/samples/index?tab=library',
    });
  },
  onHide() {
    cancelPageRead(this);
    this.setData({
      sample: null,
      parameters: [],
      priceRows: [],
      progress: '',
      progressLabel: '',
      priceRestricted: false,
      priceHint: '',
    });
  },
  onUnload() {
    cancelPageRead(this);
  },
});
