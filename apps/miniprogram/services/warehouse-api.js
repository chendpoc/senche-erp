const server = require('./server-api');
const config = require('../config/cloudbase');
const { preparePhoto } = require('./sample-photo');
const { permissionCode } = require('../miniprogram_npm/@senche/constants/permissions');
const { deliveryMode } = require('../miniprogram_npm/@senche/constants/sample-status');

let snapshot;
const unsupported = () => { throw Object.assign(new Error('该操作已移出当前样品台账范围'), { code: 'ACTION_UNKNOWN', status: 400 }); }
const role = (roles, current) => roles.includes('super_admin') || roles.includes('warehouse_manager') || roles.includes('warehouse_operator')
  ? 'admin' : roles.includes('internal_buyer') ? 'internalBuyer' : 'buyer';
function currentUser() {
  const user = server.currentUser() || { id: '', name: '' };
  const roles = server.roleIds();
  return { ...user, role: role(roles, user), sampleExport: server.hasPerm(permissionCode.sampleExportXlsx),
    sensitiveView: roles.some(id => id === 'super_admin' || id === 'warehouse_manager') };
}
function mapSample(row) {
  const material = row.material || {};
  const category = snapshot?.categories?.find(item => item.id === row.categoryId);
  const shelf = snapshot?.shelves?.find(item => item.id === row.shelfId);
  return {
    id: row.id, code: row.productCode || row.code, productCode: row.productCode, qrCode: row.qrCode,
    name: row.name, status: row.status, deliveryMode: row.deliveryMode, categoryId: row.categoryId,
    category: category ? [category.name] : [], typeId: row.categoryId, typeCode: category?.codePrefix || category?.code || '',
    submitterId: row.submitterId || '', ownerId: row.ownerId || '', submitterName: row.submitterName || row.submitterId || '', ownerName: row.ownerName || row.ownerId || '',
    supplierId: row.supplierId, supplier: row.supplier || snapshot?.suppliers?.find(item => item.id === row.supplierId)?.name || '',
    quantity: material.quantity ?? 0, cost: material.referencePrice, spec: material.parameters || '',
    description: material.notes || '', sellingPoints: '', factoryEndorsement: material.factoryEndorsement || '',
    capacity: material.capacity || '', images: material.productImages || [], imageUrls: material.productImages || [],
    qualifications: material.qualifications || [], shelfId: row.shelfId || '', shelfName: shelf?.name || '',
    tags: row.tags || [], verified: row.verified === true, verifiedAt: row.verifiedAt, verifiedBy: row.verifiedBy,
    carrier: row.carrier || '', trackingNo: row.trackingNumber || '', version: row.version,
    canEdit: server.hasPerm(permissionCode.sampleRecordUpdate), canReceive: server.hasPerm(permissionCode.inboundReceive),
    canLocation: server.hasPerm(permissionCode.sampleLocationUpdate),
    canShip: false, canDelete: server.hasPerm(permissionCode.sampleRecordDelete),
    canVerify: server.hasPerm(permissionCode.sampleVerify) && ['stored', 'sealed'].includes(row.status),
    deleted: Boolean(row.archivedAt), archived: Boolean(row.archivedAt),
    remainingQuantity: row.status === 'stored' || row.status === 'sealed' ? 0 : (material.quantity ?? 0),
    stockQuantity: row.status === 'stored' ? (material.quantity ?? 0) : 0,
    logisticsVisible: false, shortCloseSnapshot: false, units: [], receipts: [],
  };
}
async function receiptRows(sampleId) {
  const result = await server.call('inbound/receipts?sampleId=' + encodeURIComponent(sampleId) + '&limit=200');
  return result.rows.map(row => ({
    ...row, shelfId: row.original_shelf_id || '',
    shelfName: snapshot?.shelves?.find(shelf => shelf.id === row.original_shelf_id)?.name || '',
    receivedAt: row.confirmed_at || row.received_at,
    receiver: row.confirmed_by || row.received_by || '',
  }));
}
function withReceiptSummary(sample, receipts) {
  const confirmed = receipts.filter(row => row.state === 'confirmed')
    .sort((a, b) => String(a.receivedAt).localeCompare(String(b.receivedAt)));
  const receivedQuantity = confirmed.reduce((total, row) => total + Number(row.quantity || 0), 0);
  const latest = confirmed.at(-1);
  return {
    ...sample, receipts, receivedQuantity,
    remainingQuantity: Math.max(0, Number(sample.quantity || 0) - receivedQuantity),
    stockQuantity: receivedQuantity,
    receipt: latest ? { ...latest, quantity: latest.quantity } : undefined,
  };
}
/** @typedef {import('./contracts').WarehouseSnapshot} WarehouseSnapshot */
/**
 * 拉取工作台快照。分类原始 parentId 允许为 null，页面选择器统一经 catalogOptions 归一化。
 * @returns {Promise<WarehouseSnapshot>}
 */
