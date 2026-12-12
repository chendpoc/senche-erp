import type { Sample, SampleInput, WarehouseState, WarehouseType } from './types.ts';
const { deliveryMode, sampleStatus } = require('@senche/constants');
const { int, text, clone, now, issueNumber, parcel, NEW_TYPE_VISIBILITY } = require('./core.ts') as import('./core.ts').Core;
const assert: import('./core.ts').Core['assert'] = require('./core.ts').assert;
const { current, row, editable, log, mayViewSensitive, canShip, typeSelectable, changeSheet } = require('./access.ts') as import('./access.ts').Access;
const { categoryCatalog, selectedCategory } = require('./categories.ts') as import('./categories.ts').Categories;
const onsiteAssert: import('./onsite.ts').Onsite['onsiteAssert'] = require('./onsite.ts').onsiteAssert;
const { sampleChanges, sheetChanges, view } = require('./views.ts') as import('./views.ts').Views;

function saveSample(state: WarehouseState, fields: SampleInput, id?: string) {
  let value = id ? row(state, id) : null; if (value) editable(state, value);
  const data: Record<string, unknown> = {};
  (['name', 'brand', 'category', 'spec', 'quantity', 'supplier', 'description', 'sellingPoints', 'carrier', 'trackingNo', 'images'] as const).forEach((key) => { if (fields[key] !== undefined) data[key] = clone(fields[key]); });
  if (mayViewSensitive(state, current(state))) (['cost', 'contact'] as const).forEach((key) => { if (fields[key] !== undefined) data[key] = fields[key]; });
  const images = (data.images || value?.images || []) as string[];
  if (fields.photoKinds !== undefined) {
    const validKinds = ['', '样品实拍', '包装', '标签', '资质', '检测报告'];
    assert(Array.isArray(fields.photoKinds) && fields.photoKinds.length === images.length &&
      fields.photoKinds.every((kind) => validKinds.includes(kind)), '图片分组无效');
    data.imageKinds = fields.photoKinds.slice();
  } else if (data.images && value?.imageKinds) {
    // 老版本上传/删除照片时没有 photoKinds 意图，按旧图及其出现顺序保留已有分组。
    const labels = new Map<string, string[]>();
    value.images!.forEach((file, index) => {
      if (!labels.has(file)) labels.set(file, []);
      labels.get(file)!.push(value!.imageKinds![index]);
    });
    data.imageKinds = images.map((file) => labels.get(file)?.shift() || '');
  }
  const category = selectedCategory(categoryCatalog(state), {
    categoryId: fields.categoryId || (fields.category === undefined && value?.categoryId),
    category: fields.category === undefined ? value?.category : fields.category,
  });
  assert(category, '请选择有效分类，原分类可能已删除');
  data.categoryId = category.id;
  data.category = category.path;
  const merged = { ...(value || {}), ...data } as Sample;
  assert(text(merged.name) && text(merged.supplier), '请填写样品名称和厂家');
  assert(int(merged.quantity), '数量应为1至10000的整数');
  const mode = (fields.deliveryMode ?? value?.deliveryMode ?? deliveryMode.courier) as string;
  assert(mode === deliveryMode.courier || mode === deliveryMode.onsite, '请选择有效的交样方式');
  assert(!value || mode === (value.deliveryMode || deliveryMode.courier), '已建批次不能更换交样方式');
  if (mode === deliveryMode.onsite) assert(!text(merged.carrier) && !text(merged.trackingNo), '现场交样无需填写物流');
  if (value && ![sampleStatus.pending, sampleStatus.onsite].includes(value.status)) {
    assert(Number(merged.quantity) === value.quantity && (!fields.typeId || fields.typeId === value.typeId) && merged.carrier === value.carrier && merged.trackingNo === value.trackingNo, '寄出后不能更改数量、类型或包裹');
  }
  if (value?.onsiteWorkflow && Number(merged.quantity) !== value.quantity) {
    onsiteAssert(!value.deleted && !value.onsiteWorkflow.receipt, 'CONFLICT', '登记收样后不能更改申报数量。');
    value.onsiteWorkflow.revision += 1;
  }
  const foundParcel = mode === 'onsite' ? null : parcel(state, merged.carrier, merged.trackingNo);
  if (!value) {
    let type = fields.typeId ? state.types.find((item) => item.id === fields.typeId) : null; assert(!fields.typeId || type, '样品类型不存在');
    if (type) {
      // 选用已有档案：只登记本次寄样，档案的归档状态与共享依据沿用同一判定
      assert(!type.archived, '该规格档案已归档，不能用于新寄样');
      assert(typeSelectable(state, type), '样品类型不存在');
    } else {
      // 新建档案必须有可辨认规格，否则同名档案无法人工区分
      assert(text(merged.spec), '请填写可辨认规格');
      const number = issueNumber(state, 'type');
      // 新建档案默认在仓库内共享：买手已显式选择「新建规格档案」且界面说明可见范围，
      // 否则同事无法在候选里核对同名档案；可见范围仍由管理员 updateType 收窄
      type = { ...number, name: text(merged.name), spec: text(merged.spec), category: clone(merged.category), categoryId: category.id, ownerId: current(state).id, visibility: NEW_TYPE_VISIBILITY, archived: false, nextUnit: 0 };
      state.types.push(type);
    }
    value = { ...issueNumber(state, 'sample'), typeId: type.id, submitterId: current(state).id, ownerId: current(state).id, status: mode === deliveryMode.onsite ? sampleStatus.onsite : sampleStatus.pending, settled: false, createdAt: now(), shippedAt: '', receipt: null, deleted: false } as unknown as Sample;
    state.samples.unshift(value);
  } else if (fields.typeId) assert(fields.typeId === value.typeId, '现有寄样记录不能更换类型');
  const previous = id ? { ...value } : null;
  changeSheet(value, fields.sheetChange, mayViewSensitive(state, current(state)));
  Object.assign(value, data, { quantity: Number(merged.quantity), deliveryMode: mode, parcelId: foundParcel?.id || '', carrier: foundParcel?.carrier || '', trackingNo: foundParcel?.trackingNo || '', updatedAt: now() });
  const changes = previous ? sampleChanges(previous, value) : value.sheet ? sheetChanges(null, value.sheet) : null;
  log(state, value, id ? '修改样品' : '新增样品', id ? '保存样品资料' : (mode === 'onsite' ? '登记现场批次' : '建立寄样档案'), null, changes ? { changes } : {});
  return view(state, value);
}
function addSampleNote(state: WarehouseState, id: string, note: unknown) {
  const sample = row(state, id);
  editable(state, sample);
  assert(!sample.deleted, '已归档样品不可追加进展');
  assert(typeof note === 'string' && note.trim() && note.trim().length <= 500, '请输入 1–500 字的进展说明');
  log(state, sample, '样品进展', note.trim());
}
function deleteSample(state: WarehouseState, id: string) {
  const value = row(state, id); editable(state, value); assert(!value.deleted, '已归档'); value.deleted = true; value.deletedAt = now(); value.deletedBy = current(state).id; log(state, value, '软删除样品', '归档；库存、异常和历史保留');
}
function updateType(state: WarehouseState, id: string, fields: Partial<Pick<WarehouseType, 'archived' | 'visibility'>>) {
  const { admin } = require('./access.ts') as import('./access.ts').Access;
  admin(state);
  const type = state.types.find((item) => item.id === id); assert(type, '规格档案不存在');
  if (fields.archived !== undefined) assert(typeof fields.archived === 'boolean', '归档状态无效');
  if (fields.visibility !== undefined) assert(fields.visibility === 'public' || fields.visibility === 'private', '可见范围无效');
  assert(fields.archived !== undefined || fields.visibility !== undefined, '请选择要修改的档案设置');
  if (fields.archived !== undefined) type.archived = fields.archived;
  if (fields.visibility !== undefined) type.visibility = fields.visibility;
  type.updatedAt = now(); type.updatedBy = current(state).id;
  log(state, null, '修改规格档案', `${type.code} ${type.name}；归档 ${type.archived ? '是' : '否'}；范围 ${type.visibility === 'private' ? '私有' : '公开'}`);
  return { ...type, spec: type.spec || '', archived: Boolean(type.archived), visibility: type.visibility === 'private' ? 'private' : 'public' };
}
function shipSample(state: WarehouseState, id: string) {
  const value = row(state, id); assert(value.status === 'pending', '样品已寄出'); assert(canShip(state, value), '无样品操作权限'); value.status = 'transit'; value.shippedAt = now(); log(state, value, '确认寄出', '包裹已寄出'); return view(state, value);
}

const commands = { saveSample, addSampleNote, deleteSample, updateType, shipSample };
export type SampleCommands = typeof commands;
module.exports = commands;
