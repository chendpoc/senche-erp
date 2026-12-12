import * as warehouseModule from './warehouse/index.ts';

const warehouse = ('default' in warehouseModule ? warehouseModule.default : warehouseModule) as typeof warehouseModule;
// Warehouse actions use named ESM imports. The same implementation also runs in the simulator.
export const {
  bindReadPrincipal, canTakeDuty, canReadSample, current, log, mayViewSensitive, stripSensitiveResult,
  typeShared, typeVisible, typeSelectable, typeCategory, batchTypeReadable,
  text, assert, int, CATEGORIES, parcel, mint, key, sheetName, categoryCatalog, selectedCategory,
  createWarehouseApi, validateState, snapshot, onsiteOperationId, onsitePhase,
} = warehouse;
