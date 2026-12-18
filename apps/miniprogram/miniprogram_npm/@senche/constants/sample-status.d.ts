export declare const deliveryMode: {
    readonly courier: "courier";
    readonly onsite: "onsite";
};
export type DeliveryMode = typeof deliveryMode[keyof typeof deliveryMode];
export declare const sampleStatus: {
    readonly onsite: "onsite";
    readonly pending: "pending";
    readonly transit: "transit";
    readonly stored: "stored";
};
export declare const sampleStatusLabels: {
    readonly onsite: "现场提报 · 未入库";
    readonly pending: "待寄出";
    readonly transit: "运输中";
    readonly stored: "核收结算";
};
export declare const onsitePhase: {
    readonly awaitingReceipt: "awaitingReceipt";
    readonly awaitingStock: "awaitingStock";
    readonly needsReview: "needsReview";
    readonly stocked: "stocked";
};
export type OnsitePhase = typeof onsitePhase[keyof typeof onsitePhase];
export declare const onsitePhaseLabels: {
    readonly awaitingReceipt: "待管理员收样";
    readonly awaitingStock: "已收样，未入库";
    readonly needsReview: "待核对";
    readonly stocked: "现场已入库";
};
export type SampleStatus = keyof typeof sampleStatus;
export declare const sampleReviewLabels: {
    readonly draft: "草稿";
    readonly pending: "待审核";
    readonly approved: "审核通过";
};
export declare const preparationLabels: {
    readonly unselected: "待初筛";
    readonly preparing: "初筛通过 · 准备中";
    readonly ready: "待上会";
    readonly reselect: "待重新初筛";
    readonly eliminated: "选品淘汰";
};
export declare function preparationLabel(status: keyof typeof preparationLabels, canReady?: boolean): "待初筛" | "初筛通过 · 准备中" | "待上会" | "待重新初筛" | "选品淘汰" | "初筛通过" | "";
export declare const meetingDecisionLabels: {
    readonly keep_sample: "留样";
    readonly selected: "定品";
    readonly eliminated: "产品会淘汰";
};
export declare function receiptLabel(state: string, outcome?: string | null): string;
export declare const receiptQr: (id: string) => string;
export interface BatchFormTemplate {
    id: string;
    title: string;
    fields: {
        field_key: string;
        label: string;
        type: 'short_text' | 'long_text' | 'number' | 'decimal' | 'date' | 'select' | 'multi_select';
        validation?: {
            required?: boolean;
            min?: number;
            max?: number;
            options?: string[];
            placeholder?: string;
        };
    }[];
}
export interface IntakeProgress {
    receiptForm?: BatchFormTemplate | null;
    inspectionForm?: BatchFormTemplate | null;
    label: string;
    ready: boolean;
    missing?: string[] | null;
    categoryRequired: boolean;
    waitingForOthers: boolean;
    edit: boolean;
    receive: boolean;
    confirm: boolean;
    forms: {
        title: string;
        done: boolean;
        required: boolean;
        nodeKey: string;
        taskId: string;
        formVersionId?: string;
    }[];
    batches: {
        id: string;
        quantity: number;
        outcome: string;
    }[];
}
export interface IntakeRow {
    title: string;
    status: string;
    done: boolean;
    action?: 'edit' | 'form' | 'receive' | 'inspect' | 'confirm';
    button?: string;
    batchId?: string;
    form?: IntakeProgress['forms'][number];
}
export declare function intakeRows(p: IntakeProgress, review?: string): IntakeRow[];
export declare const inventoryStatusLabels: {
    readonly not_stocked: "未入库";
    readonly stored: "已入库";
};
export declare const inventoryStatusOptions: any;
interface SampleListStatus {
    selectionLabel?: string;
    selectionStage?: string;
    meetingOutcome?: string | null;
    intake?: {
        label: string;
    } | null;
    preparationStatus?: keyof typeof preparationLabels;
    preparationLabel?: string;
    reviewStatus?: keyof typeof sampleReviewLabels;
    inventoryStatus?: string;
}
export declare function sampleListStage(sample: SampleListStatus): string;
export declare const meetingOutcomeLabels: {
    readonly selected: "产品会通过（定品）";
    readonly returned: "产品会打回";
    readonly keep_sample: "产品会留样";
    readonly eliminated: "产品会淘汰";
};
export declare function sampleStageMatches(sample: SampleListStatus, filter: string): boolean;
export declare function sampleListStageOptions(samples: SampleListStatus[], selected?: string): any[];
export declare function sampleReceiptCandidate(sample: {
    status: string;
    selectionStage?: string;
}): any;
export {};