async function getSnapshot() {
  const [samplePage, categories, suppliers, shelves] = await Promise.all([
    server.call('samples?pageSize=200'),
    server.call('master/categories/lookup'),
    server.call('master/suppliers/lookup'),
    server.call('master/shelves/lookup'),
  ]);
  const user = currentUser();
  if (!server.hasPerm(permissionCode.sampleRecordCreate)) clearPrivateSlots(user.id);
  if (!user.sensitiveView) sanitizePrivateSlots(user.id);
  const base = { categories: categories.rows, suppliers: suppliers.rows };
  const shelfRows = shelves.rows.map(shelf => ({ ...shelf, count: 0, stockQuantity: 0 }));
  snapshot = { ...base, shelves: shelfRows };
  const samples = samplePage.rows.map(mapSample);
  for (const shelf of shelfRows) {
    shelf.count = samples.filter(sample => sample.shelfId === shelf.id).length;
    shelf.stockQuantity = shelf.count;
  }
  let archivedSamples = [];
  if (server.hasPerm(permissionCode.sampleRecordDelete))
    archivedSamples = (await server.call('samples/pool?pageSize=200')).rows.map(mapSample);
  let logs = [];
  if (server.hasPerm(permissionCode.auditLogView)) {
    const audit = await server.call('audit?pageSize=50');
    logs = audit.rows.map(row => ({ id: row.id, sampleId: row.objectId || '', action: row.action,
      text: row.action, time: row.createdAt, actor: row.actorName || row.actorId || '' }));
  }
  const state = {
    user, permissions: server.permissions(), samples, archivedSamples,
    shelves: shelfRows, categories: categories.rows, suppliers: suppliers.rows, types: categories.rows.map(category => ({
      ...category, spec: '', selectable: true, archived: false, visibility: 'public', ownerId: user.id,
    })),
    categoryNodes: categories.rows.map(category => ({ ...category, label: category.name, path: [category.name] })),
    logs, counts: {
      total: samples.length, pending: samples.filter(sample => sample.status === 'pending').length,
      transit: samples.filter(sample => sample.status === 'transit').length,
      stored: samples.filter(sample => sample.status === 'stored').length,
      mine: samples.filter(sample => sample.ownerId === user.id).length,
      stock: samples.filter(sample => sample.status === 'stored').length,
    },
    workspace: { id: config.workspaceId, memberId: user.id, accountId: user.id },
    createProtocol: 2, presentationMode: false, batchGroups: [], typesMap: {}, tasks: [],
    parcels: [], unclaimedExceptions: [], createPaused: false,
  };
  snapshot = state;
  return state;
}
async function getSample(sampleId) {
  const [row, receipts] = await Promise.all([
    server.call('samples/' + encodeURIComponent(sampleId)), receiptRows(sampleId),
  ]);
  const sample = withReceiptSummary(mapSample(row), receipts);
  const user = currentUser();
  let logs = [];
  if (server.hasPerm(permissionCode.auditLogView)) {
    const audit = await server.call('audit?objectId=' + encodeURIComponent(sampleId) + '&pageSize=100');
    logs = audit.rows.map(item => ({ id: item.id, sampleId, action: item.action, text: item.action,
      time: item.createdAt, actor: item.actorName || item.actorId || '' }));
  }
  return { ...sample, sample, user, logs, shelves: snapshot?.shelves || [], units: [], receipts };
}
function createBody(fields) {
  const supplier = snapshot?.suppliers?.find(row => row.id === fields.supplierId || row.name === fields.supplier);
  return {
    name: fields.name, supplierId: supplier?.id || fields.supplierId,
    categoryId: fields.categoryId || fields.typeId, deliveryMode: fields.deliveryMode || deliveryMode.courier,
    ...(fields.deliveryMode !== deliveryMode.onsite && fields.carrier && fields.trackingNo
      ? { carrier: fields.carrier, trackingNumber: fields.trackingNo } : {}),
    material: {
      quantity: Number(fields.quantity), referencePrice: fields.cost === '' || fields.cost === undefined ? undefined : Number(fields.cost),
      productImages: fields.images || [], parameters: fields.spec ?? '',
      factoryEndorsement: fields.factoryEndorsement ?? undefined, qualifications: fields.qualifications || [],
      capacity: fields.capacity ?? undefined, notes: fields.notes ?? fields.description ?? fields.remark,
    },
  };
}
async function saveSample(fields, sampleId, requestId, options) {
  const body = createBody(fields);
  const data = sampleId
    ? await server.call('samples/' + encodeURIComponent(sampleId), { method: 'PATCH', key: requestId, body: {
      version: fields.version, name: body.name, supplierId: body.supplierId, categoryId: body.categoryId,
      ...(body.carrier ? { carrier: body.carrier, trackingNumber: body.trackingNumber } : {}),
      ...body.material,
      referencePrice: fields.cost === '' ? null : body.material.referencePrice,
      ...(server.hasPerm(permissionCode.sampleLocationUpdate) ? {
        shelfId: fields.shelfId || undefined,
        ...(fields.status && ['stored', 'sealed'].includes(fields.status) ? { status: fields.status } : {}),
      } : {}),
      tags: fields.tags || [],
      ...(options?.verify === true && fields.verified === true && server.hasPerm(permissionCode.sampleVerify)
        ? { verified: true } : {}),
    } })
    : await server.call('samples', { method: 'POST', key: requestId, body });
  return { id: data.id, status: 'committed', canOpen: true, scope: snapshot?.workspace, createProtocol: 2 };
}
async function registerReceipts(rows, commandId) {
  const result = [];
  for (const row of rows) {
    const receipt = await server.call('inbound/receipts', { method: 'POST', key: commandId + ':' + row.id,
      body: { sampleId: row.id, quantity: row.quantity, note: row.note || undefined, state: 'pending' } });
    result.push({ id: row.id, receiptBatchId: receipt.id, version: receipt.version, shelfId: row.shelfId, quantity: row.quantity,
      expectedQuantity: row.expectedQuantity, manufacturedOn: row.manufacturedOn, expiresOn: row.expiresOn });
  }
  return result;
}
async function confirmReceipts(rows, commandId) {
  const result = [];
  for (const row of rows) {
    await server.call('inbound/confirm', { method: 'POST', key: commandId + ':' + row.id + ':confirm',
      body: { receiptBatchId: row.receiptBatchId, version: row.version, shelfId: row.shelfId,
        manufacturedOn: row.manufacturedOn, expiresOn: row.expiresOn } });
    result.push({ id: row.id,
      remainingQuantity: Math.max(0, Number(row.expectedQuantity ?? row.quantity) - Number(row.quantity)),
      stockQuantity: row.quantity });
  }
  return result;
}
async function maintainCategory(command) {
  const body = { name: command.name, parentId: command.parentId || undefined };
  if (command.operation === 'add') return server.call('master/categories', { method: 'POST', body });
  const current = await server.call('master/categories/' + command.id);
  if (command.operation === 'rename') return server.call('master/categories/' + command.id, { method: 'PATCH', body: { ...body, version: current.version } });
  return server.call('master/categories/' + command.id, { method: 'DELETE', body: { version: current.version } });
}
async function maintainShelf(command) {
  const body = { name: command.name, code: command.code || command.name.toUpperCase().replace(/[^A-Z0-9_-]/g, '-').slice(0, 64) };
  if (command.operation === 'add') return server.call('master/shelves', { method: 'POST', body });
  const current = await server.call('master/shelves/' + command.id);
  if (command.operation === 'rename') return server.call('master/shelves/' + command.id, { method: 'PATCH', body: { ...body, version: current.version } });
  return server.call('master/shelves/' + command.id, { method: 'DELETE', body: { version: current.version } });
}
async function resolveCode(code, presentation = false) {
  const result = await server.call('qrcode/resolve?code=' + encodeURIComponent(code) + '&mode=' + (presentation ? 'presentation' : 'normal'));
  return { kind: 'sample', sampleId: result.sample.id, presentation: Boolean(presentation), resolved: result };
}
async function exportSamplesXlsx(query) {
  const params = [];
  if (query?.sampleIds?.length) params.push('sampleIds=' + encodeURIComponent(query.sampleIds.join(',')));
  if (query?.categoryId) params.push('categoryId=' + encodeURIComponent(query.categoryId));
  if (query?.supplierId) params.push('supplierId=' + encodeURIComponent(query.supplierId));
  const file = await server.download('excel/ledger' + (params.length ? '?' + params.join('&') : ''), '样品台账.xlsx');
  const fs = wx.getFileSystemManager();
  const base64 = fs.readFileSync(file.path, 'base64');
  const bytes = fs.statSync(file.path).size;
  const count = (snapshot?.samples || []).filter(sample =>
    (!query?.sampleIds?.length || query.sampleIds.includes(sample.id)) &&
    (!query?.categoryId || sample.categoryId === query.categoryId) &&
    (!query?.supplierId || sample.supplierId === query.supplierId)).length;
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, '').slice(0, 14);
  return { ...file, fileName: '样品台账_' + stamp + '.xlsx', bytes, base64, count, revision: 1 };
}
async function uploadImages(paths, uploaded, beforeSend, getCanvas, context) {
  const files = [];
  const requestId = context?.requestId;
  const sampleId = context?.sampleId;
  const scope = context?.scope;
  for (const path of paths) {
    if (/^material\//.test(path)) { files.push(path); continue; }
    if (uploaded.has(path)) { files.push(uploaded.get(path)); continue; }
    // Prepare once for both channels: the direct channel needs a JPG/PNG within 5 MB, and the base64
    // fallback needs the same file re-encoded under 512 KiB. Only produce the fallback encoding on demand.
    const direct = await preparePhoto(path, getCanvas, beforeSend, true);
    const fileId = await server.uploadPhoto({
      filePath: direct,
      base64: () => preparePhoto(path, getCanvas, beforeSend, false),
      mime: 'image/jpeg',
      requestId, sampleId, scope, beforeSend,
    });
    uploaded.set(path, fileId);
    files.push(fileId);
  }
  return files;
}
function draftKey(expected) {
  return 'senche.draft.' + expected.user.id + '.' + (expected.draftTypeId || '');
}
function withoutSensitive(form) {
  if (!form) return form;
  const safe = { ...form };
  delete safe.cost; delete safe.contact; delete safe.sheet; delete safe.sheetChange;
  safe.sensitiveVisible = false;
  return safe;
}
function clearPrivateSlots(userId) {
  if (!userId) return;
  try {
    const keys = wx.getStorageInfoSync().keys;
    for (const key of keys) {
      if (key.startsWith('senche.draft.' + userId + '.') || key.startsWith('senche.pending.') && key.includes('.' + userId + '.'))
        wx.removeStorageSync(key);
    }
  } catch { /* Storage cleanup is retried on the next authorized snapshot. */ }
}
function sanitizePrivateSlots(userId) {
  if (!userId) return;
  try {
    const keys = wx.getStorageInfoSync().keys;
    for (const key of keys) {
      const draft = key.startsWith('senche.draft.' + userId + '.');
      const pending = key.startsWith('senche.pending.') && key.includes('.' + userId + '.');
      if (!draft && !pending) continue;
      const value = wx.getStorageSync(key);
      if (!value || typeof value !== 'object') continue;
      if (draft) {
        wx.setStorageSync(key, withoutSensitive(value));
      } else {
        const fields = value.fields;
        const sensitiveHidden = value.sensitiveHidden === true || Boolean(fields?.cost || fields?.contact || fields?.sheet || fields?.sheetChange);
        wx.setStorageSync(key, { ...value, fields: withoutSensitive(fields), sensitiveHidden });
      }
    }
  } catch { /* Storage cleanup is retried on the next authorized snapshot. */ }
}
function draftAccess(expected) {
  const current = currentUser();
  if (expected?.user?.id !== current.id || !server.hasPerm(permissionCode.sampleRecordCreate)) {
    if (expected?.user?.id) clearPrivateSlots(expected.user.id);
    return false;
  }
  return true;
}
function pendingKey(scope) {
  return 'senche.pending.' + [scope.appId || config.appId, scope.id, scope.memberId, scope.accountId].join('.');
}
function pendingEntry(scope) {
  if (!scope || scope.memberId !== currentUser().id || !server.hasPerm(permissionCode.sampleRecordCreate)) return null;
  try {
    const entry = wx.getStorageSync(pendingKey(scope)) || null;
    if (!entry || currentUser().sensitiveView) return entry;
    return { ...entry, fields: withoutSensitive(entry.fields),
      sensitiveHidden: entry.sensitiveHidden === true || Boolean(entry.fields?.cost || entry.fields?.contact || entry.fields?.sheet || entry.fields?.sheetChange) };
  } catch { return null; }
}
async function operationResult(requestId) {
  return server.call('operations/' + encodeURIComponent(requestId));
}
const api = {
  ...server, getSnapshot, getSample, saveSample, registerReceipts, confirmReceipts, maintainCategory, maintainShelf, uploadImages,
  logout: () => server.logout(),
  loginPhone: code => server.bindSession(code),
  receiptResult: async (commandId, rows = []) => {
    if (!rows.length) return { status: 'absent' };
    const registered = await Promise.all(rows.map(row => operationResult(commandId + ':' + row.id)));
    const found = registered.filter(row => row.status === 'found');
    if (!found.length) return { status: 'absent' };
    if (found.length !== rows.length) return { status: 'inconsistent' };
    const batches = registered.map((reply, index) => ({
      id: rows[index].id, receiptBatchId: reply.result.id, version: reply.result.version,
      shelfId: rows[index].shelfId, quantity: reply.result.quantity, expectedQuantity: rows[index].expectedQuantity,
      manufacturedOn: rows[index].manufacturedOn, expiresOn: rows[index].expiresOn,
    }));
    const confirmed = await Promise.all(rows.map(row => operationResult(commandId + ':' + row.id + ':confirm')));
    if (confirmed.every(row => row.status === 'found')) return { status: 'found', phase: 'done',
      result: batches.map(row => ({ ...row,
        remainingQuantity: Math.max(0, Number(row.expectedQuantity ?? row.quantity) - Number(row.quantity)),
        stockQuantity: row.quantity })) };
    return { status: 'found', phase: 'registered', result: batches };
  },
  deleteSample: async sampleId => {
    const current = await getSample(sampleId);
    return server.call('samples/' + sampleId + '/archive', { method: 'POST', body: { version: current.version } });
  },
  getSampleSheet: unsupported,
  queryTracking: unsupported,
  getWorkflowRuntime: async () => ({ available: false }),
  getWorkflowDatasetRows: async () => [],
  getWorkflowProgress: async () => null,
  getOnsiteRuntime: async () => null,
  getOnsiteActionResult: async () => null,
  flowRequest: async (action, input) => {
    if (action === 'qrcode.resolve') return resolveCode(input.code, input.mode === 'presentation').then(result => result.resolved);
    return unsupported();
  },
  scanWarehouseCode: (code, presentation) => resolveCode(code, presentation),
  resolveCode: code => resolveCode(code),
  getOrCreateSampleQr: async sampleId => {
    const current = await getSample(sampleId);
    return { payload: current.qrCode || current.productCode || current.code };
  },
  previewSampleExport: async query => ({
    total: (snapshot?.samples || []).filter(sample =>
      (!query?.sampleIds?.length || query.sampleIds.includes(sample.id)) &&
      (!query?.categoryId || sample.categoryId === query.categoryId) &&
      (!query?.supplierId || sample.supplierId === query.supplierId)).length,
    limit: 5000, previewToken: 'v1', revision: 1,
  }),
  exportSamplesXlsx,
  issueWebLogin: () => server.call('auth/web-code', { method: 'POST' }),
  getMembershipAdmin: async () => {
    const result = await server.call('rbac/users?pageSize=200');
    return { users: result.rows.map(row => ({ ...row, active: row.status === 'active' })), applications: [], duties: [],
      currentId: server.currentUser()?.id, webAdminUrl: config.apiOrigin + '/mini/', webPhoneRequired: true };
  },
  addUser: async fields => server.call('rbac/users', { method: 'POST', body: {
    name: fields.name, dept_id: fields.dept_id || 'root', status: 'active',
    role_ids: [fields.role === 'admin' ? 'warehouse_manager' : fields.role === 'internalBuyer' ? 'internal_buyer' : 'external_buyer'],
  } }),
  setMemberActive: async (userId, active, oldRole) => {
    const result = await server.call('rbac/users?pageSize=200');
    const current = result.rows.find(row => row.id === userId);
    if (!current) throw Object.assign(new Error('成员不存在或已移除'), { code: 'NOT_FOUND', status: 404 });
    return server.call('rbac/users/' + userId, { method: 'PATCH', body: { version: current.version,
      status: active ? 'active' : 'disabled', role_ids: current.role_ids } });
  },
  handoverUser: async (from, to) => {
    const owned = snapshot?.samples?.filter(sample => sample.ownerId === from) || [];
    if (!owned.length) return { ids: [] };
    return server.call('samples/reassign', { method: 'POST', body: { fromUserId: from, toUserId: to,
      samples: owned.map(sample => ({ id: sample.id, version: sample.version })) } });
  },
  openUnclaimedParcel: async fields => server.call('inbound/receipts', { method: 'POST', body: {
    trackingNumber: fields.trackingNo, quantity: 1, state: 'pending', note: fields.note || undefined } }),
  linkParcelException: async (receiptBatchId, sampleId) => server.call('inbound/claim', { method: 'POST', body: {
    receiptBatchId, sampleId, version: 1 } }),
  addSampleNote: async (sampleId, note, requestId) => {
    const current = await getSample(sampleId);
    return server.call('samples/' + sampleId, { method: 'PATCH', key: requestId, body: { version: current.version,
      notes: [current.description, note].filter(Boolean).join('\n') } });
  },
  logScan: async () => ({}),
  recordCameraScan: async () => ({}),
  getDraft: async expected => {
    if (!draftAccess(expected)) return null;
    try {
      const form = wx.getStorageSync(draftKey(expected)) || null;
      return currentUser().sensitiveView ? form : withoutSensitive(form);
    } catch { return null; }
  },
  saveDraft: async (form, expected) => {
    if (!draftAccess(expected)) throw Object.assign(new Error('当前账号不能保存样品草稿'), { code: 'DRAFT_STORAGE' });
    wx.setStorageSync(draftKey(expected), currentUser().sensitiveView ? form : withoutSensitive(form));
  },
  cacheBatchDraft: async (form, expected) => {
    if (!draftAccess(expected)) throw Object.assign(new Error('当前账号不能保存样品草稿'), { code: 'DRAFT_STORAGE' });
    wx.setStorageSync(draftKey(expected), currentUser().sensitiveView ? form : withoutSensitive(form));
  },
  clearDraft: async expected => { wx.removeStorageSync(draftKey(expected)); },
  readPendingMarker: () => {
    const keys = wx.getStorageInfoSync().keys.filter(key => key.startsWith('senche.pending.'));
    return { exists: keys.length > 0, count: keys.length };
  },
  readPendingCreate: scope => pendingEntry(scope),
  savePendingCreate: entry => {
    const scope = entry.workspace;
    if (scope.memberId !== currentUser().id || !server.hasPerm(permissionCode.sampleRecordCreate))
      throw Object.assign(new Error('当前账号不能提交样品'), { code: 'FORBIDDEN' });
    const sensitiveHidden = !currentUser().sensitiveView && Boolean(
      entry.fields?.cost || entry.fields?.contact || entry.fields?.sheet || entry.fields?.sheetChange,
    );
    const data = { ...entry, scope, verifiable: true,
      fields: sensitiveHidden ? withoutSensitive(entry.fields) : entry.fields, sensitiveHidden };
    wx.setStorageSync(pendingKey(scope), data);
    return data;
  },
  clearPendingCreate: (scope, requestId) => {
    if (!requestId || pendingEntry(scope)?.requestId === requestId) wx.removeStorageSync(pendingKey(scope));
  },
  getCreateRequestResult: async (requestId, scope) => {
    const reply = await operationResult(requestId);
    if (reply.status === 'found' && reply.operation === 'samples.create' && reply.result?.id)
      return { status: 'committed', id: reply.result.id, canOpen: reply.canOpen === true,
        requestId, scope, createProtocol: 2 };
    return { status: 'pending', reason: '结果尚未确认', requestId, scope, createProtocol: 2 };
  },
  reviewCreate: async (fields, requestId, options) => ({ status: 'pending', candidates: [], scope: options.scope, createProtocol: 2 }),
};
module.exports = api;
