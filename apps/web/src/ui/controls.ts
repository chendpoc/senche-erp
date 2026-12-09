interface Choice {
  id: string;
  name: string;
}
interface Member extends Choice {
  role: string;
  active: boolean;
  sampleExport?: boolean;
}
interface Sample extends Choice {
  canEdit: boolean;
  deleted?: boolean;
  code: string;
  category: string[];
  categoryId: string;
  brand: string;
  supplier: string;
  spec: string;
  quantity: number;
  carrier: string;
  trackingNo: string;
  description: string;
  status: string;
  statusLabel: string;
  ownerName: string;
}
interface Snapshot {
  permissions?: string[];
  user: Member;

  samples: Sample[];
  categoryNodes: (Choice & { path: string[] })[];
  types: (Choice & { spec: string; selectable: boolean })[];
  workspace: { id: string; memberId: string; accountId: string };
  shelves: (Choice & { count: number; stockQuantity: number })[];
  revision: number;
  exportFilterOptions?: { owners: Choice[]; shelves: Choice[] };
}
interface WhitelistRow { id: string; name: string; maskedPhone: string; active: boolean; role: string; }
interface Roster {
  users: Member[];
  currentId: string;
  invites: { id: string; expires: number; revoked: boolean }[];
  applications: Choice[];
}
interface Preview {
  total: number;
  previewToken: string;
  limit: number;
  preview: { code: string; name: string; status: string }[];
}
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const escapeText = (v: unknown) =>
  String(v ?? '').replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );
const options = (items: Choice[], selected = '') =>
  items
    .map(
      (i) =>
        '<option value="' +
        escapeText(i.id) +
        '" ' +
        (i.id === selected ? 'selected' : '') +
        '>' +
        escapeText(i.name) +
        '</option>',
    )
    .join('');
const categories = () => state!.categoryNodes.map((c) => ({ id: c.id, name: c.path.join(' / ') }));
const button = (action: string, label: string, id = '', cls = '') =>
  '<button type="button" data-action="' +
  action +
  '" data-id="' +
  escapeText(id) +
  '" class="' +
  cls +
  '">' +
  label +
  '</button>';
const select = (name: string, values: Choice[], empty: string, selected = '') =>
  '<select name="' +
  name +
  '"><option value="">' +
  empty +
  '</option>' +
  options(values, selected) +
  '</select>';
const input = (
  key: string,
  label: string,
  value: unknown = '',
  required = false,
  type = 'text',
  attrs = '',
) =>
  '<label>' +
  label +
  '<input name="' +
  key +
  '" type="' +
  type +
  '" value="' +
  escapeText(value) +
  '" ' +
  (required ? 'required' : '') +
  ' ' +
  attrs +
  '></label>';
const table = (columns: string[], rows: string[]) =>
  rows.length
    ? '<div class="table"><table><thead><tr>' +
      columns.map((c) => '<th>' + c + '</th>').join('') +
      '</tr></thead><tbody>' +
      rows.join('') +
      '</tbody></table></div>'
    : '<p class="empty">暂无符合条件的记录</p>';
const tr = (...cells: string[]) => '<tr>' + cells.map((c) => '<td>' + c + '</td>').join('') + '</tr>';
