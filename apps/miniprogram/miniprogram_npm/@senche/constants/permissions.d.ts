export declare const permissionCode: {
    readonly excelTemplateDownload: "excel:template:download";
    readonly inboundClaim: "inbound:claim";
    readonly inboundConfirm: "inbound:confirm";
    readonly inboundReceive: "inbound:receive";
    readonly sampleVerify: "sample:verify";
    readonly auditLogView: "audit:log:view";
    readonly auditLogExport: "audit:log:export";
    readonly mpAllowlistManage: "mp:allowlist:manage";
    readonly mpAllowlistView: "mp:allowlist:view";
    readonly sampleExportXlsx: "sample:export:xlsx";
    readonly sampleImportXlsx: "sample:import:xlsx";
    readonly sampleListView: "sample:list:view";
    readonly samplePresentationView: "sample:presentation:view";
    readonly sampleRecordCreate: "sample:record:create";
    readonly sampleRecordDelete: "sample:record:delete";
    readonly sampleRecordReassign: "sample:record:reassign";
    readonly sampleRecordSupplement: "sample:record:supplement";
    readonly sampleRecordUpdate: "sample:record:update";
    readonly sampleLocationUpdate: "sample:location:update";
    readonly statsExecView: "stats:exec:view";
    readonly statsHrView: "stats:hr:view";
    readonly sysMenuManage: "sys:menu:manage";
    readonly sysRoleManage: "sys:role:manage";
    readonly sysUserManage: "sys:user:manage";
    readonly warehouseCategoryManage: "warehouse:category:manage";
    readonly warehouseShelfManage: "warehouse:shelf:manage";
    readonly warehouseSupplierManage: "warehouse:supplier:manage";
    readonly workflowDefManage: "workflow:def:manage";
    readonly workflowDefPublish: "workflow:def:publish";
    readonly workflowNodeApprove: "workflow:node:approve";
    readonly workflowNodeSubmit: "workflow:node:submit";
};
export type PermissionCode = typeof permissionCode[keyof typeof permissionCode];
export declare const warehouseRole: {
    readonly buyer: "buyer";
    readonly internalBuyer: "internalBuyer";
    readonly admin: "admin";
};
export declare const dataScope: {
    readonly all: "ALL";
    readonly self: "SELF";
    readonly department: "DEPT";
    readonly departmentAndChild: "DEPT_AND_CHILD";
    readonly custom: "CUSTOM";
};
export declare const clientScope: {
    readonly web: "web";
    readonly miniprogram: "miniprogram";
};
export type DataScope = typeof dataScope[keyof typeof dataScope];
export type ClientScope = typeof clientScope[keyof typeof clientScope];
export declare const buyerRoleId: {
    readonly internal: "internal_buyer";
    readonly external: "external_buyer";
};
export type WarehouseRole = typeof warehouseRole[keyof typeof warehouseRole];
