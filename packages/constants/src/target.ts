export const productionTarget = {
  appId: 'wx0d1335302a36aa18',
  envId: 'combined-pony-d8g6eu28363d20b29',
  functionName: 'sencheWarehouse',
  apiOrigin: 'https://senche-warehouse-preview-362204-5-1258390258.sh.run.tcloudbase.com',
  adminUrl: 'https://senche.space/mini',
  previewAdminUrl: 'https://admin-next.senche.space/mini',
  legacyWarehouseOrigin: 'https://cloud1-d1gwqdgc1e2160a77-1501872177.ap-shanghai.app.tcloudbase.com',
} as const;

export type ProductionTarget = typeof productionTarget;
