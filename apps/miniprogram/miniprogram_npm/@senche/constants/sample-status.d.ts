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
