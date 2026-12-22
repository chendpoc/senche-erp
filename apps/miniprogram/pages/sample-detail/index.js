const { warehouseAction } = require('../../miniprogram_npm/@senche/constants/actions');
const { informationTabs, primaryInformationTab, informationRecordTitle } = require('../../miniprogram_npm/@senche/utils/sample-information.js');
const { workflowHistoryAction } = require('../../miniprogram_npm/@senche/utils/workflow-stage.js');
const { receiptQr, intakeRows } = require('../../miniprogram_npm/@senche/constants/sample-status');
const { shelfStock } = require('../../services/shelf-stock');
const { withSubmitLock } = require('../../miniprogram_npm/@senche/behaviors/page.js');
const { errorCode } = require('../../miniprogram_npm/@senche/constants/error-codes');
const { formatDatasetEntries } = require('../../miniprogram_npm/@senche/utils/sample-view.js');
const api = require('../../services/warehouse-api');
const { toast, backToList, isAdmissionDenied, sampleProgress } = require('../../services/page-utils');
const detailSlotKey = (scope, sampleId) => 'senche.detail.v1:' + scope + ':' + sampleId;
const onsiteSlotKey = (scope, sampleId) => 'senche.onsite.v1:' + scope + ':' + sampleId;
const { prompt, guardPage, photoSections, openSheetDocument, evidenceFile } = require('../../services/page-utils');
function batchHistory(row, intake) {
  const render = (entry, template, title) => ({
    title, at: entry.recordedAt || '', note: entry.reason || entry.note || '',
    fields: (template?.fields || []).filter(field => Object.hasOwn(entry.formValues || {}, field.field_key)).map(field => {
      const value = entry.formValues[field.field_key];
      const label = v => field.validation?.options?.find(option => option.value === v)?.label || v;
      return { label: field.label, value: Array.isArray(value) ? value.map(label).join('、') : label(value) };
    }),
    files: (entry.evidenceFiles || []).map((fileId, index) => evidenceFile(fileId, entry.evidenceMime?.[fileId], index)),
  });
  const outcomes = { passed: '合格', failed: '不合格', closed: '关单' };
  return [render(row, intake?.receiptForm, '收样登记'), ...(row.inspections || []).map((inspection, index) =>
    render(inspection, intake?.inspectionForm, '第 ' + (index + 1) + ' 次质检 · ' + outcomes[inspection.outcome]))];
}

