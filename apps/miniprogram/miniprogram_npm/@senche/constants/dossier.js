"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.verdicts = exports.decisions = exports.labels = exports.groups = void 0;
exports.groups = {
    basic: '样品基础信息',
    qualification: '工厂信息',
    pricing: '核价与 BOM',
    quality: '品控',
    factory: '验厂',
    product: '设计',
    logistics: '仓配',
    order: '下单',
};
exports.labels = {
    intakeCheck: '收样核验',
    qa: '资质审核',
    bid: '报价审核',
    decision: '产品会',
    note: '保存意见',
    add: '加入名单',
    remove: '移出名单',
    rejoin: '重新上会',
    save: '更新资料',
    category: '切换品类',
};
exports.decisions = ['定品', '留样', '淘汰'];
exports.verdicts = ['通过', '不通过'];
