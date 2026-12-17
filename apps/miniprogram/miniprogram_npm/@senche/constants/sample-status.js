"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.receiptQr = exports.meetingDecisionLabels = exports.preparationLabels = exports.sampleReviewLabels = exports.onsitePhaseLabels = exports.onsitePhase = exports.sampleStatusLabels = exports.sampleStatus = exports.deliveryMode = void 0;
exports.preparationLabel = preparationLabel;
exports.receiptLabel = receiptLabel;
exports.deliveryMode = {
    courier: 'courier',
    onsite: 'onsite',
};
exports.sampleStatus = {
    onsite: 'onsite',
    pending: 'pending',
    transit: 'transit',
    stored: 'stored',
};
exports.sampleStatusLabels = {
    onsite: '现场提报 · 未入库',
    pending: '待寄出',
    transit: '运输中',
    stored: '核收结算',
};
exports.onsitePhase = {
    awaitingReceipt: 'awaitingReceipt',
    awaitingStock: 'awaitingStock',
    needsReview: 'needsReview',
    stocked: 'stocked',
};
exports.onsitePhaseLabels = {
    [exports.onsitePhase.awaitingReceipt]: '待管理员收样',
    [exports.onsitePhase.awaitingStock]: '已收样，未入库',
    [exports.onsitePhase.needsReview]: '待核对',
    [exports.onsitePhase.stocked]: '现场已入库',
};
exports.sampleReviewLabels = {
    draft: '草稿',
    pending: '待审核',
    approved: '审核通过',
};
exports.preparationLabels = {
    unselected: '待初筛',
    preparing: '初筛通过 · 准备中',
    ready: '待上会',
    reselect: '待重新初筛',
    eliminated: '选品淘汰',
};
function preparationLabel(status, canReady = false) {
    return status === 'preparing' && canReady ? '待确认上会' : exports.preparationLabels[status] ?? '';
}
exports.meetingDecisionLabels = {
    keep_sample: '留样',
    selected: '定品',
    eliminated: '产品会淘汰',
};
function receiptLabel(state, outcome) {
    if (state === 'confirmed')
        return '已入库';
    if (state === 'quarantined')
        return '异常隔离';
    if (outcome === 'closed')
        return '已关单';
    if (state === 'voided')
        return '已作废';
    if (state !== 'pending' && state !== 'late')
        return '—';
    const label = outcome === 'passed' ? '待入库' : outcome === 'failed' ? '质检不合格'
        : outcome === '' ? '待质检' : '已收样';
    return state === 'late' ? label + ' · 补到' : label;
}
// The receipt UUID is the permanent label identity, including before inspection.
const receiptQr = (id) => 'senche://receipt/' + id;
exports.receiptQr = receiptQr;
