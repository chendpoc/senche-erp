"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.buyerRoleId = exports.clientScope = exports.dataScope = exports.warehouseRole = exports.permissionCode = void 0;
exports.permissionCode = {
    excelTemplateDownload: 'excel:template:download',
    inboundClaim: 'inbound:claim',
    inboundConfirm: 'inbound:confirm',
    inboundReceive: 'inbound:receive',
    sampleVerify: 'sample:verify',
    auditLogView: 'audit:log:view',
    auditLogExport: 'audit:log:export',
    mpAllowlistManage: 'mp:allowlist:manage',
    mpAllowlistView: 'mp:allowlist:view',
    sampleExportXlsx: 'sample:export:xlsx',
    sampleImportXlsx: 'sample:import:xlsx',
    sampleListView: 'sample:list:view',
    samplePresentationView: 'sample:presentation:view',
    sampleRecordCreate: 'sample:record:create',
    sampleRecordDelete: 'sample:record:delete',
    sampleRecordReassign: 'sample:record:reassign',
    sampleRecordSupplement: 'sample:record:supplement',
    sampleRecordUpdate: 'sample:record:update',
    sampleLocationUpdate: 'sample:location:update',
    statsExecView: 'stats:exec:view',
    statsHrView: 'stats:hr:view',
    sysMenuManage: 'sys:menu:manage',
    sysRoleManage: 'sys:role:manage',
    sysUserManage: 'sys:user:manage',
    warehouseCategoryManage: 'warehouse:category:manage',
    warehouseShelfManage: 'warehouse:shelf:manage',
    warehouseSupplierManage: 'warehouse:supplier:manage',
    workflowDefManage: 'workflow:def:manage',
    workflowDefPublish: 'workflow:def:publish',
    workflowNodeApprove: 'workflow:node:approve',
    workflowNodeSubmit: 'workflow:node:submit',
};
exports.warehouseRole = {
    buyer: 'buyer',
    internalBuyer: 'internalBuyer',
    admin: 'admin',
};
exports.dataScope = {
    all: 'ALL',
    self: 'SELF',
    department: 'DEPT',
    departmentAndChild: 'DEPT_AND_CHILD',
    custom: 'CUSTOM',
};
exports.clientScope = {
    web: 'web',
    miniprogram: 'miniprogram',
};
exports.buyerRoleId = {
    internal: 'internal_buyer',
    external: 'external_buyer',
};
