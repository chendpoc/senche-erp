const apiOrigin = 'https://senche-warehouse-preview-362204-5-1258390258.sh.run.tcloudbase.com';

export const productionTarget = {
  appId: 'wx0d1335302a36aa18',
  envId: 'combined-pony-d8g6eu28363d20b29',
  functionName: 'sencheWarehouse',
  apiOrigin,
  adminUrl: `${apiOrigin}/mini`,
} as const;

export type ProductionTarget = typeof productionTarget;
