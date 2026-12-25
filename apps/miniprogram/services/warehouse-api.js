const { warehouseAction, webAction } = require('../miniprogram_npm/@senche/constants/actions');
const server = require('./server-api');
const config = require('../config/cloudbase');
const { permissionCode } = require('../miniprogram_npm/@senche/constants/permissions');
const { deliveryMode, sampleReviewLabels, preparationLabels, inventoryStatusLabels, inventoryStatusOptions, sampleListStage, meetingOutcomeLabels } = require('../miniprogram_npm/@senche/constants/sample-status');

let snapshot;
function rememberLookups(data) {
  snapshot = { ...data, actor: server.currentUser()?.id, revision: server.lookupRevision?.(), expires: Date.now() + 30000 };
}
function currentLookups() {
  if (snapshot && (snapshot.actor !== server.currentUser()?.id ||
      snapshot.revision !== server.lookupRevision?.() || snapshot.expires <= Date.now())) snapshot = undefined;
  return snapshot;
}
const unsupported = () => { throw Object.assign(new Error('该操作已移出当前样品台账范围'), { code: 'ACTION_UNKNOWN', status: 400 }); }
const role = roles => roles.includes('super_admin') || roles.includes('warehouse_manager')
  ? 'admin' : roles.includes('internal_buyer') ? 'internalBuyer' : 'buyer';
