export const permissionCode = {
  inboundReceive: 'inbound:receive',
  mpAllowlistManage: 'mp:allowlist:manage',
  mpAllowlistView: 'mp:allowlist:view',
  sampleRecordCreate: 'sample:record:create',
  sysMenuManage: 'sys:menu:manage',
  sysRoleManage: 'sys:role:manage',
  sysUserManage: 'sys:user:manage',
  warehouseSupplierManage: 'warehouse:supplier:manage',
} as const;

export type PermissionCode = typeof permissionCode[keyof typeof permissionCode];
