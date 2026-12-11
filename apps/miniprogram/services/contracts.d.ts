export type NullableParentId = string | null | undefined;

/** 云端分类节点：parentId 可能为 null 或 undefined。 */
export interface CategoryNodeInput {
  id: string;
  parentId: NullableParentId;
  name: string;
  label: string;
  path: string[];
}

/** 页面分类节点：parentId 已归一化为 '' 或实际父级 ID。 */
export interface CategoryNode extends CategoryNodeInput {
  parentId: string;
}

export interface CategoryRow {
  id: string;
  parentId: string | null;
  name: string;
  codePrefix: string | null;
  isFood: boolean;
}

export interface CategoryType extends CategoryRow {
  spec: string;
  selectable: boolean;
  archived: boolean;
  visibility: 'public' | 'private';
  ownerId: string;
}

export interface WarehouseSnapshot {
  categories: CategoryRow[];
  types: CategoryType[];
  categoryNodes: CategoryNodeInput[];
  shelves: Array<Record<string, unknown>>;
  suppliers: Array<Record<string, unknown>>;
  samples: Array<Record<string, unknown>>;
  archivedSamples: Array<Record<string, unknown>>;
  user: Record<string, unknown>;
  workspace: Record<string, unknown>;
  [key: string]: unknown;
}

export interface ListResult<T> {
  rows: T[];
  page?: number;
  pageSize?: number;
  hasMore?: boolean;
}