function auditLabel(action) {
  if (action === 'workflow.reviewStage') return '查看流程资料';
  return action === 'workflow.meetingReturnUpgrade' ? '启用产品会打回' : action;
}
function currentUser() {
  const user = server.currentUser() || { id: '', name: '' };
  const roles = server.roleIds();
  return { ...user, role: role(roles), canWorkbench: roles.includes('super_admin') || roles.includes('warehouse_manager'), sampleExport: server.hasPerm(permissionCode.sampleExportXlsx),
    canReceive: server.hasPerm(permissionCode.inboundReceive), canConfirm: server.hasPerm(permissionCode.inboundConfirm),
    canApprove: server.hasPerm(permissionCode.workflowNodeApprove),
    canViewPreparation: roles.some(id => ['internal_buyer', 'super_admin', 'warehouse_manager'].includes(id)),
    stageAdmin: !roles.includes('external_buyer') && roles.some(id => id === 'super_admin' || id === 'warehouse_manager'),
    sensitiveView: roles.some(id => id === 'super_admin' || id === 'warehouse_manager') };
}
function mapSample(row) {
  const snapshot = currentLookups();
  const inventoryStatus = row.inventoryStatus || (row.status === 'stored' ? 'stored' : 'not_stocked');
  const stockByShelf = row.stockByShelf || [];
  const receivedQuantity = row.actualReceivedQuantity ?? row.receivedQuantity;
  const material = row.material || {};
  const images = material.productImages || [];
  const imageUrls = images.map(fileId => row.photoUrls?.[fileId] || (fileId.startsWith('cloud://') ? '' : fileId));
  const category = snapshot?.categoryNodes?.find(item => item.id === row.categoryId) || snapshot?.categories?.find(item => item.id === row.categoryId);
  const shelf = snapshot?.shelves?.find(item => item.id === row.shelfId);
  return {
    id: row.id, code: row.productCode || row.code, productCode: row.productCode, qrCode: row.qrCode,
    dossierTags: row.dossierTags, independent: row.independent === true,
    name: row.name, status: row.status, deliveryMode: row.deliveryMode, categoryId: row.categoryId,
    category: category?.path || (category ? [category.name] : []), typeId: row.categoryId, typeCode: category?.codePrefix || category?.code || '',
    submitterId: row.submitterId || '', ownerId: row.ownerId || '', submitterName: row.submitterName || row.submitterId || '', ownerName: row.ownerName || row.ownerId || '',
    supplierId: row.supplierId, supplier: row.supplier || snapshot?.suppliers?.find(item => item.id === row.supplierId)?.name || '',
    quantity: material.quantity ?? 0, cost: material.referencePrice, spec: material.parameters || '',
    description: material.notes || '', sellingPoints: '', factoryEndorsement: material.factoryEndorsement || '',
    capacity: material.capacity || '', images, imageKinds: images.map((_, i) => material.photoKinds?.[i] || ''), imageUrls, thumbnailUrl: imageUrls[0] || '',
    documents: material.documents || [],
    qualifications: material.qualifications || [], shelfId: row.shelfId || '', shelfName: shelf?.name || '',
    tags: row.tags || [], verified: row.verified === true, verifiedAt: row.verifiedAt, verifiedBy: row.verifiedBy,
    carrier: row.carrier || '', trackingNo: row.trackingNumber || '', version: row.version,
    canEdit: server.hasPerm(permissionCode.sampleRecordUpdate), canReceive: server.hasPerm(permissionCode.inboundReceive),
    receiptForm: row.receiptForm, inspectionForm: row.inspectionForm,
    intake: row.intake || null, reviewLabel: row.intake ? '' : sampleReviewLabels[row.reviewStatus] || '',
    meetingOutcome: row.meetingOutcome, meetingLabel: meetingOutcomeLabels[row.meetingOutcome],
    selectionVersion: row.selectionVersion, selectionStage: row.selectionStage, selectionLabel: row.selectionStage ? sampleListStage(row) : row.selectionLabel,
    preparationLabel: preparationLabels[row.preparationStatus] || '',
    reviewStatus: row.reviewStatus,
    canConfirm: server.hasPerm(permissionCode.inboundConfirm),
    canLocation: server.hasPerm(permissionCode.sampleLocationUpdate),
    canShip: false, canDelete: server.hasPerm(permissionCode.sampleRecordDelete),
    canVerify: server.hasPerm(permissionCode.sampleVerify) && ['stored', 'sealed'].includes(row.status),
    deleted: Boolean(row.archivedAt), archived: Boolean(row.archivedAt),
    inventoryStatus, inventoryLabel: inventoryStatusLabels[inventoryStatus], stageLabel: sampleListStage(row), statusLabel: row.intake?.label || (inventoryStatus === 'stored' ? '已入库' : '未入库'),
    pendingInboundQuantity: row.pendingInboundQuantity, stockedQuantity: row.stockedQuantity,
    quarantinedQuantity: row.quarantinedQuantity,
    receivedQuantity, stockByShelf,
    remainingQuantity: row.remainingQuantity ?? Math.max(0, Number(material.quantity || 0) - (receivedQuantity ?? 0)),
    stockQuantity: row.currentStockQuantity ?? stockByShelf.reduce((sum, item) => sum + item.quantity, 0),
    logisticsVisible: false, shortCloseSnapshot: row.shortClose, settled: Boolean(row.shortClose), historicalGap: row.shortClose?.gap, units: [], receipts: [],
  };
}
async function samplePages(path) {
  const rows = [];
  const seen = new Set();
  const actor = server.currentUser()?.id;
  for (let page = 1; ; page++) {
    const result = await server.call(path + '?pageSize=200' + (page === 1 ? '' : '&page=' + page));
    if (actor && actor !== server.currentUser()?.id) throw new Error('会话已变化，请重新加载');
    for (const row of result.rows) {
      if (seen.has(row.id)) throw new Error('样品列表已变化，请刷新');
      seen.add(row.id);
      rows.push(row);
    }
    if (result.hasMore === false || result.rows.length < 200) return { rows };
  }
}
async function quickQueryOptions() {
  await server.startSession();
  const user = currentUser();
  const [categories, shelves, owners, mode] = await Promise.all([
    server.call('master/categories/lookup'),
    server.call('master/shelves/lookup'),
    server.hasPerm(permissionCode.sysUserManage) ? server.call('rbac/users?pageSize=200') : Promise.resolve({ rows: [] }),
    server.callAction('workflow.currentNode', [{ sampleId: '_', dossier: { op: 'list', view: 'mode' } }]),
  ]);
  const categoryNodes = categoryTree(categories.rows);
  rememberLookups({ categories: categories.rows, categoryNodes, shelves: shelves.rows });
  return { user, categories: categoryNodes, shelves: shelves.rows, owners: owners.rows, mode };
}
async function querySamples(filters, page = 1, independent = false) {
  const pageSize = 50;
  const query = { page, pageSize, keyword: filters.keyword?.trim(), inventoryStatus: filters.status, stageLabel: filters.stage,
    shelfId: filters.shelf, ownerId: filters.owner, categoryId: filters.type };
  const url = (path, params) => path + '?' + Object.entries(params).filter(([,value]) => value !== undefined && value !== '').map(([key,value]) => encodeURIComponent(key) + '=' + encodeURIComponent(value)).join('&');
  const archivedOnly = !independent && ['淘汰', 'meeting:eliminated'].includes(filters.stage);
  const requests = archivedOnly ? [] : [server.call(url('samples', query))];
  if (server.hasPerm(permissionCode.sampleRecordDelete) && (archivedOnly || (!filters.type && (filters.shelf || query.keyword)))) {
    requests.push(server.call(url('samples/pool', archivedOnly || filters.shelf ? query : { ...query, keyword: '', exactCode: query.keyword })));
  }
  const pages = await Promise.all(requests);
  return { samples: pages.flatMap(result => result.rows.map(mapSample)), hasMore: pages.some(result => result.hasMore ?? result.rows.length === pageSize) };
}
async function receiptRows(sampleId, documentUrls) {
  const rows = [];
  const seen = new Set();
  const path = 'inbound/receipts?sampleId=' + encodeURIComponent(sampleId) + '&limit=200';
  let after = '';
  for (;;) {
    const result = await server.call(path + (after ? '&after=' + encodeURIComponent(after) : ''));
    Object.assign(documentUrls, result.photoUrls);
    rows.push(...result.rows);
    if (result.rows.length < 200) break;
    after = result.rows[result.rows.length - 1].id;
    if (!after || seen.has(after)) throw new Error('收样记录已变化，请刷新');
    seen.add(after);
  }
  const snapshot = currentLookups();
  return rows.map(row => ({
    ...row, shelfId: row.original_shelf_id || row.assigned_shelf_id || '',
    shelfName: snapshot?.shelves?.find(shelf => shelf.id === (row.original_shelf_id || row.assigned_shelf_id))?.name || '',
    receivedAt: row.confirmed_at || row.received_at,
    receiver: row.confirmed_by || row.received_by || '',
  }));
}
function withReceiptSummary(sample, receipts) {
  const confirmed = receipts.filter(row => row.state === 'confirmed')
    .sort((a, b) => String(a.receivedAt).localeCompare(String(b.receivedAt)));
  const receivedQuantity = receipts.filter(row => row.state !== 'voided').reduce((total, row) => total + Number(row.quantity || 0), 0);
  const latest = confirmed.at(-1);
  return {
    ...sample, receipts,
    receivedQuantity: sample.receivedQuantity ?? receivedQuantity,
    remainingQuantity: Math.max(0, Number(sample.quantity || 0) - (sample.receivedQuantity ?? receivedQuantity)),
    receipt: latest ? { ...latest, quantity: latest.quantity } : undefined,
  };
}
/** @typedef {import('./contracts').WarehouseSnapshot} WarehouseSnapshot */
/**
 * 拉取工作台快照。分类原始 parentId 允许为 null，页面选择器统一经 catalogOptions 归一化。
 * @returns {Promise<WarehouseSnapshot>}
 */
