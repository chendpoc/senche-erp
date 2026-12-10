const { deliveryMode, sampleStatus } = require('../../miniprogram_npm/@senche/constants/sample-status');
const api = require('../../services/warehouse-api');
const { toast, confirm, backToList } = require('../../services/page-utils');
const { catalogOptions } = require('../../services/page-utils');
const defaults = () => ({ deliveryMode: deliveryMode.courier, typeId: '', name: '', brand: '', category: [], spec: '', quantity: '1', supplier: '', cost: '', contact: '', description: '', sellingPoints: '', factoryEndorsement: '', capacity: '', carrier: '顺丰速运', trackingNo: '', images: [], qualifications: [] });
const { choose, guardPage, PHOTO_KINDS, photoSections, previewPhotoGroup, openSheetDocument, isAdmissionDenied } = require('../../services/page-utils');
// 显式新建用独立选项，与「未选」和「选用已有档案」互斥
const maySeePrivate = user => user?.role === 'admin' && user.sensitiveView === true;
const isBuyer = user => user?.role === 'buyer' || user?.role === 'internalBuyer';
function canReplay(slot, user) {
  if (slot.sensitiveHidden) return false;
  if (maySeePrivate(user)) return true;
  const { cost, contact, sheetChange } = slot.fields;
  if ([cost, contact].some(value => value != null && value !== '')) return false;
  if (!sheetChange) return true;
  return isBuyer(user) && slot.submittedAsBuyer === true && sheetChange.op === 'replace' &&
    sheetChange.visibility === 'admin' && Boolean(sheetChange.fileId && sheetChange.ticket);
}
function renderPending(slot) {
  if (!slot) return null;
  return { draftTypeId: slot.draftTypeId || '', requestId: slot.requestId, scope: slot.scope, verifiable: slot.verifiable };
}
function blankPrivate(form) {
  const safe = { ...form };
  delete safe.cost; delete safe.contact; delete safe.sheet; delete safe.sheetChange;
  safe.sensitiveVisible = false;
  return safe;
}
const NEW_TYPE = '__new__';
const PLACEHOLDER = '请选择已有规格档案或新建';
const OTHER_SCOPE_HINT = '本机存在其他账号或工作区的待核实寄样提交。切换回原账号并联网后才能核对；本次不会代其提交、重试或结束。';
const EDIT_PENDING_HINT = '本机存在待核实的寄样提交，属于「新增样品」流程。本页保存不会核实、重放或清理该原编号，请到「新增样品」页处理。';
const newRequestId = () => 'create-' + Date.now() + '-' + Math.random().toString(36).slice(2);
const CREATE_PROTOCOL = 2;
const SCOPE_CHANGED = '当前账号、工作区或服务版本已变化，请退出并重新进入本页后再操作';
const PAUSE_HINT = '建档已暂停，请联系管理员后再提交；原编号仍可核实或结束';
const BUSY_HINT = '上一个操作仍在进行，请稍候';

// 页面打开时确认的归属是固定的：工作区、成员与已验证账号一次写下，之后任何动作都只对这一轮有效
function sameScope(a, b) {
  return Boolean(a && b && a.id === b.id && a.memberId === b.memberId && a.accountId === b.accountId);
}
// 回包也要带同一轮归属与兼容协议：缺回显、范围不同或协议过低都当无法核实，不清槽也不换号
function echoScope(page, data) {
  return Boolean(data && data.scope && sameScope(data.scope, page.data.workspace) &&
    Number(data.createProtocol) >= CREATE_PROTOCOL);
}
const INVALID_REPLY = '服务端回包无法核对，请按原编号核实';
const UNLOADED_REPLY = '本页已退出，回包不再落地';
// 等待回包或快照期间页面可能已退出：此后不再写本机槽、不再发请求，也不再导航
const UNLOADED_STOP = '本页已退出，本次操作不再继续';
const hasSampleId = (id) => typeof id === 'string' && id.length > 0;
// 保存成功的批次本体须有已知业务状态：与只读核实的 pending 区分，其余状态一律不算落地
const SAVED_STATUSES = [sampleStatus.pending, sampleStatus.transit, sampleStatus.stored, sampleStatus.onsite];
// 回包终态按动作限定形状：committed 必须带可用样品编号，needsReview 只能由保存类回包给出
// kind 区分三类回包：save（正式保存、冻结重放）其余状态是寄样本体；read（核实、结束本机记录）只认三种状态；
// preflight（预核）只有明确的「无候选」回包才算通过，未知状态不得被当成通过
function readTerminal(data, kind) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const id = hasSampleId(data.id) ? data.id : '';
  if (data.status === 'committed') {
    // 缺编号或编号不是字符串都不算登记成功：否则会跳到一个不存在的样品
    return id ? { status: 'committed', id, canOpen: data.canOpen !== false } : null;
  }
  // 封存与登记互斥：同一条回包既写封存又给样品编号时按无法核对处理，原号保持冻结等人工核对
  if (data.status === 'rejectedFinal') return id ? null : { status: 'rejectedFinal' };
  if (data.status === 'needsReview') {
    if (kind === 'read') return null;
    return { status: 'needsReview', candidates: Array.isArray(data.candidates) ? data.candidates : [], reviewToken: typeof data.reviewToken === 'string' ? data.reviewToken : '' };
  }
  if (kind === 'read') {
    // 待核实回包不得带样品编号：带了就说明两套终态混在一起，无法据此判断原号是否已登记
    if (data.status !== 'pending' || id) return null;
    return { status: 'pending', reason: typeof data.reason === 'string' ? data.reason : '', code: typeof data.code === 'string' ? data.code : '' };
  }
  if (kind === 'preflight') {
    return data.status === 'pending' && Array.isArray(data.candidates) && !data.candidates.length && !id
      ? { status: 'clear' }
      : null;
  }
  if (kind === 'save') {
    // 白名单：保存成功的批次本体必须带样品编号；未知状态保持原号冻结，等人工核对
    return SAVED_STATUSES.includes(data.status) && id ? { status: 'committed', id, canOpen: true } : null;
  }
  return null;
}

// 页面有效性：一经归属变化作废或已退出，就不再落地回包、清槽或跳转
function pageAlive(page) {
  return Boolean(page) && !page.data.stale && !page.unloaded;
}

async function waitForNativePicker(page) {
  if (page.formHidden && !page.unloaded) await new Promise(done => { page.fileWaitingForShow = done; });
  if (page.accessCheck) await page.accessCheck;
}
// 已退出页面的反馈静默收敛：不在已被替换的页面上弹提示，也不把错误写回去
function pageToast(page, message) {
  if (!page.unloaded) toast(message);
}
function pageError(page, message) {
  if (page.unloaded) return;
  page.setData({ error: message });
  toast(message);
}
function rememberFailure(page, stage, error) {
  if (page.unloaded) return;
  const { at = new Date().toISOString(), action, sourceSha, origin, kind, errCode, requestId } = error?.diagnostic || {};
  page.setData({ failureDiagnostic: JSON.stringify({ stage, at, action, sourceSha, origin, kind, errCode, requestId }) });
}

