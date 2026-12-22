import { request } from '../request/admin-api.ts';

export const groups: Record<string, string> = {
  basic: '样品基础信息',
  qualification: '工厂信息',
  pricing: '核价与 BOM',
  quality: '品控',
  factory: '验厂',
  product: '设计',
  logistics: '仓配',
  order: '下单',
};
export type Field = {
  key: string;
  label: string;
  group: string;
  type: string;
  required: boolean;
  previousLabel?: string;
  options?: Record<string, string>;
  when?: string;
  equals?: string;
  family?: string;
};
export type Summary = {
  id: string;
  code: string;
  name: string;
  revision: number;
  version: number;
  template: number;
  admin: boolean;
  round: string | null;
  done: boolean;
  missing: string[];
  decisions: Record<string, string>;
  owner: string;
  ownerId?: string;
  productCode?: string;
  stock: number;
  received: number;
};
export type Detail = Summary & {
  enabled: boolean;
  fields: Field[];
  rights: Record<string, number>;
  values: Record<string, string>;
  category: string;
  family: string;
  archived: boolean;
  files: Record<string, { mime: string; name: string }>;
  history: {
    previous: { label: string; fileKey?: string; text?: string }[];
    op: string;
    value?: string;
    group?: string;
    actor: string;
    at: string;
  }[];
};
export type List = {
  enabled: boolean;
  rows: Summary[];
  total: number;
  admin: boolean;
  listed: number;
  rosterTotal: number;
  finished: number;
  revision: number;
};
export function dossier<T>(id: string, op: string, input: object = {}) {
  return request<T>('samples/' + encodeURIComponent(id) + '/dossier', {
    method: 'POST',
    body: { op, ...input },
  });
}
export function write(row: Summary, op: string, input: object = {}) {
  return dossier(row.id, op, {
    revision: row.revision,
    version: row.version,
    template: row.template,
    ...input,
  });
}
