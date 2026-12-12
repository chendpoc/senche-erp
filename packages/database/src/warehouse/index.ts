export declare const {
  bindReadPrincipal, canTakeDuty, canReadSample, current, log, mayViewSensitive, stripSensitiveResult,
  typeShared, typeVisible, typeSelectable, typeCategory, batchTypeReadable,
  text, assert, int, CATEGORIES, parcel, mint, key, sheetName, categoryCatalog, selectedCategory,
  createWarehouseApi, validateState, snapshot, onsiteOperationId, onsitePhase,
}: ReturnType<typeof require>;

{
  const { bindReadPrincipal, canTakeDuty, canReadSample, current, log, mayViewSensitive,
    stripSensitiveResult, typeShared, typeVisible, typeSelectable, typeCategory,
    batchTypeReadable } = require('./access.ts');
  const { text, assert, int, CATEGORIES, parcel, mint, key, sheetName } = require('./core.ts');
  const { categoryCatalog, selectedCategory } = require('./categories.ts');
  const { createWarehouseApi } = require('./api.ts');
  const { validateState } = require('./validation.ts');
  const { snapshot } = require('./views.ts');
  const { onsiteOperationId, onsitePhase } = require('./onsite.ts');

  module.exports = { bindReadPrincipal, canTakeDuty, canReadSample, mayViewSensitive, sheetName, categoryCatalog, selectedCategory, text, assert, int, CATEGORIES, createWarehouseApi, validateState, snapshot, parcel, mint, key, current, log, stripSensitiveResult, typeShared, typeVisible, typeSelectable, typeCategory, batchTypeReadable, onsiteOperationId, onsitePhase };
}