// 每次发出前捕获这一轮的原号与页面归属：回包的消费与清槽都只对这一轮成立
function captureRound(page) {
  const pending = page.data.pending;
  return { scope: page.data.workspace, requestId: pending ? pending.requestId : (page.data.requestId || '') };
}
// 页面仍停在发出时那一轮：未作废、未退出、归属未变、本机待核实原号还是这一条
function sameRound(page, round) {
  if (!round || !pageAlive(page)) return false;
  if (!sameScope(page.data.workspace, round.scope)) return false;
  const pending = page.data.pending;
  return (pending ? pending.requestId : (page.data.requestId || '')) === round.requestId;
}

// Preserve the rest of the draft across navigation. Never alter frozen fields of an
// unresolved submission even if its category changes later.
function updateDraftCategory(page, state) {
  const id = page.data.form.categoryId;
  if (!id || page.data.pending || !Array.isArray(state.categoryNodes)) return '';
  const selected = state.categoryNodes.find(node => node.id === id);
  if (!selected) {
    const message = '原分类已删除，请重新选择分类';
    page.setData({ 'form.categoryId': '', 'form.category': [], categoryLabel: '', error: message });
    return message;
  }
  const label = selected.path.join(' / ');
  if (label !== page.data.categoryLabel) page.setData({ 'form.category': selected.path, categoryLabel: label });
  return '';
}

// 逐动作确认：每次发送与落地前重取快照。范围变化后整页作废并要求重进，不把新范围写回旧页面
async function confirmScope(page, options = {}) {
  const confirmed = page.data.workspace;
  if (!confirmed) return SCOPE_CHANGED;
  // 页面一经归属变化作废就保持作废：切回原账号也不恢复操作，必须退出重进
  if (page.data.stale) return SCOPE_CHANGED;
  let state;
  try {
    state = await api.getSnapshot();
  } catch (error) {
    if (page.unloaded) return UNLOADED_STOP;
    rememberFailure(page, options.writing ? 'before-write' : 'verify-scope', error);
    return options.writing ? '提交前无法核对当前账号，请重试' : '无法确认当前账号范围，请重试';
  }
  if (page.unloaded) return UNLOADED_STOP;
  if (!sameScope(state.workspace, confirmed) || !(Number(state.createProtocol) >= CREATE_PROTOCOL)) {
    page.setData({ stale: true });
    return SCOPE_CHANGED;
  }
  // 停写只挡写入：核实与结束原号必须在停写期间照常可用，否则窗口内无法收敛
  options.onConfirmed?.(state.user);
  const paused = Boolean(state.createPaused);
  if (paused !== page.data.createPaused) page.setData({ createPaused: paused });
  if (paused && options.writing) return PAUSE_HINT;
  return options.writing ? updateDraftCategory(page, state) : '';
}

// 回包消费的唯一前置：回显本轮归属与兼容协议，消费时当前归属仍未变化，页面仍停在发出那一轮，终态形状可核对
// 任一不成立都保持本机槽冻结、不清槽也不换号：回包可能来自已经失效或已被另一条原号取代的那一轮
async function acceptReply(page, data, kind, round) {
  // 页面已退出：回包不再落地，也不在别的页面上弹提示；本机槽原样保留，重进后仍能按原号取回
  if (page.unloaded) return { message: UNLOADED_REPLY };
  // 页面已经作废：在途回包不得把已失效的一轮写回来
  if (page.data.stale) return { message: SCOPE_CHANGED };
  if (!echoScope(page, data)) {
    page.setData({ stale: true });
    return { message: '服务端回包与当前范围不一致，请按原编号核实后再操作' };
  }
  const blocked = await confirmScope(page);
  if (blocked) return { message: blocked };
  if (!sameRound(page, round)) return { message: '服务端回包不属于当前这一轮，请按原编号核实后再操作' };
  const terminal = readTerminal(data, kind);
  if (!terminal) {
    page.setData({ stale: true });
    return { message: INVALID_REPLY };
  }
  return { terminal };
}

// 以下流程写在模块作用域：页面方法只做入口，内部步骤不经过 guardPage，错误按调用链上抛
// 同页动作串行化：核实、结束本机记录、预核与发送会分多轮等待回包，期间不接收第二个入口动作
// 页面已作废时连核实与结束都不恢复，必须退出重进，避免旧页面替新账号操作
async function runAction(page, action) {
  // 页面已退出：不再发起任何动作，也不在别的页面上弹提示
  if (page.unloaded) return;
  if (page.busy) { toast(BUSY_HINT); return; }
  if (page.data.stale) { page.setData({ error: SCOPE_CHANGED }); toast(SCOPE_CHANGED); return; }
  page.busy = true;
  try { await action(); } finally { page.busy = false; }
}
// 回包被拒的统一出口：页面已退出就静默丢弃，否则提示原因；两种情况都不动本机槽
function refuseReply(page, reply) {
  if (!page.unloaded) toast(reply.message);
  return reply;
}
// 服务端明确回「范围不符」等于本轮归属已失效：五条路径一致作废整页，切回原账号也不恢复操作
function noteFailure(page, error, fallback) {
  // 已退出的页面不再写状态：作废与否只对还活着的页面有意义
  if (error && error.code === 'SCOPE' && !page.unloaded) page.setData({ stale: true });
  return (error && error.message) || fallback;
}
function showSaveFailure(page, error, creating) {
  rememberFailure(page, 'save', error);
  const unconfirmed = creating ? '样品保存结果未确认，请先核实原编号' : '修改保存结果未确认，请重新查看样品';
  const detail = noteFailure(page, error, unconfirmed);
  const rejected = error?.diagnostic?.origin === 'business' && error.code && error.code !== 'UNAVAILABLE';
  pageError(page, rejected ? '样品保存失败。' + detail : unconfirmed);
}
// 清理只按槽自己记录的固定范围：账号切换后不得用当前范围清掉原账号的槽
// 并且只清发出那一轮捕获的原号：迟到的回包不得清掉此后另一笔待核实提交
function finishPending(page, round) {
  if (!sameRound(page, round)) return false;
  const pending = page.data.pending;
  page.setData({ pending: null, requestId: '', reviewToken: '' });
  if (!pending) return true;
  try {
    if (typeof api.clearPendingCreate === 'function') api.clearPendingCreate(pending.scope, pending.requestId);
  } catch { pageToast(page, '样品已登记，本机原号未能清理'); }
  return true;
}

