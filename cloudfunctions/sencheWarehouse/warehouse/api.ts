import type { CategoryCommand, ExceptionInput, OnsiteInput, SampleInput, ShelfCommand, WarehouseState, WarehouseType } from './types.ts';
const { text, clone } = require('./core.ts') as import('./core.ts').Core;
const assert: import('./core.ts').Core['assert'] = require('./core.ts').assert;
const { readGrants, current, admin, canReadSample, mayViewSensitive, own, presentedUser } = require('./access.ts') as import('./access.ts').Access;
const { maintainCategory } = require('./categories.ts') as import('./categories.ts').Categories;
const { validateState } = require('./validation.ts') as import('./validation.ts').Validation;
const { ONSITE_COMMANDS, onsiteOperationId, findOnsiteResult, applyOnsiteAction } = require('./onsite.ts') as import('./onsite.ts').Onsite;
const onsiteAssert: import('./onsite.ts').Onsite['onsiteAssert'] = require('./onsite.ts').onsiteAssert;
const { snapshot, view, projectLogs } = require('./views.ts') as import('./views.ts').Views;
const { maintainShelf, resolveWarehouseCode } = require('./inventory.ts') as import('./inventory.ts').Inventory;
const { saveSample, addSampleNote, deleteSample, updateType, shipSample } = require('./sample-commands.ts') as import('./sample-commands.ts').SampleCommands;
const { receiveSamples, disposeUnits, openException, addExceptionNote, resolveException, receiveLateArrival,
  shelveLateUnit, correctLateUnit, openUnclaimedParcel, linkParcelException } = require('./receipt-commands.ts') as import('./receipt-commands.ts').ReceiptCommands;
const { setPresentationMode, setSensitiveLock, setNumberPrefix, addUser, handoverUser,
  recordCameraScan, logScan } = require('./admin-commands.ts') as import('./admin-commands.ts').AdminCommands;

