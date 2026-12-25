const { receiptLabel, sampleReceiptCandidate } = require('../../miniprogram_npm/@senche/constants/sample-status');
const { errorCode } = require('../../miniprogram_npm/@senche/constants/error-codes');
const api = require('../../services/warehouse-api');
const { toast, backToList, guardPage } = require('../../services/page-utils');
const { actualTime, batchDisplay, completedRows, pendingVerificationRows } = require('./receipt-view');

// 这些错误码都发生在 commit 之前，可以确定未落账；其余一律按「结果未知」核实
const NOT_LANDED = new Set(['REJECTED', 'INVITE_REQUIRED', 'ACCOUNT_DISABLED', 'MEMBERSHIP', 'IDENTITY', 'SETUP', 'ACTION', 'CAPACITY']);
const blank = (value) => value === '' || value === null || value === undefined || String(value).trim() === '';

function batchDraft(template, previous) {
  if (previous?.version === (template?.id || '')) return previous;
  return {
    version: template?.id || '', title: template?.title || '', files: [],
    fields: (template?.fields || []).map(field => ({
      key: field.field_key, label: field.label, type: field.type,
      min: field.validation?.min, max: field.validation?.max,
      required: Boolean(field.validation?.required), placeholder: field.validation?.placeholder || '请输入',
      options: (field.validation?.options || []).map(option => typeof option === 'string' ? { value: option, label: option } : option),
      value: field.type === 'multi_select' ? [] : '',
    })),
  };
}

function batchPayload(draft) {
  if (!draft) return {};
  const formValues = {};
  for (const field of draft.fields) {
    if (blank(field.value)) {
      if (field.required) throw new Error('请填写' + field.label);
      continue;
    }
    const numeric = ['number', 'decimal'].includes(field.type);
    if (numeric && !Number.isFinite(Number(field.value))) throw new Error(field.label + '请填写数字');
    if (field.type === 'number' && !Number.isInteger(Number(field.value))) throw new Error(field.label + '请填写整数');
    if (numeric && field.min != null && Number(field.value) < field.min) throw new Error(field.label + '不能小于' + field.min);
    if (numeric && field.max != null && Number(field.value) > field.max) throw new Error(field.label + '不能大于' + field.max);
    formValues[field.key] = numeric ? Number(field.value) : field.value;
  }
  return {
    ...(draft.version ? { formVersionId: draft.version, formValues } : {}),
    ...(draft.files.length ? { evidenceFiles: draft.files.map(file => file.fileId) } : {}),
  };
}

function draftIssue(draft) {
  try { batchPayload(draft); return ''; }
  catch (error) { return error.message; }
}

function categoryIssue(sample) {
  if (!sample?.categoryId) return '请先在样品资料中选择分类';
  return '';
}

function dateIssue(row) {
  if (row.requireManufacturedOn && blank(row.manufacturedOn)) return '请选择生产日期';
  if (row.requireExpiresOn && blank(row.expiresOn)) return '请选择到期日期';
  if (row.manufacturedOn && row.expiresOn && row.manufacturedOn > row.expiresOn) return '到期日期不能早于生产日期';
  return '';
}

function receiptIssue(entries) {
  if (!entries.length) return '请先选择需要入库的样品';
  for (const entry of entries) {
    if (entry.issue) return entry.name + '：' + entry.issue;
    if (blank(entry.quantity)) return entry.name + '：请填写本次实收件数，未到货请取消勾选';
    const quantity = Number(entry.quantity);
    const maximum = Math.min(entry.expectedQuantity ?? 10000, 10000);
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > maximum)
      return entry.name + '：本次实收应为 1 至 ' + maximum + ' 的整数';
    if (entry.expectedQuantity != null && quantity !== entry.expectedQuantity && blank(entry.note))
      return entry.name + '：数量与待收不一致，请填写差异说明';
    const issue = draftIssue(entry.draft);
    if (issue) return entry.name + '：' + issue;
  }
  return '';
}

function inspectionState(row) {
  const issue = draftIssue(row.draft);
  const empty = !row.draft?.fields.some(field => !blank(field.value));
  return { ...row, inspectionIssue: issue, closeIssue: empty ? '' : issue, reasonReady: Boolean(row.reason?.trim()) };
}

// 入库核验窗的弹层行为：打开、关闭、取消/确认、键盘高度与数量步进。
// 写入与页面状态留在本文件，由 tests/receipt-sheet.test.ts 覆盖。
const receiptSheet = {
  openReceiptSheet() {
    const { allowed, dialogVisible, phase, saving, selectedCount } = this.data;
    if (!allowed || dialogVisible || phase !== 'edit' || saving || !selectedCount) return;
    this.setData({ dialogVisible: true, receiptTime: actualTime(new Date()), error: '', receiptBlocker: receiptIssue(this.selected()), showIssue: this.selected().some(item => item.issue || !blank(item.quantity)) });
  },

  dialogClose() {
    const { dialogVisible, phase, saving } = this.data;
    if (!dialogVisible || saving || (phase !== 'edit' && phase !== 'pending')) return;
    this.setData({
      dialogVisible: false, phase: 'edit', error: '',
      keyboardHeight: 0, focusedField: '',
    });
  },

  dialogAction(event) {
    const index = event.currentTarget?.dataset.index ?? event.detail.index;
    if (index === 0) return this.dialogClose();
    const { allowed, dialogVisible, phase, saving } = this.data;
    if (index !== 1 || !allowed || !dialogVisible || saving) return;

    // 确认时按最新输入校验并冻结草稿
    if (phase === 'edit') this.submit();
    if (this.data.phase !== 'pending') return;
    this.setData({ dialogVisible: false, keyboardHeight: 0, focusedField: '' });
    return this.write();
  },

  receiptVisibilityChange(event) {
    if (!event.detail.visible) this.dialogClose();
  },

  receiptKeyboardChange(event) {
    if (!this.data.dialogVisible) return;
    const keyboardHeight = event.detail.height;
    this.setData({ keyboardHeight, focusedField: keyboardHeight ? event.currentTarget.dataset.focusId : '' });
  },

  stepQuantity(event) {
    if (Number.isFinite(event.detail.value)) this.input(event);
  },
};