function categoryTree(categories) {
  const byId = new Map(categories.map(row => [row.id, row]));
  const children = new Map();
  for (const row of categories) {
    const parentId = byId.has(row.parentId) ? row.parentId : '';
    const group = children.get(parentId) || [];
    group.push({ ...row, parentId });
    children.set(parentId, group);
  }
  const nodes = [];
  function append(parentId, parentPath) {
    for (const row of children.get(parentId) || []) {
      const path = [...parentPath, row.name];
      nodes.push({ ...row, label: path.join(' / '), path, hasChildren: children.has(row.id) });
      append(row.id, path);
    }
  }
  append('', []);
  return nodes;
}
async function getLibraryLogs() {
  let logs = [];
  if (server.hasPerm(permissionCode.auditLogView)) {
    const audit = await server.call('audit?pageSize=50');
    logs = audit.rows.map(row => ({ id: row.id, sampleId: row.objectId || '', action: row.action,
      text: auditLabel(row.action), time: row.createdAt, actor: row.actorName || row.actorId || '' }));
  }
  return logs;
}
async function getLibraryPage(page, filters, reuseCategories, verifying) {
  const revision = server.lookupRevision?.();
  const actor = server.currentUser()?.id;
  const [view, lookup] = await Promise.all([
    server.callAction('workflow.currentNode', [
      { sampleId: '_', dossier: { op: 'list', view: 'libraryPage', page, ...filters } },
    ]),
    reuseCategories && actor && currentLookups()?.workspace?.memberId === actor
      ? { rows: snapshot.categories } : server.call('master/categories/lookup'),
    verifying,
  ]);
  if (revision !== server.lookupRevision?.() || actor !== server.currentUser()?.id)
    throw new Error('会话已变化，请重新加载');
  if (!view.enabled) return null;
  if (view.page !== page || !Array.isArray(view.rows))
    throw new Error('样品库版本不一致，请联系管理员');
  const categories = lookup.rows;
  const user = currentUser();
  if (actor && actor !== user.id) throw new Error('会话已变化，请重新加载');
  if (!server.hasPerm(permissionCode.sampleRecordCreate)) clearPrivateSlots(user.id);
  if (!user.sensitiveView) sanitizePrivateSlots(user.id);
  const categoryNodes = categoryTree(categories);
  const workspace = { id: config.workspaceId, memberId: user.id, accountId: user.id };
  rememberLookups({ categories, categoryNodes, workspace });
  return {
    user, workspace, permissions: server.permissions(), categories, categoryNodes,
    libraryPage: page, libraryPages: Math.ceil(view.total / view.pageSize),
    dossier: { enabled: true, admin: view.admin },
    samples: view.rows.map(row => ({
      id: row.id, name: row.name, code: row.code, inventoryStatus: row.inventoryStatus,
      inventoryLabel: inventoryStatusLabels[row.inventoryStatus],
      thumbnailUrl: row.photoUrls?.[row.cover] || (row.cover?.startsWith('cloud://') ? '' : row.cover || ''),
      ownerName: row.ownerName || '', submitterName: row.submitterName || '', dossierStock: row.stock ?? null,
      stageLabel: row.missing ? '待补充 ' + row.missing + ' 项' : '',
      meetingLabel: [row.decision, row.pendingMeeting && '待评审'].filter(Boolean).join(' · '),
    })),
    statuses: [{ value: '', label: '全部入库状态' }, ...inventoryStatusOptions],
    progressiveIntake: true, receiptTotalsReady: true, createProtocol: 2, createPaused: false,
    counts: {}, shelves: [], types: [], archivedSamples: [], logs: [], tasks: [], parcels: [], unclaimedExceptions: [],
  };
}
function submitContext() {
  const user = currentUser();
  if (!user.id) throw new Error('请重新登录');
  return { user, workspace: { id: config.workspaceId, memberId: user.id, accountId: user.id },
    createProtocol: 2, createPaused: false };
}
async function getFormContext() {
  await server.startSession();
  const state = submitContext();
  const [categories, suppliers] = await Promise.all([
    server.call('master/categories/lookup'), server.call('master/suppliers/lookup'),
  ]);
  if (server.currentUser()?.id !== state.user.id) throw new Error('会话已变化，请重新加载');
  if (!server.hasPerm(permissionCode.sampleRecordCreate)) clearPrivateSlots(state.user.id);
  if (!state.user.sensitiveView) sanitizePrivateSlots(state.user.id);
  const categoryNodes = categoryTree(categories.rows);
  const lookups = { workspace: state.workspace, categories: categories.rows, categoryNodes, suppliers: suppliers.rows };
  rememberLookups(lookups);
  return { ...state, ...lookups, progressiveIntake: true,
    types: categories.rows.map(row => ({ ...row, selectable: true, ownerId: state.user.id, visibility: 'public' })) };
}
async function getWorkbench(verifying) {
  await verifying;
  return {
    ...submitContext(), permissions: server.permissions(), profileCounts: { mine: null, submitted: null }, receiptTotalsReady: true,
    categories: [], categoryNodes: [], samples: [], archivedSamples: [], types: [], tasks: [], logs: [], shelves: [],
    statuses: [{ value: '', label: '全部入库状态' }, ...inventoryStatusOptions],
  };
}
async function getCatalog(picking) {
  await server.startSession();
  const { rows } = picking ? await server.call('master/categories/lookup')
    : await server.callAction('workbench.categories.list', [{}]);
  const categories = new Map(rows.map(row => [row.id, row]));
  const categoryNodes = categoryTree(rows).map(node => ({ ...node, hasSamples: categories.get(node.id)?.hasSamples }));
  return { user: currentUser(), permissions: server.permissions(), categories: rows, categoryNodes };
}
async function getShelves(shelfId) {
  await server.startSession();
  const { shelves, rows } = await server.callAction('workbench.shelves.list', [{ shelfId: shelfId || '' }]);
  const samples = rows.map(row => ({ ...row, thumbnailUrl: row.photoUrls?.[row.cover] || '' }));
  return { user: currentUser(), permissions: server.permissions(), shelves, samples, archivedSamples: [] };
}
async function getSnapshot() {
  const actor = server.currentUser()?.id;
  const [samplePage, categories, suppliers, shelves] = await Promise.all([
    samplePages('samples'),
    server.call('master/categories/lookup'),
    server.call('master/suppliers/lookup'),
    server.call('master/shelves/lookup'),
  ]);
  const user = currentUser();
  if (actor && actor !== user.id) throw new Error('会话已变化，请重新加载');
  if (!server.hasPerm(permissionCode.sampleRecordCreate)) clearPrivateSlots(user.id);
  if (!user.sensitiveView) sanitizePrivateSlots(user.id);
  const categoryNodes = categoryTree(categories.rows);
  const base = { categories: categories.rows, categoryNodes, suppliers: suppliers.rows };
  const shelfRows = shelves.rows.map(shelf => ({ ...shelf, count: 0, stockQuantity: 0 }));
  rememberLookups({ ...base, shelves: shelfRows });
  const samples = samplePage.rows.map(mapSample);
  const archivePage = server.hasPerm(permissionCode.sampleRecordDelete)
    ? await samplePages('samples/pool') : { rows: [] };
  const archivedSamples = archivePage.rows.map(mapSample);
  const stockSamples = samples.concat(archivedSamples);
  const categoryHasSamples = new Set(stockSamples.map(sample => sample.categoryId));
  const stockByCategory = new Map();
  for (const sample of stockSamples) {
    stockByCategory.set(sample.categoryId, (stockByCategory.get(sample.categoryId) || 0) + sample.stockQuantity);
  }
  const shelfIndex = new Map(shelfRows.map(shelf => [shelf.id, shelf]));
  for (const sample of stockSamples) {
    for (const item of sample.stockByShelf) {
      const shelf = shelfIndex.get(item.shelfId);
      if (!shelf) continue;
      shelf.count += 1;
      shelf.stockQuantity += item.quantity;
    }
  }
  const logs = await getLibraryLogs();
  const state = {
    progressiveIntake: true,
    receiptTotalsReady: samplePage.rows.every(row => row.receivedQuantity != null),
    user, permissions: server.permissions(), samples, archivedSamples,
    shelves: shelfRows, categories: categories.rows, suppliers: suppliers.rows, types: categories.rows.map(category => ({
      stockQuantity: stockByCategory.get(category.id) || 0,
      ...category, spec: '', selectable: true, archived: false, visibility: 'public', ownerId: user.id,
    })),
    categoryNodes: categoryNodes.map(node => ({ ...node, hasSamples: categoryHasSamples.has(node.id) })),
    logs, counts: {
      total: samples.length, pending: samples.filter(sample => sample.status === 'pending').length,
      transit: samples.filter(sample => sample.status === 'transit').length,
      stored: samples.filter(sample => sample.inventoryStatus === 'stored').length,
      notStocked: samples.filter(sample => sample.inventoryStatus === 'not_stocked').length,
      mine: samples.filter(sample => sample.ownerId === user.id).length,
      stockVisible: samplePage.rows.concat(archivePage.rows).every(row => Array.isArray(row.stockByShelf)),
      stock: stockSamples.reduce((sum, sample) => sum + sample.stockQuantity, 0),
    },
    workspace: { id: config.workspaceId, memberId: user.id, accountId: user.id },
    createProtocol: 2, presentationMode: false, batchGroups: [], typesMap: {}, tasks: [],
    statuses: [{ value: '', label: '全部入库状态' }, ...inventoryStatusOptions],
    parcels: [], unclaimedExceptions: [], createPaused: false,
  };
  rememberLookups({ ...base, shelves: shelfRows, workspace: state.workspace });
  return state;
}
async function getSampleHome(sampleId) {
  const [row, dossier] = await Promise.all([
    server.call('samples/' + encodeURIComponent(sampleId)),
    server.callAction('workflow.currentNode', [{ sampleId, dossier: { op: 'detail' } }]),
  ]);
  const summary = dossier?.enabled && (row.actualReceivedQuantity ?? row.receivedQuantity) != null;
  const urls = {};
  const receipts = summary ? [] : await receiptRows(sampleId, urls);
  return [await sampleDetail(sampleId, row, receipts, urls, summary), dossier];
}
async function getSample(sampleId) {
  const documentUrls = {};
  const [row, receipts] = await Promise.all([
    server.call('samples/' + encodeURIComponent(sampleId)), receiptRows(sampleId, documentUrls),
  ]);
  return sampleDetail(sampleId, row, receipts, documentUrls, false);
}
async function sampleDetail(sampleId, row, receipts, documentUrls, summary) {
  const snapshot = currentLookups();
  const needsShelf = row.shelfId || row.stockByShelf?.length || receipts.some(item =>
    item.shelfId || (item.state === 'confirmed' && server.hasPerm(permissionCode.sampleLocationUpdate)));
  const [categories, locations, audit] = await Promise.all([
    !snapshot && row.categoryId ? server.call('master/categories/lookup') : null,
    !snapshot?.shelves && needsShelf ? server.call('master/shelves/lookup') : null,
    !summary && server.hasPerm(permissionCode.auditLogView)
      ? server.call('audit?objectId=' + encodeURIComponent(sampleId) + '&pageSize=100') : null,
  ]);
  const shelves = locations?.rows ?? snapshot?.shelves ?? [];
  if (locations) {
    for (const item of receipts) item.shelfName = shelves.find(shelf => shelf.id === item.shelfId)?.name || '';
  }
  const sample = withReceiptSummary(mapSample(row), receipts);
  if (categories) sample.category = categoryTree(categories.rows).find(c => c.id === row.categoryId)?.path || [];
  if (locations) sample.shelfName = shelves.find(shelf => shelf.id === row.shelfId)?.name || '';
  const user = currentUser();
  const logs = (audit?.rows || []).map(item => ({ id: item.id, sampleId, action: item.action, text: auditLabel(item.action),
    time: item.createdAt, actor: item.actorName || item.actorId || '' }));
  return { ...(summary ? {} : sample), sample, documentUrls: { ...row.photoUrls, ...documentUrls }, user, logs, shelves, units: [], receipts };
}
function createBody(fields) {
  return {
    name: fields.name, supplierId: fields.supplierId || undefined,
    categoryId: fields.categoryId || undefined, deliveryMode: fields.deliveryMode || deliveryMode.courier,
    ...(fields.deliveryMode !== deliveryMode.onsite && fields.carrier && fields.trackingNo
      ? { carrier: fields.carrier, trackingNumber: fields.trackingNo } : {}),
    material: {
      quantity: Number(fields.quantity), referencePrice: fields.cost === '' || fields.cost === undefined ? undefined : Number(fields.cost),
      ...(Array.isArray(fields.documents) ? { documents: fields.documents.map(({ name, fileId, kind }) => ({ name, fileId, ...(kind ? { kind } : {}) })) } : {}),
      ...(Array.isArray(fields.photoKinds) ? { photoKinds: fields.photoKinds } : {}),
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
    : await server.call('samples', { method: 'POST', key: requestId,
      body: options?.scope ? { ...body, submitScope: options.scope } : body });
  return { id: data.id, status: 'committed', canOpen: true, scope: options?.scope ? data.scope : snapshot?.workspace, createProtocol: 2 };
}
async function inboundPreview(sampleId) {
  const result = await server.call('inbound/receipts?sampleId=' + encodeURIComponent(sampleId) + '&limit=1');
  return result.missingFields || [];
}
async function getReceiptContext(id) {
  const [row, shelves] = await Promise.all([
    server.call('samples/' + encodeURIComponent(id)), server.call('master/shelves/lookup'),
  ]);
  return { user: currentUser(), samples: [mapSample(row)], shelves: shelves.rows,
    receiptTotalsReady: row.receivedQuantity != null || row.actualReceivedQuantity != null };
}
function stockFields(row) {
  return {
    ...(row.shelfId ? { shelfId: row.shelfId } : {}),
    ...(row.manufacturedOn || row.expiresOn ? { manufacturedOn: row.manufacturedOn, expiresOn: row.expiresOn } : {}),
  };
}
function stockResult(row) {
  return { id: row.id, remainingQuantity: Math.max(0, Number(row.expectedQuantity ?? row.quantity) - Number(row.quantity)),
    stockQuantity: row.quantity };
}
async function registerReceipts(rows, commandId, stock = false) {
  const result = [];
  for (const row of rows) {
    const submitScope = stock ? submitContext().workspace : undefined;
    const receipt = await server.call('inbound/receipts', { method: 'POST', key: commandId + ':' + row.id,
      body: { ...(stock ? { confirmAfter: stockFields(row), submitScope } : {}),
        sampleId: row.id, quantity: row.quantity, note: row.note || undefined, state: 'pending',
        formVersionId: row.formVersionId, formValues: row.formValues, evidenceFiles: row.evidenceFiles } });
    result.push({ ...(stock ? { confirmed: receipt.stocked ? stockResult(row) : null, confirmError: receipt.confirmError, submitScope } : {}),
      id: row.id, receiptBatchId: receipt.id, state: receipt.state, version: receipt.version, shelfId: row.shelfId, quantity: row.quantity,
      expectedQuantity: row.expectedQuantity, manufacturedOn: row.manufacturedOn, expiresOn: row.expiresOn });
  }
  return result;
}
async function confirmReceipts(rows, commandId) {
  const result = [];
  for (const row of rows) {
    await server.call('inbound/confirm', { method: 'POST', key: commandId + ':' + row.id + ':confirm',
      body: { receiptBatchId: row.receiptBatchId, version: row.version,
        ...(row.submitScope ? { submitScope: row.submitScope } : {}), ...stockFields(row) } });
    result.push(stockResult(row));
  }
  return result;
}
async function getCategory(id) {
  return server.call('master/categories/' + encodeURIComponent(id));
}
async function maintainCategory(command) {
  const body = { name: command.name, parentId: command.parentId || undefined };
  if (command.isFood !== undefined) body.isFood = command.isFood;
  if (command.operation === 'add') return server.call('master/categories', { method: 'POST', body });
  const current = await getCategory(command.id);
  if (command.operation === 'rename') return server.call('master/categories/' + command.id, { method: 'PATCH', body: { ...body, version: current.version } });
  return server.call('master/categories/' + command.id, { method: 'DELETE', body: { version: current.version } });
}
async function maintainShelf(command) {
  if (command.operation === 'add') {
    const name = command.name.trim();
    const code = command.code || (/^[A-Za-z0-9_.:-]{1,64}$/.test(name) ? name.toUpperCase()
      : 'S-' + Array.from(name).reduce((hash, char) => Math.imul(hash ^ char.codePointAt(0), 16777619) >>> 0, 2166136261).toString(36).toUpperCase());
    return server.call('master/shelves', { method: 'POST', body: { name, code } });
  }
  const current = await server.call('master/shelves/' + command.id);
  if (command.operation === 'rename') return server.call('master/shelves/' + command.id, { method: 'PATCH', body: { name: command.name, version: current.version } });
  return server.call('master/shelves/' + command.id, { method: 'DELETE', body: { version: current.version } });
}
async function resolveCode(code, presentation = false) {
  const result = await server.call('qrcode/resolve?code=' + encodeURIComponent(code) + '&mode=' + (presentation ? 'presentation' : 'normal'));
  if (result?.available === false) throw new Error(result.message || '当前暂不可扫码');
  return { kind: 'sample', sampleId: result.sample.id, presentation: Boolean(presentation), resolved: result };
}
function exportSamplesXlsx(query, previewToken) {
  return server.call('excel/ledger?query=' + encodeURIComponent(JSON.stringify(query)) +
    '&previewToken=' + encodeURIComponent(previewToken));
}
async function uploadImages(paths, uploaded, beforeSend, context) {
  const files = [];
  const requestId = context?.requestId;
  const sampleId = context?.sampleId;
  const scope = context?.scope;
  for (const path of paths) {
    if (/^(?:cloud:\/\/|material\/)/.test(path)) { files.push(path); continue; }
    if (uploaded.has(path)) { files.push(uploaded.get(path)); continue; }
    const fileId = await server.uploadPhoto({ filePath: path, requestId, sampleId, scope, beforeSend });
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
async function meetingSamples(id) {
  await server.startSession();
  const actor = currentUser();
  if (!actor.canWorkbench || !server.hasPerm(permissionCode.samplePresentationView))
    throw new Error('无产品会演示权限');
  const [rows, categories] = await Promise.all([
    id ? server.call('samples/' + encodeURIComponent(id)).then(row => [row]) : samplePages('samples').then(page => page.rows),
    server.call('master/categories/lookup'),
  ]);
  if (actor.id !== server.currentUser()?.id) throw new Error('会话已变化，请重新加载');
  const names = new Map(categories.rows.map(item => [item.id, item.name]));
  const cards = [];
  for (const row of rows) {
    const ready = row.selectionStage
      ? row.selectionStage === 'N5_PRODUCT_MEETING' && row.selectionMeetingReady === true
      : row.reviewStatus === 'approved' && row.preparationStatus === 'ready';
    if (row.archivedAt || !ready) continue;
    const material = row.material || {};
    const photos = (material.productImages || []).map((key, i) =>
      material.photoKinds?.[i] === '样品实拍' ? (row.photoUrls?.[key] || (!key.startsWith('cloud://') ? key : '')) : null).filter(Boolean);
    cards.push({
      id: row.id, name: row.name, code: row.productCode || row.code,
      category: names.get(row.categoryId) || '', spec: material.parameters || '',
      photos: id ? photos : photos.slice(0, 1), status: 'ready',
      ...(id ? { qrPayload: row.qrCode || row.productCode || row.code || '' } : {}),
    });
  }
  if (id && !cards.length) throw new Error('样品不在演示范围内');
  return cards;
}
// Only reuse the completion flag. The profile editor always reads the full record.
let completedProfile;
async function getProfileStatus(verifying, fresh = false) {
  const actor = server.currentUser()?.id;
  const revision = server.lookupRevision?.();
  if (!fresh && actor && completedProfile?.actor === actor && completedProfile.revision === revision &&
      completedProfile.expires > Date.now()) {
    await verifying;
    if (actor === server.currentUser()?.id && revision === server.lookupRevision?.()) return { complete: true };
    return getProfileStatus(null, true);
  }

  completedProfile = undefined;
  const profile = await server.call('me/profile', { fresh });
  if (profile?.complete && actor && actor === server.currentUser()?.id && revision === server.lookupRevision?.())
    completedProfile = { actor, revision, expires: Date.now() + 30000 };
  return { complete: profile?.complete === true };
}
async function getProfile(sessionReady = false) {
  if (!sessionReady) await server.startSession();
  return server.call('me/profile');
}
async function saveProfile(profile) {
  const saved = await server.call('me/profile', { method: 'PATCH', body: profile });
  await server.startSession();
  return saved;
}
const api = {
  getProfile, getProfileStatus, saveProfile, meetingSamples, quickQueryOptions, querySamples,
  workflowReady: () => server.sessionReady(),
  draftOwner: () => server.currentUser()?.id ? config.workspaceId + '/' + server.currentUser().id : '',
  ...server, getWorkbench, getCatalog, getShelves, getReceiptContext, submitContext, getFormContext, inboundPreview, getLibraryPage, getLibraryLogs, getSnapshot, getSample, getSampleHome, saveSample, registerReceipts, confirmReceipts, getCategory, maintainCategory, maintainShelf, uploadImages,
  getPreparation: sampleId => server.call('inbound/preparation?sampleId=' + encodeURIComponent(sampleId)),
  savePreparation: (sampleId, action, fields) => server.call('inbound/preparation', { method: 'POST', body: { ...fields, sampleId, action } }),
  inspectReceipt: (receiptBatchId, version, outcome, reason, form = {}) =>
    server.call('inbound/inspect', { method: 'POST', body: { ...form, receiptBatchId, version, outcome, reason: reason || undefined } }),
  assignReceiptShelf: (receiptBatchId, version, shelfId) =>
    server.call('inbound/assign-shelf', { method: 'POST', body: { receiptBatchId, version, shelfId } }),
  logout: () => server.logout(),
  redeemInvite: code => server.redeemInvite(code),
  receiptResult: async (commandId, rows = []) => {
    if (!rows.length) return { status: 'absent' };
    const registered = await Promise.all(rows.map(row => operationResult(commandId + ':' + row.id)));
    const found = registered.filter(row => row.status === 'found');
    if (!found.length) return { status: 'absent' };
    if (found.length !== rows.length) return { status: 'inconsistent' };
    const batches = registered.map((reply, index) => ({
      id: rows[index].id, receiptBatchId: reply.result.id, state: reply.result.state, version: reply.result.version,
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
  getWorkflowDatasetRows: async () => [],
  getOnsiteRuntime: async () => null,
  getOnsiteActionResult: async () => null,
  uploadFlowFile: async (file, sampleId) => {
    const memberId = server.currentUser()?.id;
    if (!memberId) throw new Error('请重新登录');
    const scope = { id: config.workspaceId, memberId, accountId: memberId };
    return server.uploadPhoto({ filePath: file.path, sampleId, scope, documentName: file.name });
  },
  flowRequest: async (action, input) => {
    if (action === 'qrcode.resolve') return resolveCode(input.code, input.mode === 'presentation').then(result => result.resolved);
    if (action === 'workflow.executeAction') return server.call('workflow/execute', {method:'POST', body:input});
    if ([warehouseAction.workflowListTasks, webAction.excel.listTemplates, webAction.excel.exportTemplate,
      warehouseAction.workflowCurrentNode, warehouseAction.workflowPreviewFields, warehouseAction.workflowUploadAttachment].includes(action))
      return server.callAction(action, [input]);
    return unsupported();
  },
  scanWarehouseCode: (code, presentation) => resolveCode(code, presentation),
  resolveCode: code => resolveCode(code),
  getOrCreateSampleQr: async sampleId => {
    const current = await getSample(sampleId);
    return { payload: current.qrCode || current.productCode || current.code };
  },
  sampleExportOptions: () => server.call('excel/ledger-options'),
  previewSampleExport: query => server.call('excel/ledger-preview?query=' + encodeURIComponent(JSON.stringify(query))),
  exportSamplesXlsx,
  issueWebLogin: () => server.call('auth/web-code', { method: 'POST' }),
  getMembershipAdmin: async () => {
    const result = await server.call('rbac/users?pageSize=200');
    return { users: result.rows.map(row => ({ ...row, active: row.status === 'active' })), applications: [], duties: [],
      currentId: server.currentUser()?.id, webAdminUrl: config.adminUrl + '/', webPhoneRequired: false };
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
    const owned = (await samplePages('samples')).rows.filter(row => row.ownerId === from);
    const ids = [];
    for (let start = 0; start < owned.length; start += 200) {
      const samples = owned.slice(start, start + 200).map(({ id, version }) => ({ id, version }));
      try {
        const result = await server.call('samples/reassign', { method: 'POST', body: {
          fromUserId: from, toUserId: to, samples } });
        const confirmed = new Set(result.ids);
        if (!samples.every(row => confirmed.has(row.id))) throw new Error('回执不完整');
        ids.push(...samples.map(row => row.id));
      } catch (cause) {
        throw new Error('交接已核实 ' + ids.length + '/' + owned.length + ' 条，请刷新核对后重试', { cause });
      }
    }
    return { ids };
  },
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
