"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.informationField = informationField;
exports.primaryInformationTab = primaryInformationTab;
exports.informationGroupTitle = informationGroupTitle;
exports.informationRecordTitle = informationRecordTitle;
exports.informationTabs = informationTabs;
const scheduleFields = new Set([
    'schedule_start_date',
    'design_days',
    'sample_days',
    'inspection_days',
    'oa_contract_payment_days',
    'packaging_days',
    'bulk_sample_days',
    'production_days',
    'testing_days',
    'transport_days',
    'schedule_buffer_days',
    'total_schedule_days',
    'estimated_delivery_date',
]);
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
    if (tab === 'schedule')
        return scheduleFields.has(field);
    if (scheduleNodes.includes(node) && scheduleFields.has(field))
        return false;
    if (tab === 'pricing' && ['N1_SUBMIT', 'N4_PRE_PRICING', 'N6A_BUYER_DETAIL'].includes(node))
        return bomFields.has(field);
    if (tab === 'qualification' && node === 'N4_PRE_PRICING')
        return !bomFields.has(field);
    if (tab === 'basic' && ['N1_SUBMIT', 'N6A_BUYER_DETAIL'].includes(node))
        return !bomFields.has(field);
    return true;
}
const categories = [
    { key: 'basic', title: '基础资料', nodes: ['N1_SUBMIT', 'N6A_BUYER_DETAIL'] },
    { key: 'receipt', title: '收样与库存', nodes: ['N2_WAREHOUSE_IN'] },
    { key: 'qualification', title: '资质与初筛', nodes: ['N3_SAMPLE_AUDIT', 'N4_PRE_PRICING'] },
    {
        key: 'pricing',
        title: 'BOM 核价',
        nodes: ['N1_SUBMIT', 'N4_PRE_PRICING', 'N6A_BUYER_DETAIL', 'N6B_PRICING_BOM'],
    },
    {
        key: 'product',
        title: '产品与设计',
        nodes: [
            'N4_CONFIRM_MEETING',
            'N5_PRODUCT_MEETING',
            'N5_SELECTED_CONFIRM',
            'N6D_DESIGN',
            'N6C_QC_AUDIT',
            'N9_BULK_AND_OA',
            'N9_QC_SEAL',
        ],
    },
    { key: 'logistics', title: '仓储配送', nodes: ['N6E_LOGISTICS'] },
    { key: 'schedule', title: '生产排期', nodes: [] },
    { key: 'order', title: '订单与审批', nodes: ['N7_EXEC_OFFICE', 'N8_CEO_APPROVE', 'N9_OA_SYNC'] },
];
const scheduleNodes = [
    'N5_PRODUCT_MEETING',
    'N6A_BUYER_DETAIL',
    'N6B_PRICING_BOM',
    'N6C_QC_AUDIT',
    'N6D_DESIGN',
    'N6E_LOGISTICS',
    'N7_EXEC_OFFICE',
    'N8_CEO_APPROVE',
];
function primaryInformationTab(node) {
    return categories.find((category) => category.nodes.includes(node))?.key ?? 'basic';
}
function informationGroupTitle(tab, node, title) {
    if (tab === 'schedule')
        return '共享排期';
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
    qualification: { N3_SAMPLE_AUDIT: '供应商资质审核', N4_PRE_PRICING: '市场价核对' },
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
    'END_KEEP',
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
    const nodes = [...new Map(sources.map((node) => [node.key, node])).values()].filter((node) => node.key && !outcomes.has(node.key));
    const schedule = nodes.filter((n) => scheduleNodes.includes(n.key) && n.hasDetails);
    // Shared values are shown only once. Prefer a task the caller may actually handle.
    const scheduleSource = schedule.find((n) => n.actionable && n.key === workflow?.nodeKey) ??
        schedule.find((n) => n.actionable) ??
        [...schedule].sort((a, b) => scheduleNodes.indexOf(b.key) - scheduleNodes.indexOf(a.key))[0];
    const sharedSchedule = workflow?.fields?.some((field) => field.field_key === 'schedule_buffer_days');
    const scheduleMembers = sharedSchedule && scheduleSource ? [scheduleSource] : schedule;
    const custom = nodes.filter((node) => !categories.some((category) => category.nodes.includes(node.key)));
    return categories.map((group) => {
        const members = group.key === 'schedule'
            ? scheduleMembers
            : group.nodes.flatMap((key) => nodes.filter((node) => node.key === key));
        if (group.key === 'basic')
            members.push(...custom);
        return {
            key: group.key,
            title: group.title,
            nodes: members,
            pending: members.filter((node) => node.actionable).length,
        };
    });
}
