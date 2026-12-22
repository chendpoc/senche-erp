export declare const workflowActionLabels: {
    readonly submit: "提交";
    readonly approve: "通过审批";
    readonly reject: "退回";
    readonly supplement: "补录空项";
    readonly update: "更新信息";
};
export type WorkflowAction = keyof typeof workflowActionLabels;
export declare const workflowChoices: Record<string, string>;
export declare function workflowHistoryAction(nodeKey: string | undefined, action: string, changes?: unknown, orderDecision?: unknown): {
    label: any;
    outcome: string;
};
export declare function emptyWorkflowValue(value: unknown): boolean;
export declare function canWriteWorkflowField(field: {
    permission: string;
    value?: unknown;
}, action: WorkflowAction): boolean;
export declare function workflowVersionConflict(error: unknown): boolean;
export declare function canRetryWorkflowRead(error: {
    status?: number;
    code?: string;
}): boolean;
type EditableField = {
    affectsFields?: boolean;
    field_key: string;
    type: string;
    permission: string;
    value?: unknown;
};
type DraftTask = {
    sampleId: string;
    instanceId: string;
    nodeKey: string;
    activeTaskId?: string;
    taskId?: string;
    formVersionId?: string;
    allowedActions: readonly WorkflowAction[];
    fields: readonly EditableField[];
};
export declare function hasWorkflowTriggerEdits(fields: readonly EditableField[], edits: Record<string, unknown>): any;
type PendingEdits = {
    fields: readonly EditableField[];
    edits: Record<string, unknown>;
};
export type WorkflowDraftRecovery = ReturnType<typeof compareEdits> & {
    pending?: PendingEdits;
};
export declare function reconcileWorkflowPreview(pending: PendingEdits | undefined, fields: readonly EditableField[], action: WorkflowAction): {
    values: Record<string, unknown>;
    conflicts: string[];
    dropped: boolean;
};
export declare function reconcileWorkflowDraft(previous: DraftTask, current: DraftTask, action: WorkflowAction, changes: Record<string, unknown>, pending?: PendingEdits): WorkflowDraftRecovery | undefined;
declare function compareEdits(before: readonly EditableField[], after: readonly EditableField[], action: WorkflowAction, edits: Record<string, unknown>): {
    values: Record<string, unknown>;
    conflicts: string[];
    dropped: boolean;
};
interface ActionContext {
    nodeKey: string;
    definitionId?: string;
    formVersionId?: string;
    history?: readonly unknown[];
    submitBlocked?: string;
}
export interface StageAction {
    id: WorkflowAction;
    label: string;
    enable: boolean;
    blocked?: string;
    requiresComment?: boolean;
    chooseTargets?: boolean;
    decision?: {
        field: string;
        commentOn: string;
    };
}
export declare function stageAction(view: ActionContext, id: WorkflowAction): StageAction;
export declare function workflowApprovalBlocker(nodeKey: string, action: string, values: Record<string, unknown>): "" | "供应商存在风险，不能审核通过" | "供应商资质不齐全，不能审核通过" | "请确认供应商无风险且资质齐全";
export declare function workflowSubmitLabel(view: ActionContext, action: WorkflowAction, values: Record<string, unknown>): any;
export declare function actionNeedsComment(action: StageAction | undefined, decision: unknown, skip?: boolean): boolean;
export declare function workflowOptionAllowed(view: ActionContext, value: string): any;
export interface StageInfo {
    informationTab?: string;
    id: string;
    title: string;
    status: string;
    display: boolean;
    enable?: boolean;
    actions: StageAction[];
    formRef?: string;
    extraFormRefs: string[];
}
export interface SampleStageView<F, S extends StageInfo = StageInfo> {
    id: string;
    instanceId: string;
    expectedVersion: number;
    selectedStageId?: string;
    infos: S[];
    forms: Record<string, F>;
}
interface TaskForm extends ActionContext {
    title: string;
    fields: readonly unknown[];
    allowedActions: readonly WorkflowAction[];
}
interface TaskView extends TaskForm {
    sampleId: string;
    instanceId: string;
    expectedVersion: number;
    status: string;
    activeNodes?: readonly {
        nodeKey: string;
        title: string;
        status: string;
    }[];
    boundForms?: readonly TaskForm[];
}
export declare function personalStages<T extends TaskView>(view: T): {
    sample: {
        id: string;
        instanceId: string;
        expectedVersion: number;
        selectedStageId: string;
        infos: any[];
        forms: any;
    };
    selected: any;
};
export interface ReviewField {
    id: string;
    label: string;
    value: string;
    missing?: boolean;
    files?: {
        id: string;
        label: string;
        mime: string;
        bytes: number;
    }[];
}
export interface ReviewEntry {
    id: string;
    round: number;
    at: string;
    action: string;
    actor: string;
    source?: string;
    note?: string;
    targets?: string[];
    fields: ReviewField[];
}
export interface ReviewForm {
    title: string;
    status?: string;
    fields: ReviewField[];
    history: ReviewEntry[];
}
export interface ReviewStage extends StageInfo {
    statusLabel: string;
    assignee?: string;
    missing: string[];
    next: string[];
    actionable: boolean;
    hasDetails: boolean;
    rounds: number;
    groupId?: string;
}
export interface StageQuery {
    stageKey?: string;
    historyPage?: number;
}
export interface StageOverview extends SampleStageView<ReviewForm, ReviewStage> {
    definitionVersionId: string;
    definitionNumber: number;
    historyPage: number;
    hasMoreHistory: boolean;
    nextStep?: string;
    blind: boolean;
    archived: boolean;
    summary: string;
}
export declare function stageSections(overview: StageOverview): any;
export declare function expandedForms(summary: StageOverview, stageId: string, detail?: StageOverview, historyPage?: number): any;
export declare function reviewChoice(key: string, value: string): any;
export declare const meetingChoices: {
    value: string;
    label: string;
}[];
export {};
