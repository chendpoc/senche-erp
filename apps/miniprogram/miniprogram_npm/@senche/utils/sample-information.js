"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.informationTabOptions = void 0;
exports.informationField = informationField;
exports.primaryInformationTab = primaryInformationTab;
exports.informationGroupTitle = informationGroupTitle;
exports.informationRecordTitle = informationRecordTitle;
exports.informationTabs = informationTabs;
const bomFields = new Set([
    'buyer_bom_format',
    'buyer_bom_file',
    'buyer_bom_lines',
    'buyer_bom_quote',
    'buyer_quoted_price',
    'pricing_bom_format',
    'pricing_bom_file',
    'pricing_bom_lines',
    'pricing_guidance_price',
]);
function informationField(tab, node, field) {
    if (node.startsWith('node_'))
        return true;
    if (['quote_market_match', 'market_price', 'buyer_bom_format', 'pricing_bom_format', 'buyer_bom_lines', 'pricing_bom_lines'].includes(field))
        return false;
    if (tab === 'pricing' && node === 'N6B_PRICING_BOM')
        return bomFields.has(field);
    if (tab === 'pricing' && ['N1_SUBMIT', 'N4_PRE_PRICING', 'N6A_BUYER_DETAIL'].includes(node))
        return bomFields.has(field);
    if (tab === 'qualification' && node === 'N4_PRE_PRICING')
        return !bomFields.has(field);
    if (tab === 'basic' && ['N1_SUBMIT', 'N6A_BUYER_DETAIL'].includes(node))
        return !bomFields.has(field);
    return true;
}
const categories = [
    { key: 'basic', title: '样品基础信息', nodes: ['N1_SUBMIT', 'N2_WAREHOUSE_IN', 'N6A_BUYER_DETAIL', 'N4_CONFIRM_MEETING', 'N5_PRODUCT_MEETING', 'END_KEEP', 'N5_SELECTED_CONFIRM'] },
    { key: 'qualification', title: '工厂基础信息', nodes: ['N3_SAMPLE_AUDIT'] },
    { key: 'pricing', title: '核价与 BOM', nodes: ['N1_SUBMIT', 'N4_PRE_PRICING', 'N6B_PRICING_BOM'] },
    { key: 'quality', title: '品控', nodes: ['N9_QC_SEAL'] },
    { key: 'factory', title: '验厂', nodes: ['N6C_QC_AUDIT'] },
    { key: 'product', title: '设计', nodes: ['N6D_DESIGN', 'N9_BULK_AND_OA'] },
    { key: 'logistics', title: '仓配', nodes: ['N6E_LOGISTICS'] },
    { key: 'order', title: '下单', nodes: ['N7_EXEC_OFFICE', 'N8_CEO_APPROVE', 'N9_OA_SYNC'] },
];
exports.informationTabOptions = categories.map(({ key, title }) => ({ value: key, label: title }));
function primaryInformationTab(node, overview) {
    if (node.startsWith('info_'))
        return node.slice(5);
    if (node.startsWith('node_'))
        return categories.find(group => group.key === overview?.infos.find(info => info.id === node)?.informationTab)?.key ?? 'basic';
    return categories.find((category) => category.nodes.includes(node))?.key ?? 'basic';
}
function informationGroupTitle(tab, node, title) {
    if (node.startsWith('node_'))
        return title;
    if (node === 'END_KEEP')
        return '重新上会';
    if (tab === 'pricing' && node === 'N1_SUBMIT')
        return '建档报价';
    if (tab === 'pricing' && node === 'N4_PRE_PRICING')
        return '会前买手报价';
    if (tab === 'pricing' && node === 'N6A_BUYER_DETAIL')
        return '定品后买手 BOM';
    return title;
}
// Mobile descriptions are named for the records being inspected or edited.
const businessTitles = {
    basic: { N1_SUBMIT: '建档资料', N6A_BUYER_DETAIL: '定品补充资料' },
    receipt: { N2_WAREHOUSE_IN: '收样信息' },
    qualification: { N3_SAMPLE_AUDIT: '供应商资质审核', N4_PRE_PRICING: 'BOM 报价' },
    pricing: {
        N1_SUBMIT: '买手首次报价',
        N4_PRE_PRICING: '会前报价资料',
        N6A_BUYER_DETAIL: '买手 BOM',
        N6B_PRICING_BOM: '核价指导价',
    },
    product: {
        N4_CONFIRM_MEETING: '上会确认',
        N5_PRODUCT_MEETING: '产品会结论',
        N5_SELECTED_CONFIRM: '定品确认',
        N6D_DESIGN: '包装设计',
        N6C_QC_AUDIT: '验厂资料',
        N9_BULK_AND_OA: '大货样资料',
        N9_QC_SEAL: '封样资料',
    },
    logistics: { N6E_LOGISTICS: '仓配方案与费用' },
    order: { N7_EXEC_OFFICE: '订单资料', N8_CEO_APPROVE: '下单审批', N9_OA_SYNC: 'OA 订单资料' },
};
function informationRecordTitle(tab, node, title) {
    return businessTitles[tab]?.[node] ?? informationGroupTitle(tab, node, title);
}
const outcomes = new Set([
    'END',
    'END_ELIMINATED',
    'END_DECLINED',
    'SELECTED_FORK',
    'SELECTED_JOIN',
]);
function informationTabs(workflow) {
    const overview = workflow?.overview;
    const sources = overview
        ? overview.infos
            .filter((node) => node.display)
            .map((node) => ({
            key: node.id,
            title: node.title,
            actionable: node.actionable,
            selectable: node.actionable,
            hasDetails: node.hasDetails,
            status: node.status,
        }))
        : workflow
            ? [
                ...(workflow.activeNodes ?? [])
                    .filter((node) => node.selectable !== false)
                    .map((node) => ({
                    key: node.nodeKey,
                    title: node.title,
                    actionable: node.status !== 'ready',
                    selectable: true,
                    hasDetails: true,
                    status: node.status,
                })),
                {
                    key: workflow.nodeKey ?? '',
                    title: workflow.title ?? '',
                    actionable: !!workflow.allowedActions?.length,
                    selectable: true,
                    hasDetails: true,
                    status: workflow.status ?? '',
                },
            ]
            : [];
    const nodes = [...new Map(sources.map((node) => [node.key, node])).values()].filter((node) => node.key && !node.key.startsWith('info_') && !outcomes.has(node.key));
    const custom = nodes.filter((node) => !categories.some((category) => category.nodes.includes(node.key)));
    return categories.map((group) => {
        const members = group.nodes.flatMap((key) => nodes.filter((node) => node.key === key));
        members.push(...custom.filter((node) => primaryInformationTab(node.key, overview) === group.key));
        return {
            key: group.key,
            title: group.title,
            nodes: members,
            pending: members.filter((node) => node.actionable).length,
        };
    });
}