function createWarehouseApi(db: () => WarehouseState, persist: (state: WarehouseState) => unknown) {
  function transaction<Result>(fn: (state: WarehouseState) => Result): Result {
    const original = db();
    const candidate = clone(original);
    const actor = current(candidate);
    const grant = readGrants.get(current(original));
    if (grant) readGrants.set(actor, grant);
    const result = fn(candidate);
    validateState(candidate); persist(candidate);
    return clone((result === undefined ? { success: true } : result) as Result);
  }
  const api = {
    getSnapshot: async () => snapshot(db()),
    applyOnsiteAction: async (input: OnsiteInput) => {
      onsiteAssert(input && Object.hasOwn(ONSITE_COMMANDS, input.command) &&
        input.operationId === onsiteOperationId(input.sampleId, input.command) && typeof input.digest === 'string',
      'INVALID', '现场办理参数无效。');
      return findOnsiteResult(db(), input) || transaction(state => applyOnsiteAction(state, input));
    },
    getOnsiteActionResult: async (input: OnsiteInput) => {
      onsiteAssert(input && typeof input.sampleId === 'string', 'INVALID', '现场办理参数无效。');
      return findOnsiteResult(db(), input);
    },
    getSampleSheet: async (id: string) => {
      const state = db(); const user = current(state);
      const sample = state.samples.find((item) => item.id === id && canReadSample(item, user));
      const sheet = sample && sample.sheet;
      assert(sheet && (mayViewSensitive(state, user) || sheet.visibility === 'public'), '没有可查看的信息表');
      return { name: sheet.name, fileId: sheet.fileId };
    },
    maintainCategory: async (command: CategoryCommand) => transaction(state => maintainCategory(state, command)),
    maintainShelf: async (command: ShelfCommand) => transaction(state => maintainShelf(state, command)),
    getSample: async (id: string, options?: { view?: string }) => {
      const state = db(); const user = current(state);
      const raw = state.samples.find((value) => value.id === id);
      if (!canReadSample(raw, user)) return null;
      if (options?.view === 'detailPage' && state.presentationMode === true) {
        const { name, code, brand, spec, category, sellingPoints } = raw!;
        const images = (raw!.images || []).filter((_, index) => raw!.imageKinds?.[index] === '样品实拍');
        return clone({ presentationMode: true, sample: { name, code, brand, spec, category, sellingPoints,
          images, imageKinds: images.map(() => '样品实拍') } });
      }
      const sample = view(state, raw!);
      return clone({ presentationMode: state.presentationMode === true, sample, units: sample.units, exceptions: sample.exceptions, receipts: sample.receipts, logs: own(state, raw!) ? projectLogs(state, state.logs.filter((entry) => entry.sampleId === id)) : [], shelves: state.shelves.filter(shelf => !shelf.deleted), user: presentedUser(state, current(state)) });
    },
    saveSample: async (fields: SampleInput, id?: string) => transaction(state => saveSample(state, fields, id)),
    addSampleNote: async (id: string, note: unknown) => transaction(state => addSampleNote(state, id, note)),
    deleteSample: async (id: string) => transaction(state => deleteSample(state, id)),
    setPresentationMode: async (enabled: unknown) => transaction(state => setPresentationMode(state, enabled)),
    setSensitiveLock: async (locked: unknown, previous: unknown) => transaction(state => setSensitiveLock(state, locked, previous)),
    setNumberPrefix: async (kind: string, previous: unknown, value: unknown) => transaction(state => setNumberPrefix(state, kind, previous, value)),
    updateType: async (id: string, fields: Partial<Pick<WarehouseType, 'archived' | 'visibility'>>) => transaction(state => updateType(state, id, fields)),
    shipSample: async (id: string) => transaction(state => shipSample(state, id)),
    receiveSamples: async (entries: Array<Record<string, unknown>>, commandId: unknown) => transaction(state => receiveSamples(state, entries, commandId)),
    receiptResult: async (commandId: unknown) => {
      const state = db(); admin(state);
      assert(text(commandId), '缺少操作编号');
      const record = state.commands[`${current(state).id}:${text(commandId)}`];
      if (record) return clone({ status: 'found', result: record.result });
      const mine = state.receipts.some((receipt) => receipt.commandBy === current(state).id && receipt.commandId === text(commandId));
      return { status: mine ? 'inconsistent' : 'absent' };
    },
    disposeUnits: async (sampleId: string, unitIds: string[], action: string, reason: unknown, destination: unknown) => transaction(state => disposeUnits(state, sampleId, unitIds, action, reason, destination)),
    openException: async (sampleId: string, fields: ExceptionInput) => transaction(state => openException(state, sampleId, fields)),
    addExceptionNote: async (id: string, note: unknown) => transaction(state => addExceptionNote(state, id, note)),
    resolveException: async (id: string, fields: Record<string, unknown>) => transaction(state => resolveException(state, id, fields)),
    receiveLateArrival: async (sampleId: string, fields: Record<string, unknown>) => transaction(state => receiveLateArrival(state, sampleId, fields)),
    shelveLateUnit: async (sampleId: string, unitId: string, shelfId: string) => transaction(state => shelveLateUnit(state, sampleId, unitId, shelfId)),
    correctLateUnit: async (sampleId: string, unitId: string, expectedStatus: string, reason: unknown) => transaction(state => correctLateUnit(state, sampleId, unitId, expectedStatus, reason)),
    openUnclaimedParcel: async (fields: ExceptionInput) => transaction(state => openUnclaimedParcel(state, fields)),
    linkParcelException: async (id: string, sampleId: string) => transaction(state => linkParcelException(state, id, sampleId)),
    addUser: async (fields: Record<string, unknown>) => transaction(state => addUser(state, fields)),
    handoverUser: async (sourceId: string, targetId: string) => transaction(state => handoverUser(state, sourceId, targetId)),
    resolveCode: async (code: unknown) => resolveWarehouseCode(db(), code),
    recordCameraScan: async (kind: string, objectId: string, memberId: string, requestId: unknown) => transaction(state => recordCameraScan(state, kind, objectId, memberId, requestId)),
    logScan: async (id: string) => transaction(state => logScan(state, id)),
  };
  return api;
}

module.exports = { createWarehouseApi };