async function openSaved(page, id, wasNew, draftTypeId = page.data.draftTypeId) {
  // 页面已退出就不再跳转：迟到的回包不得把用户带到别处
  if (!pageAlive(page)) return;
  // 跳转只认可用编号：回包缺编号时留在原页，不带 id=undefined 进详情
  if (!hasSampleId(id)) { pageToast(page, '服务端回包缺少样品编号，请按原编号核实'); return; }
  if (wasNew) {
    try { await api.clearDraft({ ...page.data, draftTypeId }); }
    catch (error) {
      if (!pageAlive(page)) return;
      // 只有已核对同一归属后的本机删除失败，才可继续打开新样品。
      if (error?.code !== 'DRAFT_STORAGE') {
        page.setData({ stale: true });
        page.dirty = false;
        wx.disableAlertBeforeUnload();
        pageError(page, '样品已保存，当前账号或工作区无法核实，请重新进入样品库查看');
        return;
      }
      pageToast(page, '样品已保存，旧草稿未能清理');
    }
    // 草稿清理自身又是一次异步等待：这段等待里用户可能已返回，导航前必须重新判定页面
    if (!pageAlive(page)) return;
  }
  page.setData({ id });
  page.dirty = false; wx.disableAlertBeforeUnload();
  wx.redirectTo({ url: `/pages/sample-detail/index?id=${encodeURIComponent(id)}&saved=${wasNew ? 'created' : '1'}` });
}

// 建档已登记：先清本机槽再打开原寄样；当前不可见时保留原号事实并要求人工核对
async function landCommitted(page, terminal, round) {
  // 页面已退出就既不清槽也不跳转：重进后按原编号仍能取回这笔已登记的寄样
  if (!pageAlive(page)) return;
  // 只清发出这一轮的原号：页面已换到另一笔待核实提交时不动它，也不把用户带走
  const draftTypeId = page.data.pending?.draftTypeId ?? page.data.draftTypeId;
  if (!finishPending(page, round)) { pageToast(page, '原寄样已登记，但本机记录已变化，请按原编号核对'); return; }
  if (!terminal.canOpen) {
    await confirm('原寄样已登记', '原寄样已登记但当前不可见，请联系样品间核对', '知道了');
    return;
  }
  await openSaved(page, terminal.id, true, draftTypeId);
}

// 原号只读核实：先验槽形状与归属，再按服务端终态处理；一次零写入回包不足以证明旧调用已终止
async function resolvePending(page) {
  const pending = page.data.pending;
  if (!pending) return false;
  if (!pending.verifiable) {
    // 旧协议或缺原参数的槽无法安全重放：转人工核对，不当成已拒绝直接重建
    await confirm('原提交无法核实', '本机记录的原编号、协议、范围或冻结参数不完整。请保留原编号并联系样品间核对，本次不要重复提交', '知道了');
    return true;
  }
  if (typeof api.getCreateRequestResult !== 'function') {
    await confirm('统一服务尚未升级', '当前服务不支持按原编号核实。请暂停建档并联系管理员，原编号与本机记录都会保留', '知道了');
    return true;
  }
  const blocked = await confirmScope(page);
  if (blocked) { pageError(page, blocked); return true; }
  // 发出前捕获本轮：这条回包只对发出时的那条原号有效
  const round = captureRound(page);
  let result;
  try { result = await api.getCreateRequestResult(pending.requestId, page.data.workspace); }
  catch (error) { pageToast(page, noteFailure(page, error, '原编号核查未完成，请稍后重试')); return true; }
  const accepted = await acceptReply(page, result, 'read', round);
  if (!accepted.terminal) { refuseReply(page, accepted); return true; }
  const terminal = accepted.terminal;
  if (terminal.status === 'committed') { await landCommitted(page, terminal, round); return true; }
  if (terminal.status === 'rejectedFinal') {
    // 原号已封存：只能换新编号，且必须在下一步重新生成
    if (!finishPending(page, round)) { pageToast(page, '原编号已结束，但本机记录已变化，请按原编号核对'); return true; }
    pageToast(page, '上次提交已结束，可重新填写');
    return false;
  }
  if (terminal.reason === 'unverifiable') {
    await confirm('原提交无法核实', '请保留原编号并联系样品间处理，本次不要重复提交', '知道了');
    return true;
  }
  // 服务端确认该原号仍无终态：已发出的原号只能原样重放，或经确认后结束本机记录再改稿
  const picked = await choose('上次寄样提交仍待核实', [
    { label: '原内容重新提交', replay: true },
    { label: '结束原提交并改稿', seal: true },
    { label: '稍后处理', later: true },
  ]);
  if (!picked || picked.later) return true;
  return picked.replay ? replayPending(page) : sealPending(page);
}

// 重放只能沿用冻结参数：冻结内容与候选确认都不重新拼装
async function replayPending(page) {
  const pending = page.data.pending;
  if (!pending || typeof api.saveSample !== 'function') return true;
  const round = captureRound(page);
  let user;
  const blocked = await confirmScope(page, { writing: true, onConfirmed: current => { user = current; } });
  if (blocked === UNLOADED_STOP) return true;
  if (blocked) { pageError(page, blocked); return true; }
  if (page.formHidden || !page.data.pending || !sameRound(page, round)) return true;
  const frozen = api.readPendingCreate(round.scope);
  if (!frozen?.verifiable || frozen.requestId !== round.requestId) { pageToast(page, '本机原编号已变化，请重新进入后核对'); return true; }
  if (!canReplay(frozen, user)) { pageToast(page, '原提交含当前不可查看的字段，请核实结果或结束原号'); return true; }
  let saved;
  try {
    saved = await api.saveSample(frozen.fields, '', pending.requestId, { intent: frozen.intent, review: frozen.review, scope: page.data.workspace });
  } catch (error) {
    showSaveFailure(page, error, true);
    return true;
  }
  const accepted = await acceptReply(page, saved, 'save', round);
  if (!accepted.terminal) { pageError(page, '样品保存结果未确认。' + accepted.message); return true; }
  const terminal = accepted.terminal;
  if (terminal.status === 'needsReview') {
    // 同名档案已变化：原号冻结的内容不能再重新核定，也就不能借重放新建同名档案
    await recheckFrozen(page, terminal);
    return true;
  }
  if (terminal.status === 'rejectedFinal') {
    if (!finishPending(page, round)) { pageToast(page, '原编号已结束，但本机记录已变化，请按原编号核对'); return true; }
    pageToast(page, '原提交已结束，可重新填写');
    return true;
  }
  await landCommitted(page, terminal, round);
  return true;
}

// 冻结重放不改内容：候选集合变了就不能再按原号重放，只能结束原提交后改稿
async function recheckFrozen(page, result) {
  const rows = Array.isArray(result.candidates) ? result.candidates : [];
  const lines = rows.length
    ? rows.map((row) => `${row.name} · ${row.spec || '规格未登记'} · ${row.code} · 可用 ${row.availableQuantity} 件${row.selectable ? '（可选）' : '（已归档或不可选）'}`).join('\n')
    : '同名档案已不存在或已不可选。';
  await confirm('同名档案已变化', `${lines}\n\n该编号已发出且结果未知，不能重新核定新建内容。请结束原提交后再改稿。`, '知道了');
  const picked = await choose('原编号不能再按原内容提交', [
    { label: '结束原提交并改稿', seal: true },
    { label: '稍后处理', later: true },
  ]);
  if (!picked || picked.later) return;
  await sealPending(page);
}

