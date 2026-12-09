"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.onsitePhaseLabels = exports.sampleStatusLabels = exports.sampleStatus = exports.deliveryMode = void 0;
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
exports.onsitePhaseLabels = {
    awaitingReceipt: '待管理员收样',
    awaitingStock: '已收样，未入库',
    needsReview: '待核对',
    stocked: '现场已入库',
};
