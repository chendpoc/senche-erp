import type { CategoryCommand, CategoryNode, Sample, WarehouseState, WarehouseType } from './types.ts';
const { text, key, CATEGORIES } = require('./core.ts') as import('./core.ts').Core;
const assert: import('./core.ts').Core['assert'] = require('./core.ts').assert;
const { admin, log } = require('./access.ts') as import('./access.ts').Access;

type CatalogNode = CategoryNode & { path: string[] };
type CategoryRecord = Pick<Sample, 'category' | 'categoryId'> | Pick<WarehouseType, 'category' | 'categoryId'>;

// Older warehouse documents contain category paths but no catalog. Fixed seed IDs let both
// reads and the first catalog mutation refer to the same legacy nodes without a read-side write.
const DEFAULT_CATEGORY_NODES: CategoryNode[] = CATEGORIES.flatMap((group, i) => {
  const parentId = 'initial-category-' + i;
  return [{ id: parentId, parentId: '', name: group.name }, ...group.children.map((name, j) =>
    ({ id: parentId + '-' + j, parentId, name }))];
});
function categoryCatalog(state: WarehouseState): CatalogNode[] {
  const nodes = state.categoryNodes === undefined ? DEFAULT_CATEGORY_NODES : state.categoryNodes;
  assert(Array.isArray(nodes), '分类目录无效');
  const byId = new Map(nodes.map(node => [node.id, node]));
  const children = new Map<string, CategoryNode[]>();
  for (const node of nodes) {
    assert(text(node.id) && text(node.name) === node.name && node.name && byId.size === nodes.length, '分类节点无效');
    const siblings = children.get(node.parentId) || [];
    assert(!siblings.some(sibling => sibling.name === node.name), '同级分类名称重复');
    siblings.push(node);
    children.set(node.parentId, siblings);
  }
  const rows: CatalogNode[] = [];
  const pending = (children.get('') || []).slice().reverse().map(node => ({ node, path: [node.name] }));
  while (pending.length) {
    const { node, path } = pending.pop()!;
    rows.push({ ...node, path });
    const descendants = children.get(node.id) || [];
    for (let i = descendants.length - 1; i >= 0; i--) {
      const child = descendants[i];
      pending.push({ node: child, path: path.concat(child.name) });
    }
  }
  assert(rows.length === nodes.length, '分类父级无效');
  return rows;
}
function selectedCategory(rows: CatalogNode[], record: { categoryId?: unknown; category?: unknown }): CatalogNode | undefined | false {
  if (record.categoryId) return rows.find(node => node.id === record.categoryId);
  const path = record.category;
  return Array.isArray(path) && rows.find(node => node.path.length === path.length && node.path.every((name, i) => name === path[i]));
}
function categoryChoices(state: WarehouseState) {
  const rows = categoryCatalog(state);
  const used = new Set(state.samples.filter(sample => !sample.deleted).map(sample => (selectedCategory(rows, sample) || undefined)?.id));
  const parents = new Set(rows.map(node => node.parentId));
  return rows.map(node => ({ ...node, hasChildren: parents.has(node.id), hasSamples: used.has(node.id) }));
}
function maintainCategory(state: WarehouseState, command: CategoryCommand) {
  admin(state);
  const { operation, id, parentId = '', name } = command || {};
  const rows = categoryChoices(state);
  const target = rows.find(node => node.id === id);
  const before = target ? target.path.join(' / ') : '';
  const nodes: CategoryNode[] = rows.map(node => ({ id: node.id, parentId: node.parentId, name: node.name }));
  if (operation !== 'add') {
    assert(target, '分类已删除，请刷新');
    assert(command.previousName === target.name, '分类名称已变化，请刷新');
  }
  let objectId = id;
  if (operation === 'add' || operation === 'rename') {
    assert(typeof name === 'string' && text(name), '请填写分类名称');
    const parent = operation === 'add' ? parentId : target!.parentId;
    assert(parent === '' || rows.some(node => node.id === parent), '父分类已删除，请刷新');
    assert(!nodes.some(node => node.parentId === parent && node.name === text(name) &&
      (operation === 'add' || node.id !== id)), '同级已存在该分类名称');
    if (operation === 'add') {
      objectId = key(state, 'category');
      nodes.push({ id: objectId, parentId: parent, name: text(name) });
    } else {
      nodes.find(node => node.id === id)!.name = text(name);
    }
  } else {
    assert(operation === 'remove', '分类操作无效');
    assert(target && !target.hasChildren && !target.hasSamples, '请先移除子分类或调整关联样品');
    nodes.splice(nodes.findIndex(node => node.id === id), 1);
  }
  state.categoryNodes = nodes;
  const updated = categoryCatalog(state);
  // Archived records retain the path at the time they were archived. Active type and sample
  // records keep their stable identity while the denormalized path follows a renamed ancestor.
  for (const record of [...state.samples.filter(sample => !sample.deleted), ...state.types] as CategoryRecord[]) {
    const previous = selectedCategory(rows, record);
    if (!previous) continue;
    record.categoryId = previous.id;
    const currentNode = updated.find(node => node.id === previous.id);
    if (currentNode) record.category = currentNode.path;
  }
  const after = updated.find(node => node.id === objectId)?.path.join(' / ') || '';
  const action = ({ add: '新增分类', rename: '重命名分类', remove: '删除分类' } as Record<string, string>)[operation || ''];
  log(state, null, action, [before, after].filter(Boolean).join(' → '));
  Object.assign(state.logs[0], { sampleName: after || before, objectKind: 'category', objectId,
    objectName: after || before, changes: [{ field: '分类路径', before, after }] });
  return { id: objectId };
}

const categories = { categoryCatalog, selectedCategory, categoryChoices, maintainCategory };
export type Categories = typeof categories;
module.exports = categories;