async function sealPending(page) {
  const pending = page.data.pending;
  if (!pending || typeof api.sealCreateRequest !== 'function') return true;
  if (!pending.verifiable) {
    await confirm('原提交无法核实', '本机记录的原编号、协议、范围或冻结参数不完整。请保留原编号并联系样品间核对，本次不要重复提交', '知道了');
    return true;
  }
  const sure = await confirm('结束原提交', '仅在确认原寄样尚未登记时使用。结束后可用新编号重新填写。', '结束原提交');
  if (!sure) return true;
  const blocked = await confirmScope(page);
  if (blocked) { pageError(page, blocked); return true; }
  const round = captureRound(page);
  try {
    const existing = await api.getCreateRequestResult(pending.requestId, page.data.workspace);
    if (existing.status === 'committed') {
      const accepted = await acceptReply(page, existing, 'read', round);
      if (!accepted.terminal) { refuseReply(page, accepted); return true; }
      await landCommitted(page, accepted.terminal, round);
      return true;
    }
    const result = await api.sealCreateRequest(pending.requestId, page.data.workspace);
    if (result.status !== 'cleared' || !echoScope(page, result) || !sameRound(page, round)) {
      pageToast(page, '本机原编号已变化，请重新进入后核对');
      return true;
    }
    if (!finishPending(page, round)) { pageToast(page, '本机记录已变化，请按原编号核对'); return true; }
    pageToast(page, '已清除本机待处理记录，可重新填写');
    return false;
  } catch (error) {
    pageToast(page, noteFailure(page, error, '原提交未结束')); return true;
  }
}

// 候选只作可见范围内的核对提示；确认后才带上服务端签发的快照继续新建
// 只在预核（尚未发出）阶段使用：已发出的原号交给 recheckFrozen，不允许同号重选
// 返回 'selected'（改选已有档案）、{token}（继续新建）或 null（取消）
async function reviewCandidates(page, result) {
  const rows = Array.isArray(result.candidates) ? result.candidates : [];
  // 已归档或无权的同名档案只提示存在，不提供选用
  const usable = rows.filter((row) => row.selectable);
  const items = usable.map((row) => ({ label: `${row.name} · ${row.spec || '规格未登记'} · ${row.code} · 可用 ${row.availableQuantity} 件`, typeId: row.id }));
  if (usable.length) items.push({ label: '这是不同规格，继续新建', create: true });
  else if (rows.length) items.push({ label: '同名档案已归档或不可选，继续新建', create: true });
  else items.push({ label: '同名档案已变化，重新核对后继续新建', create: true });
  items.push({ label: '取消', cancel: true });
  const title = result.reason === 'candidatesFound' ? '发现同名规格档案，请核对' : '同名档案或申报资料已变化，请重新核对';
  const picked = await choose(title, items);
  if (!picked || picked.cancel) return null;
  if (picked.typeId) {
    const typeIndex = Math.max(0, page.data.types.findIndex((type) => type.id === picked.typeId));
    page.setData({ typeIndex, typeLabel: page.data.types[typeIndex].name, intent: 'useExisting', reviewToken: '', 'form.typeId': picked.typeId });
    return 'selected';
  }
  page.setData({ intent: 'createNew', reviewToken: result.reviewToken || '', 'form.typeId': '' });
  return { token: result.reviewToken || '' };
}

async function send(page, fields) {
  const creating = !page.data.id;
  const intent = creating ? page.data.intent : '';
  const review = creating && intent === 'createNew' ? page.data.reviewToken || '' : '';
  const requestId = page.data.requestId;
  // 本轮契约只在新建分支存在：编辑既有寄样与建档槽无关
  let round = null;
  if (creating) {
    // 每次发送前重新确认同一归属与兼容协议：换账号、换仓、服务回滚或停写都在写槽之前停下
    let currentUser;
    const blocked = await confirmScope(page, { writing: true, onConfirmed: current => { currentUser = current; } });
    // 快照落地的同时页面可能已退出：此后既不写本机槽，也不发出这次保存
    if (blocked === UNLOADED_STOP) return { unloaded: true };
    if (blocked) { pageError(page, blocked); return; }
    if (typeof api.savePendingCreate === 'function') {
      // 同步落盘再发：槽里写的已经是「已发出、结果未知」；写盘失败直接抛出，没有本机原号就不发送
      const stored = api.savePendingCreate({ draftTypeId: page.data.draftTypeId, workspace: page.data.workspace, requestId, intent, review, fields, submittedAsBuyer: isBuyer(currentUser) });
      page.setData({ pending: renderPending(stored) });
    }
    // 落盘之后再捕获本轮：回包消费与清槽都绑到这条原号
    round = captureRound(page);
  }
  // 发出前最后一道：等待快照或其他异步步骤期间页面可能已退出，任何保存都不再发出
  if (!pageAlive(page)) return { unloaded: true };
  let saved;
  try {
    saved = await api.saveSample(fields, page.data.id, requestId, creating ? { intent, review, scope: page.data.workspace } : undefined);
  } catch (error) {
    // 普通业务拒绝只证明这一次调用没写入：原号与冻结参数一律保留，改稿必须先结束本机待处理记录
    // 服务端回「范围不符」等于本轮归属已失效：整页作废并保持冻结
    showSaveFailure(page, error, creating);
    return;
  }
  if (creating) {
    // 回包消费前统一校验：同一轮归属与兼容协议、当前归属仍未变化、页面仍停在发出那一轮、终态形状
    const accepted = await acceptReply(page, saved, 'save', round);
    if (!accepted.terminal) { pageError(page, '样品保存结果未确认。' + accepted.message); return { unverified: true }; }
    const terminal = accepted.terminal;
    if (terminal.status === 'needsReview') {
      // 内容已经发出：候选变化只能结束原提交后改稿，不能借同号重选档案或重新核定新建内容
      await recheckFrozen(page, terminal);
      return {};
    }
    if (terminal.status === 'rejectedFinal') { finishPending(page, round); return {}; }
    await landCommitted(page, terminal, round);
    return {};
  }
  // 编辑既有寄样与建档无关：不碰本机建档槽，也不清别人待核实的原号
  await openSaved(page, saved.id, false);
  return {};
}

// 正式写之前先做一次预核：服务端在同一份状态上校验字段、授权与候选，零写入
// 返回 'proceed'（可以发送）、'resume'（表单已被候选核对改动，重进循环）或 'stop'
async function preflight(page, fields) {
  // 预核也是一次发出：发出前重新确认同一归属与兼容协议，不靠上一次点击的结果
  const blocked = await confirmScope(page, { writing: true });
  if (blocked) { pageError(page, blocked); return 'stop'; }
  // 发出前捕获本轮：预核回包只对这条原号有效
  const round = captureRound(page);
  let result;
  try {
    result = await api.reviewCreate(fields, page.data.requestId, { intent: 'createNew', review: page.data.reviewToken || '', scope: page.data.workspace });
  } catch (error) {
    rememberFailure(page, 'review', error);
    const message = noteFailure(page, error, '请稍后重试');
    pageError(page, '建档预核未完成。' + message);
    return 'stop';
  }
  const accepted = await acceptReply(page, result, 'preflight', round);
  if (!accepted.terminal) {
    refuseReply(page, accepted);
    if (!page.unloaded) page.setData({ error: accepted.message });
    return 'stop';
  }
  const terminal = accepted.terminal;
  if (terminal.status === 'committed') { await landCommitted(page, terminal, round); return 'stop'; }
  if (terminal.status === 'rejectedFinal') {
    // 原号已封存：同号不可再用，下一个编号在下一轮发送前生成
    if (!finishPending(page, round)) { pageError(page, '本机记录已变化，请按原编号核对'); return 'stop'; }
    page.setData({ requestId: newRequestId() });
    pageToast(page, '上次提交已结束，请重新提交');
    return 'stop';
  }
  if (terminal.status !== 'needsReview') return 'proceed';
  // 预核发现同名档案：核对后才带令牌正式提交，提交本身仍由服务端复核一次
  const picked = await reviewCandidates(page, terminal);
  if (!picked) return 'stop';
  if (picked === 'selected') return 'resume';
  page.setData({ reviewToken: picked.token });
  return 'proceed';
}