Page(guardPage({
  ...receiptSheet,
  data: {
    independent: false, loading: true, allowed: false, entries: [], shelves: [], selectedCount: 0, allSelected: false,
    saving: false, error: '', parcelQuery: '',
    phase: 'edit', pending: null, dialogVisible: false, keyboardHeight: 0, focusedField: '', receiptBlocker: '',
    shelfNames: [], receiverName: '', receiptTime: '', pendingCount: 0, pendingError: '',
    notice: '', conflictMessage: '', receivedCount: 0, partial: false, receiptBatches: [],
    resultTitle: '', resultSubtitle: '', resultTone: 'warning', canEditUnknown: false, hasConfirmationPending: false,
  },
  onLoad(options) {
    this.sampleId = options.id || '';
    this.targetReceipt = options.receiptId || '';
    // 核实请求的序列边界：每次核实递增；完成、换操作或退出页面后，在途回包返回时即失效
    this.verifyToken = 0;
    this.unloaded = false;
    // 写入锁（conflict / inconsistent）与「确实发生过同号冲突」分开记录：只有后者能声称修改未生效
    this.writeLock = '';
    this.conflictSeen = false;
  },
  onUnload() {
    this.unloaded = true;
    this.verifyToken += 1;
    this.guardUnload(false);
  },
  onHide() {
    this.snapshotToken = (this.snapshotToken || 0) + 1;
    this.setData({ loading: true, allowed: false });
  },
  onAdmissionLost(error) {
    this.verifyToken += 1;
    this.snapshotToken = (this.snapshotToken || 0) + 1;
    this.receivingMember = this.commandId = this.writeLock = '';
    this.confirmationPending = null;
    this.conflictSeen = false;
    this.guardUnload(false);
    this.setData({ loading: false, allowed: false, receiptBatches: [], choices: [], waiting: [], entries: [], shelves: [], pending: null,
      saving: false, phase: 'edit', dialogVisible: false, shelfNames: [], receiverName: '', receiptTime: '',
      selectedCount: 0, allSelected: false, receiptOrder: {}, parcelQuery: '', notice: '', conflictMessage: '',
      pendingCount: 0, pendingError: '', resultTitle: '', resultSubtitle: '', canEditUnknown: false, hasConfirmationPending: false,
      partial: false, receivedCount: 0, error: error?.message || '' });
  },
  async onShow() {
    wx.setNavigationBarTitle?.({ title: this.sampleId && !this.targetReceipt ? '登记收样' : '待入库批次' });
    const token = this.snapshotToken = (this.snapshotToken || 0) + 1;
    this.setData({ loading: true, allowed: false });
    let state;
    try { state = this.sampleId && api.getReceiptContext ? await api.getReceiptContext(this.sampleId) : await api.getSnapshot(); }
    catch (error) {
      if (this.unloaded || token !== this.snapshotToken) return;
      this.setData({ loading: false, allowed: false, error: error.message || '无法读取待入库样品' });
      return;
    }
    if (this.unloaded || token !== this.snapshotToken) return;
    if (!state.user.canReceive && !state.user.canConfirm) { this.onAdmissionLost(); return; }
    if (this.receivingMember && this.receivingMember !== state.user.id) this.onAdmissionLost();
    this.receivingMember = state.user.id;
    this.samples = new Map(state.samples.map(sample => [sample.id, sample]));
    this.templates = new Map(state.samples.map(row => [row.id, row.intake || row]));
    this.review = new Map(state.samples.map(row => [row.id, row.reviewStatus]));
    const waitingSamples = state.samples.filter(sample => sample.pendingInboundQuantity > 0 &&
      (!this.sampleId || sample.id === this.sampleId));
    const candidates = state.samples.filter(sample =>
      state.user.canReceive && (this.sampleId ? sample.id === this.sampleId
        : sampleReceiptCandidate(sample)));
    let detailed;
    let pendingDetails = [];
    let pendingError = '';
    try {
      detailed = !state.receiptTotalsReady && typeof api.getSample === 'function'
        ? await Promise.all(candidates.map(sample => api.getSample(sample.id)))
        : candidates.map(sample => ({ sample }));
      if (waitingSamples.length && typeof api.getSample === 'function') {
        pendingDetails = await Promise.all(waitingSamples.map(async sample => {
          const detail = await api.getSample(sample.id);
          let missingFields = [];
          let inboundIssue = '';
          if (state.user.canConfirm) {
            try {
              missingFields = detail.sample.independent ? [] : await api.inboundPreview(sample.id);
              inboundIssue = detail.sample.independent ? categoryIssue(detail.sample)
                : missingFields.length ? '入库前请补齐' + missingFields.join('、') : '';
            } catch {
              inboundIssue = '入库资料读取失败，请刷新重试';
            }
          }
          return { ...detail, missingFields, inboundIssue };
        }));
      } else if (waitingSamples.length) {
        pendingError = '待入库批次详情待接入';
      }
    }
    catch (error) {
      if (!this.unloaded && token === this.snapshotToken)
        this.setData({ loading: false, allowed: false, error: error.message || '无法读取收样批次' });
      return;
    }
    if (this.unloaded || token !== this.snapshotToken) return;
    const waiting = typeof api.getSample !== 'function' ? waitingSamples : pendingDetails.flatMap(({ sample, receipts, missingFields, inboundIssue }) => {
      this.samples.set(sample.id, sample);
      this.templates.set(sample.id, sample.intake || sample);
      this.review.set(sample.id, sample.reviewStatus);
      return receipts.filter(row => ['pending', 'late'].includes(row.state)).map(row => batchDisplay({
        ...row, id: sample.id, sampleId: sample.id, receiptBatchId: row.id,
        name: sample.name, code: sample.code, reviewStatus: sample.reviewStatus,
        independent: sample.independent, outcome: row.outcome ?? (row.inspections ? row.inspections.at(-1)?.outcome || '' : null),
        missingFields, inboundIssue,
        expectedQuantity: Number(sample.remainingQuantity) + Number(row.quantity),
      }, { ...state.user, independent: sample.independent }));
    });
    // A follow-up receipt is started explicitly from the sample, never added to the general queue.
    detailed = detailed.filter(({ sample }) => Number(sample.remainingQuantity) > 0 || (this.sampleId && !sample.pendingInboundQuantity));
    const previous = this.data.entries;
    const stale = [];
    const entries = detailed.map(result => result.sample).map((sample) => {
      this.samples.set(sample.id, sample);
      this.templates.set(sample.id, sample.intake || sample);
      const old = previous.find((entry) => entry.id === sample.id);
      const shelf = old ? state.shelves.find((row) => row.id === old.shelfId) : null;
      const expectedQuantity = Number(sample.remainingQuantity) > 0 ? sample.remainingQuantity : null;
      const tooMany = Boolean(old) && !blank(old.quantity) && Number(old.quantity) > (expectedQuantity ?? 10000);
      if (tooMany) stale.push(`${sample.name}：待收量已变化，请重新核对`);
      if (old && old.shelfId && !shelf) stale.push(`${sample.name}：原选货架已不可用，请重新选择`);
      return {
        issue: sample.independent && state.user.canConfirm ? categoryIssue(sample) : '',
        draft: batchDraft((sample.intake || sample).receiptForm, old?.draft),
        visible: true, id: sample.id, name: sample.name, code: sample.code, submitterName: sample.submitterName, expectedQuantity,
        parcelText: sample.parcel ? sample.parcel.carrier + ' ' + sample.parcel.trackingNo : [sample.carrier, sample.trackingNo].filter(Boolean).join(' '),
        quantity: old && !tooMany ? old.quantity : '',
        shelfIndex: shelf ? state.shelves.indexOf(shelf) + 1 : 0, shelfId: shelf ? shelf.id : '', shelfName: shelf ? shelf.name : '',
        checked: old ? old.checked : Boolean(this.sampleId), note: old ? old.note : '',
      };
    });
    entries.forEach((e) => { e.visible = !this.data.parcelQuery || e.parcelText.includes(this.data.parcelQuery); });
    this.setData({ independent: state.samples.some(sample => sample.independent), canReceive: state.user.canReceive, canConfirm: state.user.canConfirm, canApprove: state.user.canApprove,
      receiptBatches: this.data.receiptBatches.map(row => ({ ...row, reviewStatus: this.review.get(row.id) || '', inboundReady: false, inboundIssue: '' })),
      allowed: true, loading: false, waiting, choices: [], entries, shelves: state.shelves,
      receiverName: state.user.name || state.user.id || '当前账号',
      pendingCount: waiting.filter(row => row.receiptBatchId).length, pendingError,
      shelfNames: ['未分配', ...state.shelves.map(item => item.name)] });
    this.updateCount();
    if (this.data.phase === 'registered') void this.refreshInboundReadiness();
    if (this.targetReceipt && this.sampleId && this.data.phase === 'edit') {
      const receiptId = this.targetReceipt;
      await this.resumeBatch({ currentTarget: { dataset: { id: this.sampleId } } });
      if (this.unloaded || token !== this.snapshotToken) return;
      const index = this.data.choices.findIndex(row => row.receiptBatchId === receiptId);
      if (index < 0) return this.fail(this.data.error || '该批次已变更，请返回样品详情刷新');
      this.targetReceipt = '';
      this.chooseBatch({ currentTarget: { dataset: { index } } });
    }
    if (stale.length) toast(stale[0]);
    if (this.sampleId && !waiting.length && !this.opened && entries.length === 1 && this.data.phase === 'edit' && this.data.independent) {
      this.opened = true;
      this.openReceiptSheet();
    }
  },
  parcelSearch(e) { const parcelQuery = e.detail.value; this.setData({ parcelQuery, entries: this.data.entries.map((x) => ({ ...x, visible: !parcelQuery || x.parcelText.includes(parcelQuery) })) }); this.updateCount(); },
  updateCount() {
    const visible = this.data.entries.filter((row) => row.visible);
    const selected = visible.filter((row) => row.checked);
    const receiptOrder = Object.fromEntries(selected.map((row, index) => [row.id, index + 1]));
    this.setData({ selectedCount: selected.length, receiptOrder, allSelected: visible.length > 0 && selected.length === visible.length, receiptBlocker: receiptIssue(selected) });
  },
  // t-checkbox 是受控组件，只改勾选状态，不碰件数与货架
  toggle(e) { const index = e.currentTarget.dataset.index; this.setData({ [`entries[${index}].checked`]: e.detail.checked }); this.updateCount(); },
  toggleAll() { const checked = !this.data.allSelected; this.setData({ entries: this.data.entries.map((entry) => ({ ...entry, checked: entry.visible ? checked : entry.checked })) }); this.updateCount(); },
  input(e) { const { index, field } = e.currentTarget.dataset; this.setData({ [`entries[${index}].${field}`]: e.detail.value, error: '' }); this.updateReceiptBlocker(); },
  // 全部到货是显式动作：只有点了才把该行填成待收量
  fillExpected(e) { const index = e.currentTarget.dataset.index; this.setData({ [`entries[${index}].quantity`]: String(this.data.entries[index].expectedQuantity), error: '' }); this.updateReceiptBlocker(); },
  pickShelf(e) {
    if (this.data.saving || !this.data.dialogVisible) return;
    const index = e.currentTarget.dataset.index;
    const choice = Number(e.detail.value);
    const shelf = this.data.shelves[choice - 1];
    if (!this.data.entries[index] || (choice && !shelf)) return;
    this.setData({ [`entries[${index}].shelfId`]: shelf?.id || '', [`entries[${index}].shelfName`]: shelf?.name || '',
      [`entries[${index}].shelfIndex`]: choice, error: '' });
  },
  // 校验顺序：未勾选 → 未填 → 非整数/越界 → 差异无备注；确认入库时才校验货架。
  // 先判空再判数值：Number('') === 0，否则空白输入会被报成「越界」而不是「请填写」
  submit() {
    if (this.data.saving || this.data.phase !== 'edit') return;
    const entries = this.selected();
    if (!entries.length) { toast('请先选择需要入库的样品'); return; }
    const issue = receiptIssue(entries);
    if (issue) return this.fail(issue);
    if (this.data.uploading) return this.fail('请等待附件上传完成');
    const forms = [];
    for (const entry of entries) {
      try { forms.push(batchPayload(entry.draft)); }
      catch (error) { return this.fail(entry.name + '：' + error.message); }
    }
    const rows = entries.map((entry, index) => ({
      ...forms[index],
      id: entry.id, name: entry.name, code: entry.code, expectedQuantity: entry.expectedQuantity ?? Number(entry.quantity),
      quantity: Number(entry.quantity), shelfId: entry.shelfId, shelfName: entry.shelfName,
      note: blank(entry.note) ? '' : String(entry.note).trim(),
    }));
    const pending = { commandId: this.carryId(), rows, count: rows.length, total: rows.reduce((n, row) => n + row.quantity, 0), differences: rows.filter((row) => row.quantity !== row.expectedQuantity).length };
    // 换操作：先前在途的核实回包不得再改写这一次的结果
    this.verifyToken += 1;
    this.setData({ phase: 'pending', pending, dialogVisible: true, error: '', notice: '', conflictMessage: '' });
  },
  updateReceiptBlocker() { this.setData({ showIssue: true, receiptBlocker: receiptIssue(this.selected()) }); },
  selected() { return this.data.entries.filter((entry) => entry.checked && (!this.data.parcelQuery || entry.parcelText.includes(this.data.parcelQuery))); },
  fail(message) { this.setData({ error: message }); toast(message); },
  // 编号在页面会话内只生成一次，只在完成态清空；内容改了也不换号，冲突交给服务端挡
  carryId() {
    if (!this.commandId) this.commandId = 'receive-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    return this.commandId;
  },
  async write() {
    const pending = this.data.pending;
    // 写入入口只有「确认弹层」与「重试原内容」两条，二者都先进入 pending；其余相位一律不写
    if (!this.data.canReceive || !pending || this.data.saving || this.data.phase !== 'pending') return;
    if (this.data.independent && this.data.canConfirm && !this.conflictSeen) return this.receiveAndStock(pending);
    this.setData({ saving: true, phase: 'submitting', error: '' });
    try {
      const result = await api.registerReceipts(pending.rows.map(row => ({
        id: row.id, quantity: row.quantity, expectedQuantity: row.expectedQuantity,
        shelfId: row.shelfId, note: row.note,
        ...(row.formVersionId ? { formVersionId: row.formVersionId, formValues: row.formValues } : {}),
        ...(row.evidenceFiles ? { evidenceFiles: row.evidenceFiles } : {}),
      })), pending.commandId);
      if (!this.unloaded && this.data.pending === pending) this.registered(result);
    } catch (error) {
      if (!this.unloaded && this.data.pending === pending) await this.recover(error);
    } finally { if (!this.unloaded && (!this.data.pending || this.data.pending === pending)) this.setData({ saving: false }); }
  },
  // Keep the original command and batch IDs across retries, including a lost confirmation response.
  async receiveAndStock(pending) {
    if (this.data.saving || !this.data.allowed || !this.data.canConfirm || !this.data.canReceive) return;
    const current = () => !this.unloaded && this.data.pending === pending;
    const batches = this.data.phase === 'stocking' ? this.data.receiptBatches.slice() : pending.rows.slice();
    this.setData({ phase: 'stocking', saving: true, receiptBatches: batches, error: '',
      resultTitle: '正在确认入库', resultSubtitle: '已登记批次会沿用原批次号继续，不会重复登记', resultTone: 'warning' });
    this.guardUnload(true);
    for (let i = 0; i < batches.length; i++) {
      let row = batches[i];
      if (row.confirmed) continue;
      if (!this.data.allowed || !this.data.canConfirm || !this.data.canReceive) return this.setData({ saving: false, error: '请重新核对入库结果' });
      try {
        if (!row.receiptBatchId) {
          const [receipt] = await api.registerReceipts([row], pending.commandId, true);
          if (!current()) return;
          if (!receipt?.receiptBatchId) throw new Error('登记结果尚未确认，请重试');
          row = batches[i] = { ...row, ...receipt };
          this.setData({ receiptBatches: batches });
          if (receipt.confirmed) continue;
          if (receipt.confirmError) throw new Error(receipt.confirmError);
        }
        if (!this.data.allowed || !this.data.canConfirm) return this.setData({ saving: false, error: '已登记，请继续入库' });
        const [confirmed] = await api.confirmReceipts([row], pending.commandId);
        if (!current()) return;
        if (!confirmed) throw new Error('入库结果尚未确认，请重试');
        batches[i] = { ...row, confirmed };
        this.setData({ receiptBatches: batches });
      } catch (error) {
        if (!current()) return;
        const message = error.message === '请求字段无效' ? '请核对分类编码、实收数量和货位' : error.message;
        this.setData({ saving: false, error: row.name + '：' + (message || '请检查网络后重试'),
          resultTitle: '入库结果待核实', resultSubtitle: '未完成行保持待核实，可沿用原批次继续', resultTone: 'warning' });
        return;
      }
    }
    try {
      const results = [];
      for (const row of batches) results.push(await this.hydrateResult(row, row.confirmed));
      if (!current()) return;
      this.setData({ saving: false });
      this.complete(results);
    } catch (error) {
      if (!current()) return;
      const row = batches.find(item => item.confirmed && !item.finished) || batches[0];
      await this.recoverConfirmation(error, { commandId: pending.commandId, row });
    }
  },
  retryStock() {
    if (this.data.phase === 'stocking' && this.data.pending) return this.receiveAndStock(this.data.pending);
  },
  registered(rows) {
    this.verifyToken += 1;
    const batches = rows.map(row => inspectionState({ ...batchDisplay({
      ...row, draft: batchDraft(this.templates?.get(row.id)?.inspectionForm), batchLabel: receiptLabel(row.state || 'pending', row.outcome === null ? null : row.outcome || ''), reviewStatus: row.reviewStatus || this.review.get(row.id) || '', name: row.name || this.data.entries.find(item => item.id === row.id)?.name || row.id,
      code: row.code || this.data.entries.find(item => item.id === row.id)?.code || '',
      independent: row.independent ?? this.samples?.get(row.id)?.independent ?? this.data.independent,
      shelfIndex: this.data.shelves.findIndex(item => item.id === row.shelfId) + 1,
      shelfName: this.data.shelves.find(item => item.id === row.shelfId)?.name || row.shelfName || '',
    }, this.data), inboundReady: false, inboundIssue: '' }));
    wx.setNavigationBarTitle?.({ title: '确认入库' });
    this.confirmationPending = null;
    this.guardUnload(false);
    this.setData({ phase: 'registered', receiptBatches: batches, receivedCount: rows.length, saving: false, error: '', notice: '', canEditUnknown: false, hasConfirmationPending: false });
    void this.refreshInboundReadiness();
  },
  async resumeBatch(event) {
    if (this.data.saving || this.data.phase !== 'edit') return;
    const id = event.currentTarget.dataset.id;
    const token = this.snapshotToken;
    this.setData({ saving: true, error: '', choices: [] });
    try {
      const { sample, receipts } = await api.getSample(id);
      if (this.unloaded || token !== this.snapshotToken) return;
      this.samples.set(id, sample);
      this.templates.set(id, sample.intake || sample);
      const batches = receipts.filter(row => ['pending', 'late'].includes(row.state));
      if (!batches.length) return this.fail('批次状态已变化，请刷新');
      this.setData({ choices: batches.map(row => batchDisplay({
        ...row, id, sampleId: id, state: row.state, name: sample.name, code: sample.code, reviewStatus: sample.reviewStatus,
        independent: sample.independent, outcome: row.inspections ? row.inspections.at(-1)?.outcome || '' : null,
        receiptBatchId: row.id, version: row.version, quantity: row.quantity,
        expectedQuantity: Number(sample.remainingQuantity) + Number(row.quantity),
        label: sample.name + ' · ' + row.quantity + ' 件 · ' + row.id,
      }, { ...this.data, independent: sample.independent })) });
      if (sample.independent && !this.targetReceipt && batches.length === 1) this.registered(this.data.choices);
    } catch (error) {
      if (!this.unloaded && token === this.snapshotToken) this.fail(error.message);
    } finally { if (!this.unloaded) this.setData({ saving: false }); }
  },
  chooseBatch(event) {
    const batch = this.data.choices?.[Number(event.currentTarget.dataset.index)];
    if (!batch || this.data.saving || this.data.phase !== 'edit') return;
    this.commandId = '';
    this.confirmationPending = null;
    this.setData({ choices: [], pending: null, hasConfirmationPending: false });
    this.registered([batch]);
  },
  openPendingBatch(event) {
    const batch = this.data.waiting?.[Number(event.currentTarget.dataset.index)];
    if (!batch?.receiptBatchId || this.data.saving || this.data.phase !== 'edit') return;
    this.commandId = '';
    this.confirmationPending = null;
    this.setData({ choices: [], pending: null, hasConfirmationPending: false });
    this.registered([batch]);
  },
  assignShelf(event) {
    if (this.data.saving || this.data.phase !== 'registered') return;
    const choice = Number(event.detail.value);
    const shelf = this.data.shelves[choice - 1];
    const index = Number(event.currentTarget.dataset.index);
    if ((shelf || !choice) && this.data.receiptBatches[index]) this.setData({
      [`receiptBatches[${index}].shelfIndex`]: choice,
      [`receiptBatches[${index}].shelfId`]: shelf?.id || '',
      [`receiptBatches[${index}].shelfName`]: shelf?.name || '',
    });
  },
  batchDate(event) {
    if (this.data.saving || this.data.phase !== 'registered') return;
    const { index, field } = event.currentTarget.dataset;
    if (!['manufacturedOn', 'expiresOn'].includes(field) || !this.data.receiptBatches[index]) return;
    const row = { ...this.data.receiptBatches[index], [field]: event.detail.value };
    this.setData({ [`receiptBatches[${index}]`]: batchDisplay(row, this.data), error: '' });
  },
  batchField(event) {
    const { group, index, field } = event.currentTarget.dataset;
    const item = this.data[group][index].draft.fields[field];
    const input = event.detail.value;
    const value = item.type === 'select' ? item.options[Number(input)].value : input;
    const updated = item.type === 'select' ? { ...item, selectedIndex: Number(input), display: item.options[Number(input)].label, value } : { ...item, value };
    this.setData({ [group + '[' + index + '].draft.fields[' + field + ']']: updated });
    if (group === 'entries') this.updateReceiptBlocker();
    else this.setData({ [group + '[' + index + ']']: inspectionState(this.data[group][index]) });
  },
  previewEvidence(event) {
    const { group, index, file } = event.currentTarget.dataset;
    const image = this.data[group][index].draft.files[file];
    if (image?.previewPath) wx.previewImage({ current: image.previewPath, urls: [image.previewPath] });
  },
  removeFile(event) {
    const { group, index, file } = event.currentTarget.dataset;
    const files = this.data[group][index].draft.files.filter((_, i) => i !== file);
    this.setData({ [group + '[' + index + '].draft.files']: files });
    if (group === 'entries') this.updateReceiptBlocker();
  },
  async addFile(event) {
    if (this.data.uploading || this.data.saving || !this.data.canReceive) return;
    const { group, index } = event.currentTarget.dataset;
    const row = this.data[group][index];
    const owner = api.draftOwner();
    const active = () => !owner || this.unloaded || owner !== api.draftOwner() ? -1 : this.data[group].findIndex(
      item => item.id === row.id && item.receiptBatchId === row.receiptBatchId && item.draft.version === row.draft.version);
    if (row.draft.files.length >= 12) return;
    this.setData({ uploading: true, error: '' });
    try {
      const result = await new Promise((success, fail) => wx.chooseMessageFile({ count: 1, type: 'all', success, fail }));
      const file = result.tempFiles[0];
      if (!file || !/\.(pdf|xlsx?|docx?|jpe?g|png)$/i.test(file.name)) throw new Error('请选择 PDF、Excel、Word、JPG 或 PNG');
      if (active() < 0) return;
      const fileId = await api.uploadFlowFile(file, row.id);
      const current = active();
      if (current < 0) return;
      const files = [...this.data[group][current].draft.files, { fileId, name: file.name, ...(/\.(jpe?g|png)$/i.test(file.name) ? { previewPath: file.path } : {}) }];
      this.setData({ [group + '[' + current + '].draft.files']: files });
      if (group === 'entries') this.updateReceiptBlocker();
    } catch (error) {
      if (!this.unloaded && !error.errMsg?.includes('cancel')) this.fail(error.message || '附件上传失败');
    } finally {
      if (!this.unloaded) this.setData({ uploading: false });
    }
  },
  toggleInspection(event) {
    const i = event.currentTarget.dataset.index;
    this.setData({ ['receiptBatches[' + i + '].showInspection']: !this.data.receiptBatches[i].showInspection });
  },
  inspectionReason(event) {
    const index = event.currentTarget.dataset.index;
    this.setData({ [`receiptBatches[${index}].reason`]: event.detail.value, [`receiptBatches[${index}].reasonReady`]: Boolean(event.detail.value?.trim()) });
  },
  async inspect(event) {
    const { index, outcome } = event.currentTarget.dataset;
    const row = this.data.receiptBatches[index];
    if (!row || row.finished || !this.data.allowed || !this.data.canReceive || this.data.saving || this.data.phase !== 'registered') return;
    if (this.data.uploading) return this.fail('请等待附件上传完成');
    let form;
    try {
      const closeOnly = outcome === 'closed' && !row.draft?.fields.some(field => !blank(field.value));
      form = batchPayload(closeOnly ? { fields: [], files: row.draft?.files || [] } : row.draft);
    }
    catch (error) { return this.fail(error.message); }
    const reason = (row.reason || '').trim();
    if (outcome !== 'passed' && !reason) return this.fail('请填写不合格或关单原因');
    const token = this.snapshotToken;
    this.setData({ saving: true, error: '' });
    try {
      const result = await api.inspectReceipt(row.receiptBatchId, row.version, outcome, reason, form);
      if (token !== this.snapshotToken || this.unloaded) return;
      this.setData({ receiptBatches: this.data.receiptBatches.map(item => item.receiptBatchId === row.receiptBatchId
        ? inspectionState({ ...batchDisplay({ ...item, draft: batchDraft(this.templates?.get(row.id)?.inspectionForm), version: result.version, outcome,
          batchLabel: receiptLabel(item.state || 'pending', outcome), finished: outcome === 'closed', reason: '' }, this.data), inboundReady: false, inboundIssue: '' }) : item) });
      await this.refreshInboundReadiness();
    } catch (error) {
      if (token === this.snapshotToken && !this.unloaded) this.fail(error.message || '请重新打开批次核对质检结果');
    } finally { if (!this.unloaded) this.setData({ saving: false }); }
  },
  retryInboundReadiness() { return this.refreshInboundReadiness(true); },
  async refreshInboundReadiness(force = false) {
    const token = this.snapshotToken;
    const rows = this.data.receiptBatches.filter(row => !row.finished && row.outcome !== 'closed' && (force || (!row.inboundReady && !row.inboundIssue)));
    const samples = [...new Set(rows.map(row => row.id))];
    if (!this.data.canConfirm || !samples.length) return;
    const revision = this.inboundReadinessRevision = (this.inboundReadinessRevision || 0) + 1;
    this.setData({ receiptBatches: this.data.receiptBatches.map(row =>
      rows.some(item => item.receiptBatchId === row.receiptBatchId)
        ? { ...row, inboundReady: false, inboundIssue: '' } : row) });
    const results = await Promise.all(samples.map(async id => {
      try {
        if (this.data.independent) return [id, { missing: [], issue: categoryIssue(this.samples.get(id)) }];
        const view = api.callAction ? await require('../../services/dossier').read(id) : null;
        if (view?.enabled) { this.setData({ independent: true }); return [id, { missing: [], issue: '' }]; }
        const missing = await api.inboundPreview(id);
        return [id, { missing, issue: missing.length ? '入库前请补齐' + missing.join('、') : '' }];
      } catch { return [id, { missing: [], issue: '入库资料读取失败，请刷新重试' }]; }
    }));
    if (this.unloaded || token !== this.snapshotToken || revision !== this.inboundReadinessRevision || this.data.phase !== 'registered') return;
    const readiness = new Map(results);
    this.setData({ receiptBatches: this.data.receiptBatches.map(row => {
      const original = rows.find(item => item.receiptBatchId === row.receiptBatchId && item.version === row.version);
      if (!original || row.finished) return row;
      const result = readiness.get(row.id) || { missing: [], issue: '入库资料读取失败，请刷新重试' };
      return batchDisplay({ ...row, missingFields: result.missing, inboundIssue: result.issue }, this.data);
    }) });
  },
  async confirmInbound(event) {
    const row = this.data.receiptBatches[event.currentTarget.dataset.index];
    if (!row || row.finished || !this.data.allowed || !this.data.canConfirm || this.data.saving || this.data.phase !== 'registered') return;
    if (row.outcome === 'closed') return this.fail('本批已关单');
    if (!row.independent && row.reviewStatus !== 'approved' && !(row.reviewStatus === 'pending' && this.data.canApprove))
      return this.fail('首次入库请联系管理员审核');
    const token = this.snapshotToken;
    this.setData({ saving: true, error: '' });
    try {
      if (row.independent) {
        const issue = categoryIssue(this.samples.get(row.id));
        if (issue) return this.fail(issue);
      }
      const missing = row.independent ? [] : await api.inboundPreview(row.id);
      if (this.unloaded || token !== this.snapshotToken || !this.data.allowed) return;
      const current = batchDisplay({ ...row, missingFields: missing,
        inboundIssue: missing.length ? '入库前请补齐' + missing.join('、') : '' }, this.data);
      this.setData({ receiptBatches: this.data.receiptBatches.map(item => item.receiptBatchId === row.receiptBatchId ? current : item) });
      if (current.outstandingMissingFields.length) return this.fail((row.name || row.id) + '：' + current.inboundIssue);
      if (!current.independent && current.outcome !== 'passed') return this.fail('请先完成质检并确认合格');
      const issue = dateIssue(current);
      if (issue) return this.fail(issue);
      await this.writeConfirmation({ commandId: this.data.pending?.commandId || this.carryId(), row: current });
    } catch (error) {
      if (!this.unloaded && token === this.snapshotToken) this.setData({ error: error.message || '确认入库失败' });
    } finally { if (!this.unloaded) this.setData({ saving: false }); }
  },
  async writeConfirmation(pending) {
    this.confirmationPending = pending;
    this.setData({ hasConfirmationPending: true, error: '' });
    try {
      const result = await api.confirmReceipts([pending.row], pending.commandId);
      if (this.unloaded || this.confirmationPending !== pending) return;
      if (!result[0]) throw new Error('入库结果尚未确认，请重新核实');
      await this.applyConfirmation(pending, result[0]);
    } catch (error) {
      if (!this.unloaded && this.confirmationPending === pending) await this.recoverConfirmation(error, pending);
    }
  },
  async hydrateResult(row, result) {
    const base = { ...row, ...result, id: row.id, receiptBatchId: row.receiptBatchId,
      quantity: result.quantity ?? row.quantity, state: 'confirmed' };
    if (typeof api.getSample !== 'function') return base;
    const { sample, receipts } = await api.getSample(row.id);
    const receipt = receipts.find(item => item.id === row.receiptBatchId);
    if (receipt?.state !== 'confirmed') throw new Error('入库结果尚未回读，请重新核实');
    this.samples.set(sample.id, sample);
    return {
      ...base, state: receipt.state, version: receipt.version, quantity: Number(receipt.quantity),
      receivedAt: receipt.receivedAt || base.receivedAt || '', shelfId: receipt.shelfId || base.shelfId,
      shelfName: receipt.shelfName || base.shelfName, stockQuantity: sample.stockQuantity,
      remainingQuantity: sample.remainingQuantity,
    };
  },
  async applyConfirmation(pending, result, hydrated = false) {
    const confirmed = hydrated ? result : await this.hydrateResult(pending.row, result);
    if (this.unloaded || this.confirmationPending !== pending) return;
    const updated = this.data.receiptBatches.map(item => item.receiptBatchId === pending.row.receiptBatchId
      ? { ...item, ...confirmed, finished: true, confirmed, verificationPending: false,
        resultStatus: 'confirmed', resultLabel: '已入库', resultTone: 'success', batchLabel: receiptLabel('confirmed') } : item);
    this.confirmationPending = null;
    if (updated.every(item => item.finished)) this.complete(updated.filter(item => item.confirmed).map(item => item.confirmed));
    else this.setData({ phase: 'registered', receiptBatches: updated, notice: '', error: '', hasConfirmationPending: false, canEditUnknown: false });
  },
  async recoverConfirmation(error, pending) {
    const code = error?.code;
    if (NOT_LANDED.has(code)) {
      this.confirmationPending = null;
      this.guardUnload(false);
      this.setData({ phase: 'registered', error: error.message || '操作未完成', hasConfirmationPending: false });
      return;
    }
    if (code === errorCode.receiptConflict) {
      this.writeLock = 'conflict';
      this.conflictSeen = true;
    }
    this.verifyToken += 1;
    this.guardUnload(true);
    this.setData({
      phase: 'unverified', error: '', notice: '本次入库结果未确认，正在按原操作编号核实',
      resultTitle: '入库结果待核实', resultSubtitle: '网络异常不代表未入库，请先核实原批次', resultTone: 'warning',
      canEditUnknown: false, hasConfirmationPending: true,
      receiptBatches: this.data.receiptBatches.map(row => row.receiptBatchId === pending.row.receiptBatchId
        ? { ...row, verificationPending: true, resultStatus: 'unverified', resultLabel: '待核实', resultTone: 'warning',
          resultMeta: '实收 ' + row.quantity + ' 件 · 确认入库结果待核实' } : row),
    });
    await this.reconcileConfirmation();
  },
  async reconcileConfirmation() {
    const pending = this.confirmationPending;
    if (!pending) return;
    this.verifyToken += 1;
    const token = this.verifyToken;
    let reply;
    try {
      if (typeof api.call !== 'function') throw new Error('结果核实暂不可用');
      reply = await api.call('operations/' + encodeURIComponent(pending.commandId + ':' + pending.row.id + ':confirm'));
    } catch {
      reply = null;
    }
    if (this.unloaded || this.verifyToken !== token || this.confirmationPending !== pending) return;
    if (!reply) {
      this.setData({ notice: '暂时无法核实本次入库，可稍后点击「重新核实」' });
      return;
    }
    if (reply.status === 'found') {
      try {
        const confirmed = await this.hydrateResult(pending.row, reply.result || {});
        if (this.unloaded || this.verifyToken !== token || this.confirmationPending !== pending) return;
        if (this.conflictSeen) this.setData({ conflictMessage: '原提交已入库，本次修改未生效' });
        await this.applyConfirmation(pending, confirmed, true);
      } catch {
        if (!this.unloaded && this.verifyToken === token) this.setData({ notice: '已查到入库操作，库存结果暂未回读，请重新核实' });
      }
      return;
    }
    if (reply.status !== 'absent' || this.writeLock) {
      this.writeLock = this.writeLock || 'inconsistent';
      this.setData({ phase: 'inconsistent', resultTitle: '结果需要人工核实', resultTone: 'error',
        notice: '原操作记录与批次状态不一致，请联系管理员核实；本页不再重复写入' });
      return;
    }
    this.setData({ notice: '未查到本次入库记录，可重试原内容（仍使用同一操作编号），或稍后重新核实' });
  },
  // 完成态只描述服务端结果：冲突恢复时落账的是原提交，用被驳回的本地编辑判断待收会误报
  complete(result) {
    // 完成态由一次核实/写入落定，重复回包不再叠加，也不改写已完成的显示
    if (this.data.phase === 'done') return;
    const rows = Array.isArray(result) ? result : [];
    const receiptBatches = completedRows(rows, this.data.receiptBatches, this.samples);
    const partial = receiptBatches.some(row => Number(row.remainingQuantity) > 0);
    this.verifyToken += 1;
    this.guardUnload(false);
    this.commandId = '';
    this.writeLock = '';
    this.conflictSeen = false;
    this.confirmationPending = null;
    wx.setNavigationBarTitle?.({ title: '收样结果' });
    this.setData({ phase: 'done', receiptBatches, receivedCount: receiptBatches.length, partial, pending: null, dialogVisible: false,
      resultTitle: receiptBatches.length ? '本批操作完成' : '批次已关闭',
      resultSubtitle: partial ? '仍有样品待收，可返回待办继续处理' : '以下数量与状态已由服务端确认',
      resultTone: 'success', notice: '', error: '', canEditUnknown: false, hasConfirmationPending: false });
  },
  verificationRows(pending) {
    return pendingVerificationRows(pending, this.data.receiptBatches);
  },
  async recover(error) {
    const code = error && error.code;
    if (code === errorCode.receiptConflict) {
      // 这里才是「确实发生了同号冲突」：写入锁与「修改未生效」的提示都只由它置位，并跨核实保持
      this.writeLock = 'conflict';
      this.conflictSeen = true;
      this.setData({ phase: 'conflict', notice: '该操作编号已被另一份内容占用，正在核对原结果',
        receiptBatches: this.verificationRows(this.data.pending), resultTitle: '收样结果待核实',
        resultSubtitle: '正在核对原操作，不会新建另一批', resultTone: 'warning', canEditUnknown: false });
      await this.reconcile();
      return;
    }
    if (NOT_LANDED.has(code)) {
      const message = (error && error.message) || '操作未完成';
      this.guardUnload(false);
      this.setData({ phase: 'edit', error: message });
      toast(message);
      return;
    }
    // 网络中断、UNAVAILABLE 等：结果未知，只做只读核实，绝不自动再写一笔
    this.setData({ phase: 'unverified', notice: '本次提交结果未确认，正在按操作编号核实',
      receiptBatches: this.verificationRows(this.data.pending), resultTitle: '收样结果待核实',
      resultSubtitle: '网络异常不代表登记失败，请先核实原操作', resultTone: 'warning',
      canEditUnknown: true, hasConfirmationPending: false });
    this.guardUnload(true);
    await this.reconcile();
  },
  // absent 只表示查询时点没有记录，在途请求仍可能落账：编号与冻结内容都保留。
  // 每个核实请求都带一个序列号；完成、换操作或退出页面后，旧的成功与失败回包一律丢弃
  async reconcile() {
    const pending = this.data.pending;
    if (!pending) return;
    this.verifyToken += 1;
    const token = this.verifyToken;
    const commandId = pending.commandId;
    const check = await api.receiptResult(commandId, pending.rows).catch(() => null);
    if (this.unloaded || this.verifyToken !== token || !this.data.pending || this.data.pending.commandId !== commandId) return;
    if (!check) { this.setData({ notice: '暂时无法核实本次收货，可稍后点击「重新核实」' }); return; }
    if (check.status === 'found') {
      // 只有真发生过同号冲突时，查到原结果才说明本次修改没有生效
      if (this.conflictSeen) this.setData({ conflictMessage: '原提交已落账，本次修改未生效' });
      if (check.phase === 'done') {
        try {
          const results = await Promise.all(check.result.map(row => this.hydrateResult(row, row)));
          if (this.unloaded || this.verifyToken !== token) return;
          this.complete(results);
        } catch {
          if (!this.unloaded && this.verifyToken === token) this.setData({ notice: '已查到入库操作，库存结果暂未回读，请重新核实' });
        }
      } else this.registered(check.result);
      return;
    }
    // 收货痕迹存在却没有原结果时服务端无法按编号重放，同号再写一次就是重复入账：只留只读核实
    if (check.status === 'inconsistent') {
      // 只锁同号写入，不据此声称修改失败：这与同号冲突是两件事
      this.writeLock = this.writeLock || 'inconsistent';
      this.setData({ phase: 'inconsistent', notice: '该操作编号已有收货记录但缺少原结果，请联系管理员核实；本页不再重复写入',
        resultTitle: '结果需要人工核实', resultSubtitle: '请保留原操作编号，不要重复提交', resultTone: 'error', canEditUnknown: false });
      this.guardUnload(true);
      return;
    }
    // 锁态按来源判断，不按当前相位反推：absent 不是解除同号冲突锁的依据，否则下一次就能用同号再写一笔
    if (this.writeLock) {
      // 文案同样按来源分流：没收到过同号冲突时不能称「编号冲突」，否则普通结果未知会被误报成冲突
      const conflicting = this.writeLock === 'conflict';
      this.setData({ phase: 'inconsistent', notice: conflicting
        ? '编号冲突但查不到收货记录，数据不一致，请联系管理员核实；本页不再重复写入'
        : '该操作编号的记录需人工核实，数据不一致，请勿重复提交；本页不再重复写入',
        resultTitle: '结果需要人工核实', resultSubtitle: '请保留原操作编号，不要重复提交', resultTone: 'error', canEditUnknown: false });
      this.guardUnload(true);
      return;
    }
    // absent 仍保持待核实；重试只能复用原编号和冻结内容，不能显示成登记成功。
    this.setData({ phase: 'unverified', notice: '未查到本次收货记录，可重试原内容，或修改后重试（仍使用同一操作编号）',
      resultTitle: '收样结果待核实', resultSubtitle: '当前没有服务端成功记录，请核实后再操作', resultTone: 'warning', canEditUnknown: true });
    this.guardUnload(true);
    toast('未查到本次收货记录，请确认后重试');
  },
  guardUnload(on) {
    if (on && wx.enableAlertBeforeUnload) wx.enableAlertBeforeUnload({ message: '本次收货结果尚未确认，确定离开？' });
    if (!on && wx.disableAlertBeforeUnload) wx.disableAlertBeforeUnload();
  },
  // 重试与改稿只在可重试的待核实态开放；核实到不一致后同号写入可能重复入账
  retryOriginal() {
    if (this.data.saving || this.data.phase !== 'unverified') return;
    if (this.confirmationPending) {
      const pending = this.confirmationPending;
      this.verifyToken += 1;
      this.setData({ phase: 'registered', saving: true, conflictMessage: '', notice: '' });
      return this.writeConfirmation(pending).finally(() => {
        if (!this.unloaded) this.setData({ saving: false });
      });
    }
    if (!this.data.pending) return;
    // 换操作边界：先前在途的核实回包不得再改写这次重试
    this.verifyToken += 1;
    this.setData({ phase: 'pending', conflictMessage: '' });
    return this.write();
  },
  editAfterUnknown() {
    if (this.data.saving || this.data.phase !== 'unverified' || this.confirmationPending) return;
    this.verifyToken += 1;
    this.setData({ phase: 'edit', notice: '', conflictMessage: '' });
    this.guardUnload(false);
  },
  // 重复核实由序列号收敛：后发起的核实使先前在途的核实失效，不需要额外的按钮禁用态
  verifyAgain() {
    if (this.data.saving) return;
    return this.confirmationPending ? this.reconcileConfirmation() : this.reconcile();
  },
  goBack: backToList,
  toWorkbench() { wx.reLaunch({ url: '/pages/samples/index?tab=todo' }); },
}));
