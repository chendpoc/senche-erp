"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.meetingChoices = exports.workflowChoices = exports.workflowActionLabels = void 0;
exports.workflowHistoryAction = workflowHistoryAction;
exports.emptyWorkflowValue = emptyWorkflowValue;
exports.canWriteWorkflowField = canWriteWorkflowField;
exports.workflowVersionConflict = workflowVersionConflict;
exports.canRetryWorkflowRead = canRetryWorkflowRead;
exports.hasWorkflowTriggerEdits = hasWorkflowTriggerEdits;
exports.reconcileWorkflowPreview = reconcileWorkflowPreview;
exports.reconcileWorkflowDraft = reconcileWorkflowDraft;
exports.stageAction = stageAction;
exports.workflowApprovalBlocker = workflowApprovalBlocker;
exports.workflowSubmitLabel = workflowSubmitLabel;
exports.actionNeedsComment = actionNeedsComment;
exports.workflowOptionAllowed = workflowOptionAllowed;
exports.personalStages = personalStages;
exports.stageSections = stageSections;
exports.expandedForms = expandedForms;
exports.reviewChoice = reviewChoice;
// The workflow instance owns progress. These objects only index data already granted to this reader.
exports.workflowActionLabels = {
    submit: '提交',
    approve: '通过审批',
    reject: '退回',
    supplement: '补录空项',
    update: '更新信息',
};
exports.workflowChoices = {
    selected: '定品',
    eliminated: '淘汰',
    keep_sample: '留样',
    order: '批准下单',
    decline: '不批准',
    direct: '工厂直发',
    destination: '目的仓',
    jd: '京东物流',
    third_party: '三方物流',
    file: '附件',
    text: '文本',
    yes: '是',
    no: '否',
    food: '食品',
    nonfood: '非食品',
};
// Approval is the command. The decision belongs to this submission, even after a later return.
function workflowHistoryAction(nodeKey, action, changes, orderDecision) {
    if (nodeKey === 'N8_CEO_APPROVE' && action === 'approve') {
        const decision = orderDecision ??
            (Array.isArray(changes)
                ? changes.find((change) => change?.field_key === 'order_decision')?.new_value
                : undefined);
        if (decision === 'order')
            return { label: exports.workflowChoices.order, outcome: 'approved' };
        if (decision === 'decline')
            return { label: '不批准下单', outcome: 'declined' };
        return { label: '已审批', outcome: 'recorded' };
    }
    const label = action === 'skip'
        ? '跳过'
        : Object.hasOwn(exports.workflowActionLabels, action)
            ? exports.workflowActionLabels[action]
            : '已记录';
    return {
        label,
        outcome: action === 'reject' ? 'returned' : action === 'approve' ? 'approved' : 'recorded',
    };
}
function emptyWorkflowValue(value) {
    return (value == null ||
        (typeof value === 'string' && !value.trim()) ||
        (Array.isArray(value) && !value.length));
}
function canWriteWorkflowField(field, action) {
    const submitting = action === 'submit' || action === 'approve';
    if (field.permission === 'editable')
        return submitting || action === 'update';
    if (!emptyWorkflowValue(field.value))
        return false;
    if (field.permission === 'supplement_only')
        return submitting || action === 'supplement';
    return field.permission === 'fill_once' && submitting;
}
function workflowVersionConflict(error) {
    return (!!error &&
        typeof error === 'object' &&
        'code' in error &&
        (error.code === 'CONFLICT_VERSION_MISMATCH' || error.code === 'VERSION_CONFLICT'));
}
// Only a failed reread can be retried this way. Never retry the write automatically.
function canRetryWorkflowRead(error) {
    const status = error.status;
    return (!status ||
        status >= 500 ||
        status === 408 ||
        status === 429 ||
        (status === 409 && workflowVersionConflict(error)));
}
function hasWorkflowTriggerEdits(fields, edits) {
    return fields.some((field) => field.affectsFields && Object.hasOwn(edits, field.field_key));
}
function reconcileWorkflowPreview(pending, fields, action) {
    if (pending)
        return compareEdits(pending.fields, fields, action, pending.edits);
}
// A late response must never attach an old draft to a new round of the same node.
// Only compare locally touched fields. Server values remain authoritative until resubmission.
function reconcileWorkflowDraft(previous, current, action, changes, pending) {
    const task = (view) => (view.formVersionId ? view.taskId : view.activeTaskId);
    if (!previous.sampleId ||
        previous.sampleId !== current.sampleId ||
        !previous.instanceId ||
        previous.instanceId !== current.instanceId ||
        previous.nodeKey !== current.nodeKey ||
        previous.formVersionId !== current.formVersionId ||
        !task(previous) ||
        task(previous) !== task(current) ||
        !current.allowedActions.includes(action))
        return;
    // The preview may itself have been interrupted by another version change.
    const before = pending ? [...pending.fields, ...previous.fields] : previous.fields;
    const edits = pending ? { ...pending.edits, ...changes } : changes;
    const result = compareEdits(before, current.fields, action, edits);
    // A local selection may reveal a dependent field. Keep it out of the UI and
    // preview request until the server confirms it is still visible and writable.
    if (result.dropped &&
        !current.formVersionId &&
        hasWorkflowTriggerEdits(current.fields, result.values)) {
        const visible = new Set(current.fields.map((f) => f.field_key));
        const fields = before.filter((f) => !visible.has(f.field_key) && Object.hasOwn(edits, f.field_key));
        if (fields.length) {
            const deferred = Object.fromEntries(fields.map((f) => [f.field_key, edits[f.field_key]]));
            return { ...result, pending: { fields, edits: deferred } };
        }
    }
    return result;
}
function compareEdits(before, after, action, edits) {
    const values = {};
    const conflicts = [];
    const baseline = new Map(before.map((f) => [f.field_key, f]));
    const equal = (a, b) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
    let kept = 0;
    for (const field of after) {
        const key = field.field_key;
        if (!Object.hasOwn(edits, key) || !canWriteWorkflowField(field, action))
            continue;
        const old = baseline.get(key);
        if (!old || old.type !== field.type || !canWriteWorkflowField(old, action))
            continue;
        kept++;
        const value = edits[key];
        if (equal(value, field.value) || equal(value, old.value))
            continue;
        values[key] = value;
        if (!equal(old.value, field.value))
            conflicts.push(key);
    }
    return { values, conflicts, dropped: kept < Object.keys(edits).length };
}
function stageAction(view, id) {
    const action = { id, label: exports.workflowActionLabels[id], enable: true };
    if (id === 'submit' && view.submitBlocked && !view.formVersionId) {
        action.enable = false;
        action.blocked = view.submitBlocked;
    }
    if (view.formVersionId) {
        action.label = id === 'update' ? '暂存' : view.history?.length ? '提交修改' : '提交表单';
        return action;
    }
    if (id === 'reject')
        action.requiresComment = true;
    if (view.definitionId !== 'standard-sample-v21')
        return action;
    if (view.nodeKey === 'N4_CONFIRM_MEETING' && id === 'submit')
        action.label = '确认上会';
    if (view.nodeKey === 'N5_PRODUCT_MEETING' && id === 'reject')
        action.label = '打回重新上会';
    if (view.nodeKey === 'N7_EXEC_OFFICE' && id === 'reject')
        action.chooseTargets = true;
    if (view.nodeKey === 'N8_CEO_APPROVE' && id === 'approve') {
        action.label = '提交审批结果';
        action.decision = { field: 'order_decision', commentOn: 'decline' };
    }
    return action;
}
function workflowApprovalBlocker(nodeKey, action, values) {
    if (action !== 'approve')
        return '';
    if (nodeKey !== 'N3_SAMPLE_AUDIT')
        return '';
    if (values.supplier_risk_free === 'no')
        return '供应商存在风险，不能审核通过';
    if (values.credentials_complete === 'no')
        return '供应商资质不齐全，不能审核通过';
    if (values.supplier_risk_free !== 'yes' || values.credentials_complete !== 'yes')
        return '请确认供应商无风险且资质齐全';
    return '';
}
function workflowSubmitLabel(view, action, values) {
    const label = stageAction(view, action).label;
    if (view.definitionId !== 'standard-sample-v21' || view.formVersionId)
        return label;
    if (action === 'submit') {
        if (view.nodeKey === 'N6C_QC_AUDIT')
            return values.qc_passed === 'no' ? '记录不合格' : '提交质检结果';
        if (view.nodeKey === 'N6D_DESIGN')
            return values.design_confirmed === 'no' ? '保存待完善' : '确认设计';
        if (['N5_PRODUCT_MEETING', 'END_KEEP'].includes(view.nodeKey))
            return { selected: '确认定品', keep_sample: '确认留样', eliminated: '确认淘汰' }[String(values.product_decision)] || '提交评审结论';
    }
    if (action === 'approve' && view.nodeKey === 'N8_CEO_APPROVE')
        return values.order_decision === 'decline' ? '确认不批准' : values.order_decision === 'order' ? '确认批准下单' : label;
    return label;
}
function actionNeedsComment(action, decision, skip = false) {
    return (skip ||
        !!action?.requiresComment ||
        (!!action?.decision && decision === action.decision.commentOn));
}
function workflowOptionAllowed(view, value) {
    return (view.definitionId !== 'standard-sample-v21' ||
        view.nodeKey !== 'END_KEEP' ||
        ['selected', 'eliminated'].includes(value));
}
// References are response-local. Never use them as write keys or draft identities.
function personalStages(view) {
    const infos = new Map();
    function stage(nodeKey, title, status) {
        if (!infos.has(nodeKey))
            infos.set(nodeKey, {
                id: nodeKey,
                title,
                status,
                display: true,
                actions: [],
                extraFormRefs: [],
            });
        return infos.get(nodeKey);
    }
    for (const n of view.activeNodes ?? [])
        stage(n.nodeKey, n.title, n.status);
    const selected = stage(view.nodeKey, view.title, view.status);
    selected.formRef = 'main';
    selected.actions = view.allowedActions.map((id) => stageAction(view, id));
    selected.enable = selected.actions.some((a) => a.enable);
    const forms = { main: view };
    for (const [index, binding] of (view.boundForms ?? []).entries()) {
        const ref = 'extra-' + index;
        forms[ref] = binding;
        stage(binding.nodeKey, binding.title, 'recorded').extraFormRefs.push(ref);
    }
    const sample = {
        id: view.sampleId,
        instanceId: view.instanceId,
        expectedVersion: view.expectedVersion,
        selectedStageId: view.nodeKey,
        infos: [...infos.values()],
        forms,
    };
    return { sample, selected };
}
function stageSections(overview) {
    const active = (n) => n.status === 'active' || n.status === 'needs_rework';
    const visible = overview.infos.filter((n) => n.display);
    const current = visible.filter(active);
    return [
        { title: '当前办理', rows: current },
        { title: current.length ? '其他环节' : '流程环节', rows: visible.filter((n) => !active(n)) },
    ].filter((section) => section.rows.length);
}
function expandedForms(summary, stageId, detail, historyPage = 1) {
    if (!detail ||
        detail.id !== summary.id ||
        detail.instanceId !== summary.instanceId ||
        detail.expectedVersion !== summary.expectedVersion ||
        detail.definitionVersionId !== summary.definitionVersionId ||
        detail.selectedStageId !== stageId ||
        detail.historyPage !== historyPage ||
        detail.blind !== summary.blind ||
        detail.archived !== summary.archived)
        throw new Error('流程已更新，请刷新后查看');
    const stage = detail.infos.find((n) => n.display && n.id === stageId);
    if (!stage)
        throw new Error('环节已变更，请刷新后查看');
    const refs = stage.formRef ? [stage.formRef, ...stage.extraFormRefs] : stage.extraFormRefs;
    return refs.map((ref) => {
        const form = detail.forms[ref];
        if (!form)
            throw new Error('资料加载失败，请重试');
        return form;
    });
}
function reviewChoice(key, value) {
    if (['quality_result', 'qc_passed'].includes(key))
        return value === 'yes' ? '合格' : '不合格';
    if (key === 'supplier_risk_free')
        return value === 'no' ? '有风险' : '无风险';
    if (key === 'credentials_complete')
        return value === 'yes' ? '齐全' : '不齐全';
    return exports.workflowChoices[value] ?? value;
}
exports.meetingChoices = [
    { value: 'selected', label: '定品' }, { value: 'keep_sample', label: '留样' }, { value: 'eliminated', label: '淘汰' },
];