Page(guardPage({
  data: { form: defaults(), loading: true, saving: false, user: {}, id: '', categoryLabel: '', carriers: ['顺丰速运', '圆通速递', '京东物流', '中通快递', '申通快递', '韵达快递', '邮政EMS', '其他快递'], unavailable: false, error: '', failureDiagnostic: '', offline: false, types: [], typeIndex: 0, typeLabel: PLACEHOLDER, locked: false, intent: '', reviewToken: '', pending: null, pendingHint: '', requestId: '', workspace: null, createProtocol: 0, createPaused: false, stale: false },
  onLoad(options = {}) {
    // 退出后回包即失效：卸载标记参与页面有效性判断
    this.unloaded = false; this.formDenied = false;
    this.loadOptions = options;
    if (options.nodeKey && options.id) {
      wx.setNavigationBarTitle({ title: '节点表单' });
      this.setData({ nodeKey: options.nodeKey, nodeSample: options.id, nodeVisible: true });
      return;
    }
    return this.loadForm();
  },
  async loadForm() {
    const revision = this.formRevision = (this.formRevision || 0) + 1;
    const current = () => !this.unloaded && !this.formHidden && this.formRevision === revision;
    const options = this.loadOptions;
    this.setData({ loading: true, error: '', failureDiagnostic: '' });
    // 先按本机索引判断是否存在未核实提交：离线只报告存在，不读槽内容、不展示原号
    const marker = typeof api.readPendingMarker === 'function' ? api.readPendingMarker() : { exists: false, count: 0 };
    let state;
    let draft;
    let existing;
    try {
      state = await api.getSnapshot();
      if (!current()) return;
      if (options.id) existing = await api.getSample(options.id);
      else draft = await api.getDraft({ ...state, draftTypeId: options.typeId });
    } catch (error) {
      if (!current()) return;
      if (isAdmissionDenied(error.code)) { this.denyFormAccess(); return; }
      rememberFailure(this, 'load', error);
      const { origin, kind } = error?.diagnostic || {};
      this.setData({
        loading: false, checkingAccess: false, offline: true, pending: null,
        pendingHint: marker.exists ? '存在待核实的寄样提交。联网并确认为同一账号后才能核对原编号。' : '',
        error: error?.code === 'SCOPE' || origin === 'business' || kind === 'target-mismatch' || kind === 'function-not-found' ? error.message : '',
      });
      return;
    }
    if (!current()) return;
    let form = defaults();
    if (!options.id && (options.first || options.typeId)) Object.assign(form, { deliveryMode: 'onsite', carrier: '' });
    const target = options.typeId && state.types?.find(type => type.id === options.typeId && type.selectable === true);
    if (options.typeId && (!target || options.id)) { this.denyFormAccess(); return; }
    if (options.id) {
      if (!existing || !existing.sample.canEdit) { this.denyFormAccess(); return; }
      if (existing.user?.id && existing.user.id !== state.user.id) { this.denyFormAccess(); return; }
      form = { ...form, ...existing.sample, quantity: String(existing.sample.quantity) };
      wx.setNavigationBarTitle({ title: '编辑样品' });
    } else if (draft && await confirm('发现未提交的草稿', '是否继续上次填写的样品资料？', '继续填写')) {
      form = { ...defaults(), ...draft };
    }
    if (!current()) return;
    const user = existing && !maySeePrivate(existing.user) ? existing.user : state.user;
    if (!maySeePrivate(user)) {
      const ownUpload = !options.id && form.sheetChange?.op === 'replace' && form.sheetChange.visibility === 'admin' ? form.sheetChange : null;
      const publicSheet = existing?.sample.sheet;
      form = blankPrivate(form);
      if (publicSheet?.visibility === 'public') form.sheet = publicSheet;
      if (ownUpload) form.sheetChange = ownUpload;
    }
    const nodes = catalogOptions(state);
    if (target) {
      const category = nodes.find(node => node.id === target.categoryId || node.label === target.category);
      Object.assign(form, { typeId: target.id, name: target.name, spec: target.spec || '' });
      if (category) Object.assign(form, { categoryId: category.id, category: category.path });
    }
    if (form.deliveryMode === 'onsite') Object.assign(form, { carrier: '', trackingNo: '' });
    const selected = form.categoryId ? nodes.find(node => node.id === form.categoryId)
      : nodes.find(node => JSON.stringify(node.path) === JSON.stringify(form.category));
    const lostSelection = !selected && Boolean(form.categoryId || form.category?.length);
    form.category = selected ? selected.path : [];
    form.categoryId = selected?.id || '';
    // 已归档或无权的档案不出现在可选列表；正在编辑的寄样仍显示它的原档案
    const usable = (state.types || []).filter((type) => type.selectable !== false || type.id === form.typeId);
    const label = (type) => `${type.name} · ${type.spec || '规格未登记'} · ${type.code}${type.archived ? '（已归档）' : ''}`;
    const types = [{ id: '', name: PLACEHOLDER }]
      .concat(usable.map((type) => ({ id: type.id, name: label(type) })), [{ id: NEW_TYPE, name: '＋ 新建规格档案' }]);
    const typeIndex = Math.max(0, types.findIndex((type) => type.id === (form.typeId || (options.first ? NEW_TYPE : ''))));
    // 身份与协议已确认：只有匹配本次范围的槽才能展示与操作；其他范围的槽只报告存在
    // 建档槽只属于「新增样品」：编辑既有寄样时既不读取也不自动按原号核实，避免接管另一笔待核实提交
    const slot = !options.id && typeof api.readPendingCreate === 'function' ? api.readPendingCreate(state.workspace) : null;
    if (options.typeId && slot && slot.fields?.typeId !== options.typeId) {
      this.setData({ loading: false, offline: true, error: '其他款还有待核实的提交，请先从首页提报入口核对原编号。' });
      return;
    }
    const otherScope = !options.id && Boolean(marker.exists) && !slot;
    let pendingHint = '';
    if (otherScope) pendingHint = OTHER_SCOPE_HINT;
    else if (options.id && marker.exists) pendingHint = EDIT_PENDING_HINT;
    this.setData({
      user, unavailable: false, checkingAccess: false, types, typeIndex, typeLabel: types[typeIndex].name, draftTypeId: options.typeId || '', firstBatch: Boolean(options.first), intent: form.typeId ? 'useExisting' : (options.first ? 'createNew' : ''),
      locked: Boolean(options.id && !['onsite', 'pending'].includes(form.status)), form, photoPreviews: form.imageUrls || form.images,
      photoSections: photoSections(form.images, form.imageKinds, form.imageUrls || form.images),
      id: options.id || '', loading: false, offline: false, workspace: state.workspace || null, createProtocol: state.createProtocol || 0,
      pending: renderPending(slot), pendingHint, createPaused: Boolean(state.createPaused), stale: false,
      categoryLabel: selected?.label || '', error: lostSelection ? '原分类已不可用，请重新选择' : '',
    });
    this.formLoaded = true;
    if (slot) await runAction(this, () => resolvePending(this));
  },
  async retryConnection() {
    if (!this.unloaded && this.data.offline && !this.data.loading) {
      if (this.formLoaded) await this.refreshFormAccess();
      else await this.loadForm();
    }
  },
  nodePicker(event) { this.pickingNodeFile = event.detail.active; },
  copyFailureDiagnostic() {
    if (this.data.failureDiagnostic) wx.setClipboardData({ data: this.data.failureDiagnostic });
  },
  // 卸载纳入页面有效性：在途回包返回时不再清槽、不再跳转，也不替页面重建操作入口
  onUnload() {
    this.unloaded = true; this.suspendedDraft = null;
    this.fileWaitingForShow?.(); this.fileWaitingForShow = null;
  },
  typeChange(e) {
    if (this.data.draftTypeId || this.data.id) return;
    const typeIndex = Number(e.detail.value);
    const option = this.data.types[typeIndex];
    const intent = option.id === NEW_TYPE ? 'createNew' : (option.id ? 'useExisting' : '');
    this.setData({ typeIndex, typeLabel: option.name, intent, reviewToken: '', 'form.typeId': option.id === NEW_TYPE ? '' : option.id });
    this.markDirty();
  },
  markDirty() {
    this.dirty = true;
    // WeChat attaches the alert to the foreground page, including during a picker callback.
    if (!this.formHidden && !this.unloaded) wx.enableAlertBeforeUnload({ message: '样品资料尚未保存，确定离开吗？' });
  },
  input(e) { const key = e.currentTarget.dataset.field;
    if (key === 'cost' || key === 'contact') {
      if (!maySeePrivate(this.data.user) || this.data.checkingAccess) return;
      if (key === 'cost') this.changedCost = true;
      if (key === 'contact') this.changedContact = true;
    }
    this.setData({ [`form.${key}`]: e.detail.value, error: '' }); this.markDirty(); },
  onHide() {
    if (this.data.nodeKey) { if (!this.pickingNodeFile) this.setData({ nodeVisible: false }); return; }
    if (this.formDenied) return;
    this.formHidden = true;
    this.formRevision = (this.formRevision || 0) + 1;
    if (this.formLoaded && !this.data.checkingAccess) {
      const form = this.data.form;
      // Only keep the user's own pending input. Saved confidential metadata is re-read from the warehouse.
      this.suspendedDraft = { wasSensitive: maySeePrivate(this.data.user), change: form.sheetChange,
        cost: this.changedCost || !this.data.id ? form.cost : undefined,
        contact: this.changedContact || !this.data.id ? form.contact : undefined };
      this.setData({ form: blankPrivate(form), pending: null });
    }
    this.setData({ checkingAccess: true });
  },
  async onShow() {
    if (this.data.nodeKey) { this.setData({ nodeVisible: true }); return; }
    if (!this.formHidden) return;
    this.formHidden = false;
    const waiting = this.fileWaitingForShow;
    this.fileWaitingForShow = null;
    try {
      if (this.formDenied) return;
      this.accessCheck = this.formLoaded ? this.refreshFormAccess() : this.loadForm();
      await this.accessCheck;
      if (this.dirty && !this.formDenied) this.markDirty();
    } finally { waiting?.(); }
  },
  onAdmissionLost() { this.denyFormAccess(); },
  denyFormAccess() {
    this.formRevision = (this.formRevision || 0) + 1;
    this.formDenied = true; this.dirty = false; wx.disableAlertBeforeUnload();
    this.suspendedDraft = null;
    this.formLoaded = false;
    this.changedCost = false; this.changedContact = false;
    this.setData({ user: {}, form: defaults(), pending: null, pendingHint: '', types: [], workspace: null,
      categoryLabel: '', photoSections: [], photoPreviews: [], requestId: '', reviewToken: '', typeLabel: PLACEHOLDER,
      stale: true, unavailable: true, offline: false, loading: false, checkingAccess: false });
  },
  async refreshFormAccess() {
    const revision = this.formRevision = (this.formRevision || 0) + 1;
    const current = () => !this.unloaded && !this.formHidden && revision === this.formRevision;
    this.setData({ checkingAccess: true });
    try {
      const state = await api.getSnapshot();
      if (!current()) return;
      if (state.user.id !== this.data.user.id || !sameScope(state.workspace, this.data.workspace)) { this.denyFormAccess(); return; }
      const existing = this.data.id ? await api.getSample(this.data.id) : null;
      if (!current()) return;
      if (this.data.id && (!existing?.sample.canEdit || existing.user?.id !== state.user.id)) { this.denyFormAccess(); return; }
      const user = existing && !maySeePrivate(existing.user) ? existing.user : state.user;
      const authorized = maySeePrivate(user);
      const form = blankPrivate(this.data.form);
      if (existing?.sample.sheet && (authorized || existing.sample.sheet.visibility === 'public')) form.sheet = existing.sample.sheet;
      const kept = this.suspendedDraft;
      if (authorized) {
        form.cost = kept?.cost ?? existing?.sample.cost ?? '';
        form.contact = kept?.contact ?? existing?.sample.contact ?? '';
        form.sensitiveVisible = true;
      } else { this.changedCost = false; this.changedContact = false; }
      if (kept?.change && (authorized || (!kept.wasSensitive && kept.change.op === 'replace' && kept.change.visibility === 'admin'))) {
        form.sheetChange = kept.change;
      }
      const slot = !this.data.id && api.readPendingCreate ? api.readPendingCreate(state.workspace) : null;
      if (this.data.draftTypeId && slot && slot.fields?.typeId !== this.data.draftTypeId) {
        this.denyFormAccess(); return;
      }
      this.suspendedDraft = null;
      if (this.data.draftTypeId && !state.types.some(type => type.id === this.data.draftTypeId && type.selectable)) {
        this.denyFormAccess(); return;
      }
      this.setData({ user, form, pending: renderPending(slot), checkingAccess: false,
        loading: false, offline: false, error: '', createPaused: Boolean(state.createPaused) });
      if (!slot) updateDraftCategory(this, state);
    } catch (error) {
      if (!current()) return;
      if (error.code === 'SCOPE' || isAdmissionDenied(error.code)) { this.denyFormAccess(); return; }
      this.suspendedDraft = null;
      this.setData({ form: blankPrivate(this.data.form), user: { ...this.data.user, sensitiveView: false }, pending: null, checkingAccess: false, offline: true,
        loading: false, error: error.message || '当前权限无法核对，请重试' });
    }
  },
  openCategoryPicker() {
    if (this.data.loading || this.data.offline) return;
    wx.navigateTo({
      url: '/pages/categories/index?mode=pick&id=' + encodeURIComponent(this.data.form.categoryId || ''),
      events: { categoryPicked: node => {
        if (this.unloaded) return;
        this.setData({ 'form.category': node.path, 'form.categoryId': node.id, categoryLabel: node.label, error: '' });
        this.markDirty();
      } },
    });
  },
  deliveryChange(e) {
    if (this.data.id || this.data.saving) return;
    const onsite = Number(e.detail.value) === 0;
    this.setData({ 'form.deliveryMode': onsite ? 'onsite' : 'courier', 'form.carrier': onsite ? '' : this.data.carriers[0], 'form.trackingNo': '' });
    this.markDirty();
  },
  carrierChange(e) { this.setData({ 'form.carrier': this.data.carriers[Number(e.detail.value)] }); this.markDirty(); },
  stepQuantity(event) {
    if (this.data.locked) return;
    const value = Math.min(10000, Math.max(1, (Number(this.data.form.quantity) || 0) + Number(event.currentTarget.dataset.delta)));
    this.setData({ 'form.quantity': String(value), error: '' });
    this.markDirty();
  },
  async scanTrackingNo() {
    const { user, workspace, form } = this.data;
    const active = () => !this.unloaded && !this.formHidden && !this.data.checkingAccess && !this.data.locked &&
      !this.data.saving && !this.data.stale && !this.data.unavailable && !this.data.offline &&
      this.data.user.id === user.id && sameScope(this.data.workspace, workspace);
    if (this.data.scanningTracking || this.data.selectingSheet || !active()) return;
    const original = form.trackingNo;
    this.setData({ scanningTracking: true });
    try {
      const { result } = await new Promise((resolve, reject) => wx.scanCode({
        scanType: ['barCode', 'qrCode'], success: resolve, fail: reject,
      }));
      await waitForNativePicker(this);
      if (!active() || this.data.form.trackingNo !== original) return;
      const value = typeof result === 'string' ? result.trim().replace(/[ \t]/g, '').toUpperCase() : '';
      if (!/^(?=.*[0-9])[A-Z0-9][A-Z0-9-]{0,39}$/.test(value)) {
        pageToast(this, '未识别到运单号，请扫描面单条码或手动填写');
        return;
      }
      if (value !== original) {
        this.setData({ 'form.trackingNo': value, error: '' });
        this.markDirty();
      }
    } catch (error) {
      await waitForNativePicker(this);
      if (active() && !/cancel/i.test(error?.errMsg || '')) pageToast(this, '扫码失败，请重试或手动填写运单号');
    } finally {
      if (!this.unloaded) this.setData({ scanningTracking: false });
    }
  },
  async chooseSheet() {
    if (this.data.selectingSheet || this.data.scanningTracking || this.data.saving) return;
    const owner = this.data.user.id;
    const hadGrant = maySeePrivate(this.data.user);
    const active = () => !this.unloaded && !this.formHidden && !this.data.checkingAccess && !this.data.offline &&
      !this.data.unavailable && this.data.user.id === owner && (!hadGrant || maySeePrivate(this.data.user));
    this.setData({ selectingSheet: true });
    try {
      const file = await new Promise((resolve, reject) => wx.chooseMessageFile({
        count: 1, type: 'file', extension: ['pdf', 'xls', 'xlsx'],
        success: (r) => resolve(r.tempFiles[0]), fail: reject,
      }));
      await waitForNativePicker(this);
      if (!file || !active()) return;
      if (file.size > 524288 || !/\.(pdf|xlsx?)$/i.test(file.name) || file.name.length > 100) {
        throw new Error('请选择 512 KiB 以内的 PDF、XLS 或 XLSX 文件');
      }
      const path = await new Promise((resolve, reject) => wx.getFileSystemManager().saveFile({
        tempFilePath: file.path, success: (r) => resolve(r.savedFilePath), fail: reject,
      }));
      await waitForNativePicker(this);
      if (!active()) return;
      this.setData({ 'form.sheetChange': { op: 'replace', name: file.name, path, visibility: 'admin' } });
      this.markDirty();
    } catch (e) {
      if (!this.unloaded && !/cancel/i.test(e.errMsg || '')) pageToast(this, e.message || '未能选择商品信息表');
    } finally {
      if (!this.unloaded) this.setData({ selectingSheet: false });
    }
  },
  setSheetVisibility(e) {
    if (this.data.user.role !== 'admin' || !this.data.user.sensitiveView) return;
    const current = this.data.form.sheetChange;
    const visibility = e.detail.value ? 'public' : 'admin';
    this.setData({ 'form.sheetChange': current?.op === 'replace' ? { ...current, visibility } : { op: 'visibility', visibility } });
    this.markDirty();
  },
  removeSheet() {
    this.setData({ 'form.sheetChange': this.data.form.sheet ? { op: 'remove' } : null });
    this.markDirty();
  },
  async previewSheet() {
    const revision = this.formRevision;
    const active = () => !this.unloaded && !this.formHidden && !this.data.checkingAccess && revision === this.formRevision;
    const change = this.data.form.sheetChange;
    const file = change?.op === 'replace' ? { name: change.name, fileId: change.path } : await api.getSampleSheet(this.data.id);
    if (active()) await openSheetDocument(file, active);
  },
  chooseImages(event) {
    const kind = event?.currentTarget?.dataset?.kind || PHOTO_KINDS[0];
    if (!PHOTO_KINDS.includes(kind)) return;
    if (this.data.selectingImages || this.data.saving || this.data.form.images.length >= 9) return;
    this.setData({ selectingImages: true });
    wx.chooseMedia({ count: 9 - this.data.form.images.length, mediaType: ['image'], sourceType: ['album', 'camera'], sizeType: ['original'],
      success: async ({ tempFiles }) => {
        try {
          const images = await Promise.all(tempFiles.map((file) => new Promise((resolve, reject) => wx.getFileSystemManager().saveFile({ tempFilePath: file.tempFilePath, success: (result) => resolve(result.savedFilePath), fail: reject }))));
          // 图片落盘期间页面可能已退出：不再写已卸载的页面，也不改下一个页面的离开提示
          if (this.unloaded || this.formDenied) return;
          const kinds = this.data.form.images.map((_, index) => this.data.form.imageKinds?.[index] || '');
          kinds.push(...images.map(() => kind));
          this.updatePhotos(this.data.form.images.concat(images), kinds, this.data.photoPreviews.concat(images));
        } catch (error) {
          pageToast(this, error.message || '图片保存未完成');
        } finally {
          if (!this.unloaded) this.setData({ selectingImages: false });
        }
      },
      fail: (error) => {
        if (this.unloaded) return;
        this.setData({ selectingImages: false });
        if (!/cancel/.test(error.errMsg)) pageToast(this, '未完成选择，请重新选择图片');
      },
    });
  },
  previewImage(e) { previewPhotoGroup(this.data.photoSections, e.currentTarget.dataset.index); },
  updatePhotos(images, kinds, previews) {
    this.setData({ 'form.images': images, 'form.imageKinds': kinds, photoPreviews: previews,
      photoSections: photoSections(images, kinds, previews) });
    this.markDirty();
  },
  removeImage(e) {
    const index = Number(e.currentTarget.dataset.index);
    const images = this.data.form.images.filter((_, i) => i !== index);
    const kinds = this.data.form.images.map((_, i) => this.data.form.imageKinds?.[i] || '').filter((_, i) => i !== index);
    this.updatePhotos(images, kinds, this.data.photoPreviews.filter((_, i) => i !== index));
  },
  async saveDraft() {
    if (this.data.stale) { pageError(this, SCOPE_CHANGED); return; }
    try { await api.saveDraft(this.data.form, this.data); }
    catch (error) {
      if (!this.unloaded && error?.code === 'SCOPE') this.setData({ stale: true });
      throw error;
    }
    // 写草稿本身要等一次快照：期间退出就不再改离开提示、也不在别的页面上弹提示
    if (this.unloaded) return;
    this.dirty = false; wx.disableAlertBeforeUnload(); toast('草稿已保存在本机');
  },
  validate() {
    const form = this.data.form;
    if (!form.name.trim()) return '请填写样品名称';
    if (!Array.isArray(form.category) || !form.category.length) return '请选择样品分类';
    if (!Number.isInteger(Number(form.quantity)) || Number(form.quantity) < 1) return '寄样数量应为正整数';
    // 新建规格档案必须有可辨认规格：否则同名档案无法由人核对
    if (!this.data.id && this.data.intent === 'createNew' && !form.spec.trim()) return '请填写可辨认规格（如容量、尺寸或型号）';
    if (!form.supplier.trim()) return '请填写厂家名称';
    if (form.deliveryMode !== 'onsite' && !form.trackingNo.trim()) return '请填写快递单号';
    if (form.cost && (!Number.isFinite(Number(form.cost)) || Number(form.cost) < 0)) return '成本应为不小于 0 的金额';
    return '';
  },
  async submit() {
    if (this.data.saving || this.data.selectingImages || this.data.selectingSheet) return;
    // 同页动作串行：核实、结束本机记录或另一次提交还在等回包时不接受本次入口
    await runAction(this, async () => {
      if (this.data.loading || this.data.offline) return;
      const error = this.validate();
      if (error) { this.setData({ error }); toast(error); return; }
      const creating = !this.data.id;
      if (creating && !this.data.intent) {
        const message = '请选择已有规格档案；确为新规格时请明确选择「新建规格档案」';
        this.setData({ error: message }); toast(message); return;
      }
      this.setData({ saving: true, error: '', failureDiagnostic: '' });
      try {
        if (creating && !this.data.pending && (this.data.firstBatch || this.data.draftTypeId)) {
          await api.cacheBatchDraft(this.data.form, this.data);
        }
        if (creating) {
          // 逐个动作确认归属与协议：换账号、换仓、服务回滚或停写都能在发送前发现
          const blocked = await confirmScope(this, { writing: true });
          if (blocked) { pageError(this, blocked); return; }
          // 发出前先核实原号：只有服务端确认没有终态才继续用同一编号提交
          if (this.data.pending && await resolvePending(this)) return;
        }
        if (this.unloaded) return;
        if (!this.data.requestId) this.setData({ requestId: newRequestId() });
        const base = { ...this.data.form, supplier: this.data.form.supplier.trim(), trackingNo: this.data.form.trackingNo.trim(), spec: this.data.form.spec.trim(), quantity: Number(this.data.form.quantity) };
        if (Array.isArray(base.imageKinds)) {
          // 上传按选择顺序返回；相同内容归档为同一 fileID 时，两次选择仍可分别分组。
          base.photoKinds = base.imageKinds;
          delete base.imageKinds;
        }
        delete base.sheet;
        if (base.sheetChange?.op === 'replace') {
          const { visibility } = base.sheetChange;
          const grant = await api.uploadSheet(base.sheetChange, this.data.requestId, this.data.id, this.data.workspace);
          if (this.unloaded) return;
          base.sheetChange = { op: 'replace', visibility, ...grant };
        } else if (!base.sheetChange) delete base.sheetChange;
        if (api.uploadImages) {
          this.uploaded = this.uploaded || new Map();
          try {
            base.images = await api.uploadImages(base.images, this.uploaded, () => {
              if (this.unloaded) throw new Error(UNLOADED_STOP);
            }, () => new Promise((resolve, reject) => {
              wx.createSelectorQuery().select('#sample-photo-canvas').node((result) => {
                if (result?.node) resolve(result.node);
                else reject(new Error('photo canvas unavailable'));
              }).exec();
            }), { requestId: this.data.requestId, sampleId: this.data.id, scope: this.data.workspace });
          } catch (error) {
            const { origin } = error?.diagnostic || {};
            if (origin === 'local') {
              rememberFailure(this, 'read-photo', error);
              pageError(this, error.message);
            } else {
              rememberFailure(this, 'upload-photo', error);
              const detail = origin === 'business' || origin === 'protocol' ? error.message : '请重试';
              pageError(this, '图片上传失败。' + detail);
            }
            return;
          }
        }
        if (this.unloaded) return;
        for (let attempt = 0; attempt < 4; attempt += 1) {
          // 每次重试都按当前表单重建字段：核对候选可能改选了已有档案
          const fields = { ...base, typeId: this.data.form.typeId, name: this.data.form.name.trim() };
          if (creating && this.data.intent === 'createNew' && typeof api.reviewCreate === 'function') {
            const verdict = await preflight(this, fields);
            if (verdict === 'resume') continue;
            if (verdict !== 'proceed') return;
          }
          // 正式发送只发一次：终态、候选变化或不可核实的回包都在 send 内收敛，不在本循环里换号重发
          await send(this, fields);
          return;
        }
        pageError(this, '候选核对未完成，请稍后重试');
      } finally { if (!this.unloaded) this.setData({ saving: false }); }
    });
  },
  async cancelForm() {
    if (this.data.saving || this.data.selectingImages || this.data.selectingSheet || this.cancelling) return;
    this.cancelling = true;
    try {
      if (this.dirty && !(await confirm('放弃本次修改？', '本页尚未保存的内容将丢失。', '放弃修改'))) return;
      wx.disableAlertBeforeUnload();
      backToList();
    } finally { this.cancelling = false; }
  },
  goBack: backToList,
  // 待核实区域的独立入口：停写期间也能再次核实与结束原号，不必经过提交按钮
  async verifyPending() {
    if (this.data.saving) return;
    await runAction(this, () => resolvePending(this));
  },
  async endPending() {
    if (this.data.saving) return;
    await runAction(this, () => sealPending(this));
  },
}));