const descriptions = {
  basic:'产品信息 · 存储与生产', receipt:'收样 · 批次 · 货位',
  qualification:'工厂资料 · 供应商风险与资质', pricing:'食品或非食品 Excel 报价表',
  quality:'合格结论 · 品控报告',factory:'合格结论 · 验厂报告',
  product:'设计图 · 补充说明', logistics:'仓配附件 · 补充说明',order:'是否下单 · 补充说明',
};
const detailPages = [...Object.keys(descriptions), 'more', 'history', 'shipping', 'published'];
function businessInfo(view, sample, checklist) {
  const groups = informationTabs(view);
  const pending = [];
  const intake = (checklist || []).map((row, index) => ({...row, index}))
    .filter(row => row.action && (!row.done || row.action === 'confirm'));
  const stages = view?.overview?.infos || [];
  const current = stages.find(n => n.id === view.nodeKey);
  for (const row of intake) {
    pending.push({ kind:'intake', index:row.index, title:row.title, label:row.button, detail:row.status, group:'receipt' });
  }
  if (view?.allowedActions?.length && (!view.overview || current?.actionable)) {
    const group = primaryInformationTab(view.nodeKey,view?.overview);
    const approval = view.allowedActions.includes('approve');
    if (!intake.some(row => row.form?.nodeKey === view.nodeKey && !row.form.formVersionId)
      && !(group === 'receipt' && intake.length)) {
      pending.push({ kind:'form', nodeKey:view.nodeKey, title:informationRecordTitle(group,view.nodeKey,view.title), label:view.nodeKey==='END_KEEP'?'重新上会':view.nodeKey==='N5_PRODUCT_MEETING'?'产品会评审':approval ? '查看并审核' : '填写资料', group });
    }
  }
  for (const n of stages.filter(n => n.display && n.actionable && n.id !== view.nodeKey)) {
    const group = primaryInformationTab(n.id,view?.overview);
    pending.push({kind:'form', nodeKey:n.id, title:informationRecordTitle(group,n.id,n.title), label:'去办理', detail:n.missing.join('、'), group});
  }
  if (view && !view.overview) {
    for (const n of (view.activeNodes || []).filter(n=>n.nodeKey!==view.nodeKey && n.selectable!==false && n.status!=='ready'))
      pending.push({kind:'form',nodeKey:n.nodeKey,title:n.title,label:'去办理',group:primaryInformationTab(n.nodeKey,view?.overview)});
  }
  for (const b of view?.boundForms || []) {
    if (!b.allowedActions?.length || b.history?.length || pending.some(a => a.kind === 'intake' &&
      checklist[a.index]?.form?.taskId === b.taskId && checklist[a.index]?.form?.formVersionId === b.formVersionId)) continue;
    pending.push({kind:'form', nodeKey:b.nodeKey, taskId:b.taskId, formVersionId:b.formVersionId,
      title:b.title, label:'填写资料', group:primaryInformationTab(b.nodeKey,view?.overview)});
  }
  const infoGroups = groups.map(group => {
    const related = stages.filter(n => group.nodes.some(node => node.key === n.id));
    const actions = pending.filter(p => p.group === group.key);
    const recordKey='info_'+group.key;
    const record=(view?.records?.[recordKey]||[]).map(f=>({...f,display:
      f.type==='file'||f.type==='image' ? (f.value?'已上传':'未上传') :
      f.field_key==='supplier_risk_free' ? ({yes:'无风险',no:'有风险'}[f.value]||'—') :
      f.field_key==='credentials_complete' ? ({yes:'齐全',no:'不齐全'}[f.value]||'—') :
      ({yes:'合格',no:'不合格',order:'下单',decline:'不下单'}[f.value]??f.value??'—')}));
    let status = related.some(n => n.actionable || n.status === 'active' || n.status === 'needs_rework')
      ? related.some(n => n.missing?.length) ? '待填写' : '办理中'
      : related.some(n => ['completed','skipped','returned'].includes(n.status)) ? '已有记录' : '暂无资料';
    if (group.key === 'basic' && !related.length) status = sample.intake?.missing?.length ? '待完善' : '已建档';
    if (group.key === 'receipt') status = actions.length ? actions[0].detail || '待办理'
      : sample.inventoryStatus === 'stored' || sample.status === 'stored' ? '已入库' : sample.intake?.label || sample.statusLabel || '查看';
    if (actions.length) status = actions[0].label === '查看并审核' ? '待审核' : actions[0].label === '填写资料' ? '待填写' : '待办理';
    const boundForms = (view?.boundForms || []).filter(b => primaryInformationTab(b.nodeKey,view?.overview) === group.key)
      .map(b => ({...b, identity:b.taskId+'/'+b.formVersionId, status:b.history?.length ? '已提交' : b.formRevision ? '已暂存' : '待填写'}));
    return {...group, record,recordKey,nodes:group.nodes.map(n=>({...n,title:informationRecordTitle(group.key,n.key,n.title)})), description:descriptions[group.key], status, actions, boundForms,
      theme:actions.length ? 'warning' : status === '已有记录' || status === '已入库' || status === '已建档' ? 'success' : 'default'};
  });
  const workflowRecords = (view?.history || []).filter(row=>row.id && row.at && row.nodeKey &&
    (!view.overview || stages.some(stage=>stage.id===row.nodeKey && stage.display)))
    .map(row=>{
      const title = stages.find(stage=>stage.id===row.nodeKey)?.title || '样品资料';
      const name = informationRecordTitle(primaryInformationTab(row.nodeKey,view?.overview),row.nodeKey,title);
      const at = new Date(row.at);
      const time = Number.isNaN(at.getTime()) ? String(row.at) : at.toLocaleString('zh-CN',{hour12:false});
      return {
        id:row.id,
        title:name+' · '+workflowHistoryAction(row.nodeKey,row.actionType,row.field_diffs).label,
        at:row.at,
        description:[row.actorName,time].filter(Boolean).join(' · '),
      };
    }).sort((a,b)=>String(b.at).localeCompare(String(a.at)) || String(b.id).localeCompare(String(a.id)));
  return {infoGroups, workflowRecords, primaryAction: sample.deleted ? null : pending[0] || null};
}
Page(guardPage({
  data: { loading: true, sample: null, flowProgress: null, flowPending: false, flowRuntime: null, flowBusy: false, flowError: '', tab: 'home', infoGroups: [], infoView: null, informationLoading: false, informationError: '', primaryAction: null, activeGroup: null, user: {}, logs: [], busy: false, actionDialog: '', cardVisible: false, codeVisible: false, qrPayload: '', qrPending: false, qrError: '', sellingPoints: [], tracking: null, trackingPending: false, trackingError: '', trackingRetryAfter: 0, tabs: [],
    onsiteRuntime: null, onsiteActionId: '', onsiteViewGeneration: 0, onsiteShelfIndex: 0, onsiteLoading: false, onsiteLoadError: '', onsiteBusy: false, onsiteError: '', onsiteRetry: false },
  onUnload() { this.unloaded = true; this.fileDraft = null; },
  onLoad(options) {
    this.id = options.id;
    this.receiptId = options.receiptId;
    this.unitId = options.unitId || '';
    this.detailSubpage = options.sub === '1';
    this.section = options.section || '';
    const tab = detailPages.includes(options.group) ? options.group : this.unitId || this.receiptId ? 'receipt' : 'home';
    this.setData({ tab });
    if (tab !== 'home') this.setDetailTitle(tab);
    this.showCreatedQr = options.saved === 'created';
    if (options.saved) toast('样品资料已保存');
  },
  onHide() { this.detailHidden = true; this.clearDetail(); this.setData({ loading: true }); },
  async onShow() {
    this.detailHidden = false;
    await this.refresh();
    if (this.fileDraft && !this.detailHidden) wx.nextTick(() => this.resumeDossierFile());
  },
  // The native file picker hides this page and disposes the form. Keep the
  // unsaved draft only on this page until the refreshed access check succeeds.
  pickDossierFile({ detail }) {
    const { dossier, user } = this.data;
    if (!user.id || this.fileDraft || dossier?.rights[this.section] !== 2) return;
    const pending = this.fileDraft = {
      ...detail, user: user.id, sample: dossier.id, section: this.section,
      revision: dossier.revision, version: dossier.version, template: dossier.template,
    };
    const selected = (file, error = '') => {
      if (pending !== this.fileDraft) return;
      Object.assign(pending, { file, error, selected: true });
      this.resumeDossierFile();
    };
    wx.chooseMessageFile({
      count: 1,
      type: detail.type === 'image' ? 'image' : 'file',
      ...(detail.type === 'excel' ? { extension: ['xls', 'xlsx'] } : {}),
      success: ({ tempFiles }) => selected(tempFiles[0]),
      fail: (e) => selected(null, /cancel/.test(e.errMsg) ? '' : '文件选择失败，请重试'),
    });
  },
  async resumeDossierFile() {
    const p = this.fileDraft;
    if (!p?.selected || this.detailHidden || this.unloaded || this.data.loading) return;
    const { user, dossier: r } = this.data;
    if (!r || p.user !== user.id || p.sample !== r.id || p.section !== this.section ||
        r.archived || r.rights[p.section] !== 2 || p.template !== r.template ||
        p.revision !== r.revision || p.version !== r.version) {
      this.fileDraft = null;
      toast('资料已更新，请核对后重新编辑');
      return;
    }
    const form = this.selectComponent('#dossier-form');
    if (!form) return;
    if (p.file) {
      form.resumeFile({ ...p, busy: true });
      if (p.busy) return;
      p.busy = true;
      try {
        const value = await api.uploadFlowFile(p.file, p.sample);
        p.draft[p.key] = value;
        p.names[p.key] = p.file.name;
      } catch (err) {
        p.error = err.message || '上传失败，请重试';
      }
      p.file = null;
      p.busy = false;
      return this.resumeDossierFile();
    }
    this.fileDraft = null;
    form.resumeFile(p);
    if (p.names[p.key] && !p.error) toast('已上传，请保存修改');
  },
  async reloadDossier() {
    try {
      await this.refresh();
    } catch {
      if (this.unloaded || this.detailHidden) return;
      this.clearDetail();
      this.setData({ error: '资料刷新失败，请重新打开样品' });
    }
  },
  async refresh() {
    if (this.detailHidden) return;
    const revision = this.refreshRevision = (this.refreshRevision || 0) + 1;
    this.setData({ datasetRows: [], datasetRowsMessage: '', datasetRowsPending: false });
    let result;
    try { result = await api.getSample(this.id, { view: 'detailPage' }); }
    catch (error) {
      if (this.unloaded || revision !== this.refreshRevision) return;
      this.clearDetail();
      throw error;
    }
    if (this.unloaded || revision !== this.refreshRevision) return;
    if (!result) {
      this.clearDetail();
      return;
    }
    const { sample } = result;
    if (result.presentationMode === true) {
      this.showCreatedQr = false;
      this.clearDetail();
      const photos = (sample.imageUrls || sample.images || []).filter((url, index) =>
        url && sample.imageKinds?.[index] === '样品实拍');
      this.setData({
        presentationMode: true,
        sample: { name: sample.name, code: sample.code, brand: sample.brand, spec: sample.spec },
        categoryLabel: (sample.category || []).join(' / '),
        coverUrl: photos[0] || '',
        sellingPoints: String(sample.sellingPoints || '').split(/[；;\n]+/).map(value => value.trim()).filter(Boolean),
      });
      return;
    }
    if (this.detailScope !== result.detailScope) this.setData({ onsiteActionId: '', onsiteError: '' });
    this.detailScope = result.detailScope;
    if (this.detailScope) {
      this.pendingDetail = wx.getStorageSync(detailSlotKey(this.detailScope, this.id)) || null;
      this.setData({ retryWrite: Boolean(this.pendingDetail) });
    }
    result.intakeRows = sample.intake ? intakeRows(sample.intake, sample.reviewStatus) : [];
    result.units = (result.units || sample.units || []).map((u) => ({...u, selected: u.id === this.unitId, label:u.statusLabel || ({stored:'在库',consumed:'已领用',returned:'已退样',scrapped:'已报废'})[u.status] || u.status}));
    result.canDownloadWorkbook = api.hasPerm?.('excel:template:download', result) || api.hasPerm?.('sample:export:xlsx', result) || result.user?.sampleExport === true;
    result.receipts = (result.receipts || sample.receipts || []).map(row => ({
      ...row, forms: batchHistory(row, sample.intake || sample), batchNumber: row.id.slice(-8), scanned: row.id === this.receiptId,
    }));
    if (this.receiptId) result.receipts.sort((a,b) => Number(b.scanned) - Number(a.scanned));
    const timeline = [];
    if (sample.pendingInboundQuantity > 0) {
      timeline.push({ title: '已收样待入库', text: sample.pendingInboundQuantity + ' 件待确认', time: '' });
    }
    if (sample.receipt && !sample.onsiteProgress) {
      const receipt = sample.receipt;
      const total = sample.settled ? `累计实收 ${sample.receivedQuantity} 件，历史差额 ${sample.historicalGap} 件` : `仍待核收 ${sample.remainingQuantity} 件`;
      timeline.push({ title: sample.settled ? '核收已结清' : sample.remainingQuantity > 0 ? '已部分入库，仍待收齐' : '已确认入库',
        text: `${receipt.receiver} · 实收 ${receipt.quantity} 件 · ${receipt.shelfName || sample.shelfName} · ${total}`, time: receipt.receivedAt });
    }
    if (sample.status !== 'pending' && sample.deliveryMode !== 'onsite') {
      if (!sample.receipt) timeline.push(sample.settled
        ? { title: '核收已结清', text: `累计实收 ${sample.receivedQuantity} 件，历史差额 ${sample.historicalGap} 件`, time: '' }
        : { title: '运输中', text: `仍待管理员核收 ${sample.remainingQuantity} 件`, time: '' });
      timeline.push({ title: '寄样信息已登记', text: '快递与样品资料已登记', time: sample.createdAt });
    }
    const submissionTitle = sample.onsiteProgress ? '现场提报' : (sample.deliveryMode === 'onsite' ? '现场提报 · 未入库' : '待寄出');
    timeline.push({ title: submissionTitle, text: sample.deliveryMode === 'onsite' ? `${sample.submitterName || ''}已登记本批样品` : (sample.submitterName ? `${sample.submitterName}已填报寄样信息` : '已填报寄样信息'), time: sample.createdAt });
    // 清掉不属于当次运单的旧回包后再渲染，避免旧轨迹跟新运单同屏
    this.settleTracking(sample);
    const shelfNames = new Map((result.shelves || []).map(shelf => [shelf.id, shelf.name]));
    const stockShelves = [...new Set(shelfStock({ ...sample, units: result.units })
      .map(item => item.shelfName || shelfNames.get(item.shelfId)).filter(Boolean))];
    const stockLocation = stockShelves.join('、') || (sample.stockQuantity > 0 ? '货位待核对' : (sample.receivedQuantity ? '暂无在库件' : '未分配'));
    const pictures = photoSections(sample.images || [], sample.imageKinds, sample.imageUrls).filter((g) => g.rows.length);
    const coverUrl = (sample.imageUrls || sample.images || [])[0] || '';
    const dossier = api.callAction ? await require('../../services/dossier').read(sample.id) : null;
    if(this.unloaded||this.detailHidden||revision!==this.refreshRevision)return;
    const nodeFlow = !dossier?.enabled && Boolean(api.workflowReady?.());
    const info = businessInfo(null, sample, result.intakeRows);
    let tab = this.data.tab === 'shipping' && !sample.logisticsVisible ? 'home' : this.data.tab;
    let decisionHistory = [];
    if (dossier?.enabled) {
      const { names, labels } = require('../../services/dossier');
      info.infoGroups = Object.keys(names).filter(key=>dossier.rights[key]).map(key=>{
        const count = dossier.fields.filter(f=>f.group===key && dossier.missing.includes(f.key)).length;
        return { key, title:names[key], description:'', status:count ? '待补充 '+count+' 项' : '已完善', theme:count?'warning':'success' };
      });
      info.primaryAction = null;
      decisionHistory = dossier.history.map(e=>({
        previous:(e.previous || []).map(a=>({...a,label:a.label+(e.op==='intakeCheck'?'':'修改前'),file:dossier.files[a.fileKey]?.name})),
        title:[labels[e.op], names[e.group] || e.value].filter(Boolean).join(' · '),
        description:e.actor+' · '+e.at.slice(0,16).replace('T',' '),
      }));
      if (dossier.rights[this.section]) {
        tab = 'dossier';
        wx.setNavigationBarTitle?.({title:names[this.section]});
      } else if (!['receipt','shipping','history','more'].includes(tab)) tab = 'home';
    }
    this.setData({ ...result, ...info, decisionHistory, section:this.section, activeGroup: dossier?.enabled ? null : info.infoGroups.find(group=>group.key===tab) || null,
      dossier,nodeFlow, infoView:null, informationLoading:nodeFlow, informationError:'', presentationMode:false,
      error:'', categoryLabel:(sample.category || []).join(' / '), timeline, stockLocation, coverUrl, photoSections:pictures,
      tab, loading:false, sellingPoints:String(sample.sellingPoints || '').split(/[；;\n]+/).map(s=>s.trim()).filter(Boolean) });
    if (this.receiptId && result.receipts[0]?.scanned) {
      wx.nextTick(() => wx.pageScrollTo({ selector: '#scanned-receipt', duration: 0 }));
      this.receiptId = '';
    }
    if (dossier?.enabled) { if(this.showCreatedQr){this.showCreatedQr=false;await this.openCode()} return; }
    if (sample.onsiteProgress) await this.loadOnsiteRuntime();
    if (nodeFlow) await this.loadInformation(revision);
    else if (!sample.onsiteProgress && (this.data.tab === 'published' || this.data.tab === 'home')) void this.loadFlowProgress();
    if (this.unloaded || this.detailHidden || revision !== this.refreshRevision) return;
    if (this.showCreatedQr) {
      this.showCreatedQr = false;
      await this.openCode();
    }
  },
  onAdmissionLost(error) {
    this.clearDetail();
    this.setData({ error: error.message });
  },
  clearDetail() {
    this.refreshRevision = (this.refreshRevision || 0) + 1;
    this.invalidateTracking();
    this.clearCode();
    this.detailScope = '';
    this.pendingDetail = null;
    this.setData({ datasetRows: [], datasetRowsMessage: '', datasetRowsPending: false });
    this.setData({ loading: false, presentationMode: false, error: '', sample: null, dossier:null, photoSections: [], intakeRows: [], workflowRecords:[], documentUrls: {}, user: {}, units: [], receipts: [], shelves: [],
      logs: [], timeline: [], infoView:null, infoGroups:[], primaryAction:null, activeGroup:null, informationLoading:false, informationError:'', flowProgress: null, flowPending: false, flowRuntime: null, flowBusy: false, flowError: '', actionDialog: '', stockLocation: '', coverUrl: '', cardVisible: false, sellingPoints: [], retryWrite: false, detailScope: '',
      onsiteRuntime: null, onsiteActionId: '', onsiteViewGeneration: 0, onsiteShelfIndex: 0, onsiteLoading: false, onsiteLoadError: '', onsiteBusy: false, onsiteError: '', onsiteRetry: false });
  },
  // 轨迹只对「当次票 + 当前可见范围」成立：换票、失去可见范围或失权后必须清掉，
  // 并递增代次让在途请求作废，旧回包无论成功还是失败都不得落到新票或已失权的页面上
  settleTracking(sample) {
    const key = sample && sample.logisticsVisible ? `${sample.carrier}|${sample.trackingNo || ''}` : '';
    if (key === this.trackingKey) return;
    this.invalidateTracking();
  },
  invalidateTracking() {
    this.trackingKey = '';
    this.trackingGeneration = (this.trackingGeneration || 0) + 1;
    this.setData({ tracking: null, trackingError: '', trackingRetryAfter: 0, trackingPending: false });
  },
  // 主动查询：只在用户点击时出站，回包带查询时间与来源；失败不保留上一次结果。
  // 每次查询领一个代次，回包（成功或失败）先核对代次与当前票，换票或失权后的旧回包直接丢弃。
  async openHistoricalFile(event) {
    const fail = title => wx.showToast({ title, icon: 'none' });
    try {
      await require('../../services/dossier').openAttachment(this.data.dossier, event.currentTarget.dataset.key, fail);
    } catch (err) { fail(err.message); }
  },
  async queryTracking() {
    if (this.unloaded || this.data.trackingPending) return;
    const sample = this.data.sample;
    if (!sample || !sample.logisticsVisible) return;
    if (!sample.trackingNo) { this.setData({ tracking: null, trackingError: '未填写运单号，无法查询' }); return; }
    const key = `${sample.carrier}|${sample.trackingNo}`;
    // 在途请求也占住这个票标识：同一张票刷新时不清状态，换票时由 settleTracking 作废代次
    this.trackingKey = key;
    const generation = this.trackingGeneration = (this.trackingGeneration || 0) + 1;
    const stillCurrent = () => !this.unloaded && generation === this.trackingGeneration &&
      Boolean(this.data.sample && this.data.sample.logisticsVisible) &&
      `${this.data.sample.carrier}|${this.data.sample.trackingNo || ''}` === key;
    this.setData({ trackingPending: true, trackingError: '', trackingRetryAfter: 0 });
    try {
      const result = await api.queryTracking(this.id);
      if (!stillCurrent()) return;
      this.setData({ tracking: result, trackingPending: false, trackingError: '' });
    } catch (error) {
      if (!stillCurrent()) return;
      this.trackingKey = '';
      this.setData({
        tracking: null, trackingPending: false,
        trackingError: (error && error.message) || '物流查询未完成，请稍后重试',
        trackingRetryAfter: Number(error && error.retryAfterSeconds) || 0,
      });
    }
  },
  setDetailTitle(tab) {
    const title = this.data.infoGroups?.find(g=>g.key===tab)?.title || informationTabs().find(g=>g.key===tab)?.title ||
      ({home:'样品档案',more:'更多',history:'操作记录',shipping:'物流信息',published:'办理资料'})[tab];
    if (title) wx.setNavigationBarTitle?.({title});
  },
  changeTab(e) {
    const tab = e.currentTarget.dataset.tab || e.detail?.value;
    if (this.detailHidden || !this.data.sample || this.unloaded || this.data.busy) return;
    if (tab === 'home') {
      if (this.detailSubpage) return wx.navigateBack({delta:1});
      this.setData({tab,activeGroup:null});
      return this.setDetailTitle(tab);
    }
    if (this.data.dossier?.rights?.[tab]) {
      const url = '/pages/sample-detail/index?id=' + encodeURIComponent(this.id) + '&section=' + encodeURIComponent(tab) + '&sub=1';
      return wx.navigateTo({url});
    }
    if (!detailPages.includes(tab) || (tab === 'shipping' && !this.data.sample.logisticsVisible)) return;
    const url = '/pages/sample-detail/index?id=' + encodeURIComponent(this.id) + '&group=' + encodeURIComponent(tab) + '&sub=1';
    if (this.detailSubpage) return wx.redirectTo({url});
    return wx.navigateTo({url});
  },
  async loadInformation(revision = this.refreshRevision) {
    const {sample} = this.data;
    if (!sample || !this.data.nodeFlow || this.detailHidden || this.unloaded) return;
    const request = this.informationRequest = {};
    const owner = api.draftOwner?.();
    const current = () => this.informationRequest === request && revision === this.refreshRevision &&
      !this.detailHidden && !this.unloaded && owner === api.draftOwner?.();
    this.setData({ informationLoading:true, informationError:'' });
    try {
      const view = await api.flowRequest(warehouseAction.workflowCurrentNode, { sampleId:sample.id, overview:true });
      if (!current()) return;
      const infoView = view?.sampleId && view.sampleId !== sample.id ? null : view || null;
      const info = businessInfo(infoView, sample, this.data.intakeRows);
      this.setData({...info,infoView,activeGroup:info.infoGroups.find(group=>group.key===this.data.tab)||null,informationLoading:false});
    } catch (error) {
      if (!current()) return;
      this.setData({informationLoading:false, informationError:error.message || '资料读取失败'});
    }
  },
  retryInformation() { return this.loadInformation(); },
  startPrimary() {
    const action = this.data.primaryAction;
    if (!action || !this.data.sample || this.data.sample.deleted || this.detailHidden || this.data.busy || this.data.retryWrite) return;
    if (action.kind === 'intake') return this.handleIntake({currentTarget:{dataset:{index:action.index}}});
    return this.openInformationForm({currentTarget:{dataset:action}});
  },
  openInformationForm(event) {
    const {nodeKey,taskId,formVersionId} = event.currentTarget.dataset;
    if (!nodeKey || !this.data.sample || this.data.sample.deleted || this.detailHidden || this.data.busy || this.data.retryWrite) return;
    const view = this.data.infoView;
    if (!formVersionId && view?.manageRecords && nodeKey==='info_'+this.data.tab && view.records?.[nodeKey])
      return wx.navigateTo({url:'/pages/sample-form/index?id='+encodeURIComponent(this.id)+'&nodeKey='+encodeURIComponent(nodeKey)});
    const permitted = formVersionId ? view?.boundForms?.some(f=>f.nodeKey===nodeKey && f.taskId===taskId && f.formVersionId===formVersionId && f.allowedActions?.length)
      : view?.overview?.infos?.some(n=>n.id===nodeKey && n.display && n.actionable) ||
      (!view?.overview && (view?.nodeKey===nodeKey && view.allowedActions?.length ||
        view?.activeNodes?.some(n=>n.nodeKey===nodeKey && n.selectable!==false && n.status!=='ready')));
    if (!permitted) return;
    const binding = formVersionId ? '&formVersionId='+encodeURIComponent(formVersionId)+'&taskId='+encodeURIComponent(taskId) : '';
    return wx.navigateTo({url:'/pages/sample-form/index?id='+encodeURIComponent(this.id)+'&nodeKey='+encodeURIComponent(nodeKey)+binding});
  },
  async loadDatasetRows() {
    const { sample, presentationMode, datasetRowsPending } = this.data;
    if (!sample || presentationMode || datasetRowsPending || this.detailHidden || this.unloaded) return;
    const revision = this.refreshRevision;
    const current = () => !this.detailHidden && !this.unloaded && this.refreshRevision === revision;
    this.setData({ datasetRows: [], datasetRowsPending: true, datasetRowsMessage: '' });
    try {
      const rows = await api.getWorkflowDatasetRows(sample.id);
      if (current()) this.setData({ datasetRows: rows.map((row, index) => ({
        index, datasetId: row.datasetId, at: row.at, details: formatDatasetEntries(row.values).join(' · '),
      })), datasetRowsMessage: rows.length ? '' : '此样品暂无填报记录' });
    } catch (error) {
      if (current()) this.setData({ datasetRowsMessage: error.message || '填报记录加载失败，请重试' });
    } finally {
      if (current()) this.setData({ datasetRowsPending: false });
    }
  },
  async loadFlowProgress() {
    const { sample, user } = this.data;
    if (!sample || this.detailHidden || this.unloaded) return;
    const canRequest = !sample.deleted && (user.role === 'admin' || (user.id && (user.id === sample.submitterId || sample.typeReadable === true)));
    const revision = this.refreshRevision;
    const request = this.flowRequest = (this.flowRequest || 0) + 1;
    const stillCurrent = () => !this.unloaded && !this.detailHidden && this.refreshRevision === revision && this.flowRequest === request;
    const canRead = canRequest && typeof api.getWorkflowRuntime === 'function';
    this.setData({ flowProgress: sampleProgress(sample, null, canRequest ? 'missing' : 'private'),
      flowPending: Boolean(canRead), flowRuntime: null, flowError: '', flowBusy: Boolean(this.flowSubmission) });
    if (!canRead) return;
    try {
      const runtime = await api.getWorkflowRuntime(sample.id);
      if (stillCurrent()) this.setData({ flowProgress: sampleProgress(sample, runtime), flowPending: false, flowRuntime: runtime });
    } catch (error) {
      if (!stillCurrent()) return;
      const availability = error?.code === errorCode.workflowAccess ? 'private'
        : ['ACTION', errorCode.workflowSetup].includes(error?.code) ? 'missing' : 'unavailable';
      this.setData({ flowProgress: sampleProgress(sample, null, availability), flowPending: false });
    }
  },
  async submitWorkflowTask(event) {
    const { sample, flowRuntime, flowBusy } = this.data;
    const input = event.detail;
    if (flowBusy || this.flowSubmission || this.data.busy || this.data.onsiteBusy || !sample || !flowRuntime || input.expectedRevision !== flowRuntime.revision
      || input.nodeId !== flowRuntime.currentNodeId || this.detailHidden || this.unloaded) return;
    const approval = flowRuntime.tasks?.some(task => task.id === input.nodeId && task.kind === 'approval');
    const command = { ...input, sampleId: sample.id };
    const fingerprint = JSON.stringify(command);
    if (this.workflowIntent?.fingerprint !== fingerprint) {
      this.workflowIntent = { fingerprint, requestId: 'flow-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12) };
    }
    const intent = this.workflowIntent;
    const submission = this.flowSubmission = {};
    const revision = this.refreshRevision;
    const stillCurrent = () => !this.unloaded && !this.detailHidden && this.refreshRevision === revision;
    this.setData({ flowBusy: true, flowError: '' });
    try {
      await api.completeWorkflow({ ...command, requestId: intent.requestId });
      if (this.workflowIntent === intent) this.workflowIntent = null;
      if (stillCurrent()) {
        toast(approval ? '已审核通过' : '已提交办理');
        await this.loadFlowProgress();
      }
    } catch (error) {
      if (!stillCurrent()) return;
      if (approval && (error.code === errorCode.workflowConflict || error.code === errorCode.workflowAccess)) {
        if (this.workflowIntent === intent) this.workflowIntent = null;
        toast(error.code === errorCode.workflowConflict ? '流程已更新，正在查看最新结果' : '当前审核权限已变化');
        await this.loadFlowProgress();
        return;
      }
      this.setData({ flowError: error.message || '提交未完成，请重试。' });
    } finally {
      if (this.flowSubmission === submission) {
        this.flowSubmission = null;
        if (!this.unloaded) this.setData({ flowBusy: false });
      }
    }
  },
  refreshWorkflow() { if (!this.data.flowBusy) void this.loadFlowProgress(); },
  async loadOnsiteRuntime() {
    const sample = this.data.sample;
    if (!sample?.onsiteProgress || this.unloaded || this.detailHidden) return;
    const scope = this.detailScope;
    const pending = this.readOnsiteOperation();
    const revision = this.refreshRevision;
    const request = this.onsiteRead = (this.onsiteRead || 0) + 1;
    const active = () => !this.unloaded && !this.detailHidden && revision === this.refreshRevision && request === this.onsiteRead;
    const canLoad = !sample.deleted && typeof api.getOnsiteRuntime === 'function';
    this.setData({ onsiteRuntime: null, onsiteViewGeneration: 0, onsiteShelfIndex: 0, onsiteLoading: canLoad, onsiteLoadError: '', onsiteRetry: Boolean(pending),
      onsiteBusy: Boolean(this.onsiteSubmission?.scope === scope && this.onsiteSubmission?.sampleId === sample.id) });
    if (!canLoad) { this.setData({ onsiteActionId: '' }); return; }
    try {
      const runtime = await api.getOnsiteRuntime(sample.id);
      if (!active()) return;
      if (!runtime || runtime.scope !== scope) throw new Error('无法读取此批次的办理信息，请刷新后重试。');
      const actions = (Array.isArray(runtime.actions) ? runtime.actions : []).map((action) => Array.isArray(action.shelfOptions)
        ? { ...action, shelfOptions: [{ label: '请选择入库货位', value: '' }, ...action.shelfOptions] } : action);
      const current = this.data.onsiteActionId;
      const onsiteActionId = actions.some((action) => action.id === current) ? current : (actions.length === 1 ? actions[0].id : '');
      this.setData({ onsiteRuntime: { ...runtime, actions }, onsiteActionId, onsiteViewGeneration: request });
    } catch (error) {
      if (active()) this.setData({ onsiteActionId: '', onsiteLoadError: error.message || '暂时无法读取办理信息。' });
    } finally {
      if (active()) this.setData({ onsiteLoading: false });
    }
  },
  selectOnsiteAction(event) {
    if (this.data.onsiteBusy || this.data.onsiteRetry) return;
    const id = event.currentTarget.dataset.id;
    if (id !== this.data.onsiteActionId && this.data.onsiteRuntime?.actions?.some((action) => action.id === id)) {
      this.setData({ onsiteActionId: id, onsiteShelfIndex: 0, onsiteError: '' });
    }
  },
  selectOnsiteShelf(event) {
    const { id, viewGeneration } = event.currentTarget.dataset;
    if (this.data.onsiteBusy || this.data.onsiteRetry || id !== this.data.onsiteActionId ||
      Number(viewGeneration) !== this.data.onsiteViewGeneration) return;
    const action = this.data.onsiteRuntime?.actions?.find((item) => item.id === this.data.onsiteActionId);
    const index = Number(event.detail.value);
    if (Number.isSafeInteger(index) && action?.shelfOptions?.[index]) this.setData({ onsiteShelfIndex: index, onsiteError: '' });
  },
  readOnsiteOperation() {
    if (!this.detailScope || !this.id) return null;
    const operation = wx.getStorageSync(onsiteSlotKey(this.detailScope, this.id));
    return operation?.scope === this.detailScope && operation?.sampleId === this.id && operation?.requestId ? operation : null;
  },
  async submitOnsiteAction(event) {
    const { onsiteRuntime, onsiteActionId, sample, onsiteBusy, busy, retryWrite } = this.data;
    if (this.unloaded || this.detailHidden || this.onsiteSubmission || onsiteBusy || busy || retryWrite ||
      !sample?.onsiteProgress || sample.deleted || !onsiteRuntime || onsiteRuntime.scope !== this.detailScope || !this.detailScope) return;
    if (this.readOnsiteOperation()) { this.setData({ onsiteRetry: true }); return; }
    const action = onsiteRuntime.actions?.find((item) => item.id === onsiteActionId);
    if (!action?.form || action.form.id !== event.detail.formId || action.id !== event.currentTarget.dataset.id || event.detail.attachments?.length) return;
    const shelfId = action.shelfOptions?.[this.data.onsiteShelfIndex]?.value;
    if (action.shelfOptions && !shelfId) { this.setData({ onsiteError: '请选择入库货位。' }); return; }
    const operation = {
      sampleId: sample.id, actionId: action.id, operationId: action.operationId, expectedRevision: onsiteRuntime.revision,
      requestId: 'onsite-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 12),
      values: action.shelfOptions ? { ...event.detail.values, shelfId } : event.detail.values, scope: this.detailScope,
    };
    try {
      wx.setStorageSync(onsiteSlotKey(operation.scope, operation.sampleId), operation);
    } catch {
      this.setData({ onsiteError: '无法保存本次办理，请清理本机存储后重试。' });
      return;
    }
    await this.runOnsiteOperation(operation, false);
  },
  retryOnsiteAction() {
    if (this.onsiteSubmission || this.data.onsiteBusy || this.data.busy || this.data.retryWrite) return;
    const operation = this.readOnsiteOperation();
    if (operation) return this.runOnsiteOperation(operation, true);
    this.setData({ onsiteRetry: false, onsiteError: '' });
    return this.refresh();
  },
  async runOnsiteOperation(operation, verifyFirst) {
    const active = () => !this.unloaded && !this.detailHidden && this.detailScope === operation.scope && this.id === operation.sampleId;
    if (!active() || this.onsiteSubmission) return;
    this.onsiteSubmission = operation;
    const clearStored = () => {
      const key = onsiteSlotKey(operation.scope, operation.sampleId);
      if (wx.getStorageSync(key)?.requestId === operation.requestId) wx.removeStorageSync(key);
    };
    this.setData({ onsiteBusy: true, onsiteError: '' });
    try {
      const query = { sampleId: operation.sampleId, operationId: operation.operationId, requestId: operation.requestId, scope: operation.scope };
      let result = verifyFirst ? await api.getOnsiteActionResult(query) : null;
      if (!result) {
        if (!active()) return;
        if (this.data.sample?.deleted) {
          this.setData({ onsiteError: '本批次已归档，暂无可核实的办理回执。' });
          return;
        }
        result = await api.applyOnsiteAction(operation);
      }
      if (result?.operationId !== operation.operationId || !['applied', 'replayed', 'alreadyApplied'].includes(result?.status)) {
        throw new Error('无法确认本次办理，请按原编号核实。');
      }
      clearStored();
      if (active()) {
        this.setData({ onsiteRetry: false, onsiteActionId: '' });
        toast(result.status === 'alreadyApplied' ? '该操作已完成，已读取办理结果' : '办理已记录');
        await this.refresh();
      }
    } catch (error) {
      if (!active()) return;
      if (error.code === 'SCOPE' || isAdmissionDenied(error.code)) { this.clearDetail(); return; }
      const rejected = [errorCode.onsiteConflict, errorCode.onsiteInvalid, 'REJECTED', 'CAPACITY'].includes(error.code);
      if (rejected) clearStored();
      this.setData({ onsiteRetry: !rejected, onsiteError: error.message || '办理结果待确认，请按原编号核实。' });
    } finally {
      if (this.onsiteSubmission === operation) this.onsiteSubmission = null;
      if (active()) this.setData({ onsiteBusy: false });
    }
  },
  handleIntake(event) {
    const row = this.data.intakeRows?.[event.currentTarget.dataset.index];
    if (!row?.action || !this.data.sample || this.data.sample.deleted || this.detailHidden || this.data.busy || this.data.retryWrite) return;
    const id = encodeURIComponent(this.id);
    if (row.action === 'edit') return this.edit();
    if (row.action === 'receive') return this.receive();
    if (row.action === 'form') {
      const f = row.form;
      const binding = f.formVersionId ? '&formVersionId=' + encodeURIComponent(f.formVersionId) + '&taskId=' + encodeURIComponent(f.taskId) : '';
      return wx.navigateTo({ url: '/pages/sample-form/index?id=' + id + '&nodeKey=' + encodeURIComponent(f.nodeKey) + binding });
    }
    if (row.batchId) wx.navigateTo({ url: '/pages/sample-receive/index?id=' + id + '&receiptId=' + encodeURIComponent(row.batchId) });
  },
  assignReceiptShelf(event) {
    const { sample, receipts, shelves } = this.data;
    if (this.detailHidden || !sample?.canLocation || sample.deleted) return;
    const receipt = receipts.find(row => row.id === event.currentTarget.dataset.id);
    const shelf = shelves[event.detail.value];
    if (!shelf || receipt?.state !== 'confirmed' || receipt.shelfId) return;
    return this.withWrite(async () => {
      await api.assignReceiptShelf(receipt.id, receipt.version, shelf.id);
      if (this.unloaded || this.detailHidden || sample !== this.data.sample) return;
      toast('货位已补充');
      await this.refresh();
    });
  },
  async verifySample() {
    if (!this.data.sample?.canVerify || this.data.sample.deleted || this.data.sample.verified || this.data.busy) return;
    this.setData({ busy: true });
    try {
      await api.saveSample({ ...this.data.sample, verified: true }, this.id, 'verify-' + Date.now(), { verify: true });
      if (!this.unloaded) await this.refresh();
    } finally { if (!this.unloaded) this.setData({ busy: false }); }
  },
  edit() {
    const sample = this.data.sample;
    if (!sample?.canEdit || sample.deleted) return;
    wx.navigateTo({ url: `/pages/sample-form/index?id=${encodeURIComponent(this.id)}` });
  },
  receive() {
    const sample = this.data.sample;
    if (sample?.deleted || !(sample?.canReceive || sample?.canConfirm)) return;
    wx.navigateTo({ url: `/pages/sample-receive/index?id=${encodeURIComponent(this.id)}` });
  },
  dismissAction(event) {
    if (this.data.busy || event?.detail?.visible === true) return;
    this.setData({ actionDialog: '' });
  },
  confirmAction() {
    const action = this.data.actionDialog;
    const sample = this.data.sample;
    if (!sample || sample.deleted || action !== 'archive' || !sample.canEdit) return;
    return this.withWrite(async () => {
      this.setData({ actionDialog: '' });
      await api.deleteSample(this.id);
      if (!this.unloaded) backToList();
    });
  },
  addSampleNote() {
    return this.withWrite(async () => {
      if (!this.data.sample?.canEdit || this.data.sample.deleted) return;
      const note = await prompt('记录样品进展', '填写本次跟进情况，最多 500 字');
      if (!note || this.unloaded) return;
      await api.addSampleNote(this.id, note, 'note-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10));
      if (this.unloaded) return;
      toast('进展已记录');
      await this.refresh();
    });
  },
  remove() {
    if (this.data.sample?.canEdit && !this.data.sample.deleted && !this.data.busy && !this.data.retryWrite)
      this.setData({ actionDialog: 'archive' });
  },
  async withWrite(action, retry = false) {
    if (this.unloaded || this.data.flowBusy || this.data.onsiteBusy || (this.data.retryWrite && !retry)) return;
    await withSubmitLock(this, action, {}, () => !this.unloaded);
  },
  async sendDetailOperation(action, args, message) {
    if (this.unloaded) return;
    const operation = { action, args, message, id: 'detail-' + Date.now() + '-' + Math.random().toString(36).slice(2),
      userId: this.data.user.id, scope: this.detailScope };
    if (api.isCloud && !operation.scope) { toast('云仓库版本不支持安全提交，请联系管理员'); return; }
    if (operation.scope) {
      const key = detailSlotKey(operation.scope, this.id);
      const previous = wx.getStorageSync(key);
      if (previous) {
        this.pendingDetail = previous;
        this.setData({ retryWrite: true });
        toast('请先核实已有操作');
        return;
      }
      wx.setStorageSync(key, operation);
    }
    this.pendingDetail = operation;
    await this.replayDetailOperation();
  },
  clearDetailOperation(operation) {
    if (operation.scope) {
      const key = detailSlotKey(operation.scope, this.id);
      if (wx.getStorageSync(key)?.id === operation.id) wx.removeStorageSync(key);
    }
    this.pendingDetail = null;
  },
  async replayDetailOperation() {
    const operation = this.pendingDetail;
    if (!operation || this.unloaded) return;
    let dispatched = false;
    try {
      const result = await api.getSample(this.id);
      if (this.unloaded) return;
      if (!result?.user || result.user.id !== operation.userId || result.detailScope !== operation.scope) {
        this.clearDetail();
        toast('成员身份或仓库已变化，请重新打开档案');
        return;
      }
      dispatched = true;
      const response = await api[operation.action](...operation.args, operation.id, operation.scope);
      if (operation.scope && response?.operationId !== operation.id) throw new Error('无法确认本次提交，请按原操作核实');
    } catch (error) {
      if (this.unloaded) return;
      if (error.code === 'SCOPE' || isAdmissionDenied(error.code)) {
        this.clearDetail();
      } else if (dispatched && ['REJECTED', 'CAPACITY'].includes(error.code) && !this.data.retryWrite) {
        this.clearDetailOperation(operation);
      } else {
        this.setData({ retryWrite: true });
      }
      toast(error.message);
      return;
    }
    if (!this.unloaded) {
      this.clearDetailOperation(operation);
      this.setData({ retryWrite: false });
      toast(operation.message);
      await this.refresh();
    }
  },
  retryDetailOperation() { return this.withWrite(() => this.replayDetailOperation(), true); },
  copyCode() { wx.setClipboardData({ data: this.data.sample.code }); },
  copyTracking() { wx.setClipboardData({ data: this.data.sample.trackingNo }); },
  clearCover(e) {
    if (e.currentTarget.dataset.src === this.data.coverUrl) this.setData({ coverUrl: '' });
  },
  previewImage(e) {
    const index = Number(e.currentTarget.dataset.index);
    const group = this.data.photoSections.find(item => item.rows.some(row => row.index === index && row.src));
    if (group && this.data.sample) wx.navigateTo({ url: '/pages/sample-gallery/index?id=' + encodeURIComponent(this.data.sample.id) +
      '&group=' + encodeURIComponent(group.name) + '&index=' + index });
  },
  async previewDocument(event) {
    const revision = this.refreshRevision;
    const active = () => !this.unloaded && revision === this.refreshRevision;
    const fileId = event.currentTarget.dataset.file;
    const doc = fileId ? { fileId, name: event.currentTarget.dataset.name } : this.data.sample.documents[event.currentTarget.dataset.index];
    try {
      const result = await api.getSample(this.id);
      const url = result.documentUrls?.[doc.fileId];
      if (!url) throw new Error('附件不可用');
      if (active()) await openSheetDocument({ name: doc.name, url }, active);
    } catch {
      if (active()) wx.showToast({ title: '附件打开失败，请刷新重试', icon: 'none' });
    }
  },
  async previewSheet() {
    const revision = this.refreshRevision;
    const file = await api.getSampleSheet(this.id);
    const active = () => !this.unloaded && revision === this.refreshRevision;
    if (active()) await openSheetDocument(file, active);
  },
  openCard() { this.setData({ cardVisible: true }); },
  closeCard() { this.setData({ cardVisible: false }); },
  copyCard() { const s = this.data.sample; wx.setClipboardData({ data: `${s.name}\n${s.brand}\n${s.code}\n${this.data.sellingPoints.map((p, i) => `${i + 1}. ${p}`).join('\n')}` }); },
  openReceiptCode(event) {
    const row = this.data.receipts.find(r => r.id === event.currentTarget.dataset.id);
    if (!row || row.state === 'voided') return;
    this.qrRevision = (this.qrRevision || 0) + 1;
    this.setData({ codeVisible: true, batchNumber: row.batchNumber, qrPayload: receiptQr(row.id), qrPending: false, qrError: '' });
  },
  openCode() {
    if (this.data.batchNumber) this.clearCode();
    if (this.data.sample?.qrCode) {
      this.setData({ codeVisible: true, qrPayload: this.data.sample.qrCode, qrPending: false, qrError: '' });
      return;
    }
    this.setData({ codeVisible: true });
    if (this.data.qrPayload || this.data.qrPending) return undefined;
    return this.loadSampleQr();
  },
  closeCode() { this.setData({ codeVisible: false }); },
  clearCode() {
    this.showCreatedQr = false;
    this.qrRevision = (this.qrRevision || 0) + 1;
    this.setData({ codeVisible: false, batchNumber: '', qrPayload: '', qrPending: false, qrError: '' });
  },
  retryCode() { return this.loadSampleQr(); },
  async loadSampleQr() {
    if (this.unloaded) return;
    // 每次取码带令牌：迟到的旧回包不会把重试后的结果改回去
    const revision = (this.qrRevision || 0) + 1;
    this.qrRevision = revision;
    this.setData({ qrPending: true, qrError: '' });
    let payload = '';
    let failure = '';
    try {
      const result = await api.getOrCreateSampleQr(this.id);
      payload = typeof result?.payload === 'string' ? result.payload : '';
      if (!payload) failure = '样品码暂时无法生成，请稍后重试';
    } catch (error) {
      failure = error?.message || '样品码暂时无法生成，请稍后重试';
    }
    if (this.unloaded || revision !== this.qrRevision) return;
    this.setData(payload ? { qrPayload: payload, qrPending: false, qrError: '' }
      : { qrPending: false, qrError: failure });
  },
  goBack: backToList,
}));
