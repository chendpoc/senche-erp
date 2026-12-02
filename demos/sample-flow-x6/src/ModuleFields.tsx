import Table, { type ColumnProps } from '@arco-design/web-react/es/Table';
import '@arco-design/web-react/es/Table/style/css.js';
import { ImagePlus, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { addDrawing, getDrawing } from './drawing-store';
import { bomAmount, costs, scaledValue, type BomLine, type CostRow, type Drawing, type ModuleValues, type TestRow } from './product';

export type EditorProps<T> = {
  value: T;
  editable: boolean;
  update: (value: T) => void;
  onBusy: (busy: boolean) => void;
  onError: (text: string) => void;
};
const moneyFormatter = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' });
const money = (cents: number | null) => cents === null ? '—' : moneyFormatter.format(cents / 100);

function Cell({ value, label, edit, decimal }: { value: string; label: string; edit?: (value: string) => void; decimal?: boolean }) {
  if (!edit) return <span className="cell-read">{value || '—'}</span>;
  return <input type="text" inputMode={decimal ? 'decimal' : undefined} aria-label={label} maxLength={decimal ? 13 : 180}
    value={value} onChange={(event) => edit(event.target.value)} />;
}

function Remove({ label, remove }: { label: string; remove: () => void }) {
  return <button type="button" className="icon-button" aria-label={label} onClick={remove}><Trash2 size={15} /></button>;
}

function Notes({ value, edit }: { value: string; edit?: (notes: string) => void }) {
  return <label className="field module-notes"><span>补充说明</span>
    <textarea value={value} readOnly={!edit} placeholder="记录依据或跟进事项" rows={2} maxLength={1600}
      onChange={(event) => edit?.(event.target.value)} />
  </label>;
}

function BomTable({ lines, edit }: { lines: BomLine[]; edit?: (lines: BomLine[]) => void }) {
  const input = (row: BomLine, index: number, key: 'material' | 'unit' | 'usage' | 'price', label: string, decimal?: boolean) =>
    <Cell value={row[key]} label={`${label} ${index + 1}`} decimal={decimal}
      edit={edit && ((value) => edit(lines.map((line) => line.id === row.id ? { ...line, [key]: value } : line)))} />;
  const columns: ColumnProps<BomLine>[] = [
    { title: '物料 / 费用项', dataIndex: 'material', width: 178, render: (_, row, idx) => input(row, idx, 'material', '物料') },
    { title: '单位', dataIndex: 'unit', width: 78, render: (_, row, idx) => input(row, idx, 'unit', '单位') },
    { title: '单件用量', dataIndex: 'usage', width: 98, render: (_, row, idx) => input(row, idx, 'usage', '单件用量', true) },
    { title: '单价（¥）', dataIndex: 'price', width: 102, render: (_, row, idx) => input(row, idx, 'price', '物料单价', true) },
    { title: '小计', dataIndex: 'subtotal', width: 108, render: (_, row) => money(bomAmount(row)) },
  ];
  if (edit) columns.push({ title: '操作', width: 60, render: (_, row, idx) =>
    <Remove label={`删除 BOM 明细 ${idx + 1}`} remove={() => edit(lines.filter((line) => line.id !== row.id))} /> });
  return <section className="bom-table" aria-label="BOM 与成本拆分明细">
    <div className="table-heading"><h4>BOM 与成本拆分明细</h4>{edit && <button type="button" className="secondary" onClick={() =>
      edit([...lines, { id: crypto.randomUUID(), material: '', unit: '件', usage: '1', price: '' }])}><Plus size={14} />添加明细</button>}</div>
    <Table rowKey="id" columns={columns} data={lines} size="small" pagination={false} noDataElement="暂无 BOM 明细" />
  </section>;
}

export function CostFields({ value, editable, update }: EditorProps<ModuleValues['costing']>) {
  const [expanded, expand] = useState<(string | number)[]>(() => value.rows.length ? [value.rows[0].id] : []);
  const modify = (row: CostRow, patch: Partial<CostRow>) => update({ ...value, rows: value.rows.map((item) => item.id === row.id ? { ...item, ...patch } : item) });
  const input = (row: CostRow, index: number, key: 'variant' | 'labor' | 'overhead', label: string) =>
    <Cell value={row[key]} label={`${label} ${index + 1}`} decimal={key !== 'variant'}
      edit={editable ? (text) => modify(row, { [key]: text }) : undefined} />;
  const columns: ColumnProps<CostRow>[] = [
    { title: '成品规格 / 方案', dataIndex: 'variant', width: 166, render: (_, row, i) => input(row, i, 'variant', '成品方案') },
    { title: '人工（¥）', dataIndex: 'labor', width: 100, render: (_, row, i) => input(row, i, 'labor', '人工成本') },
    { title: '制造杂费（¥）', dataIndex: 'overhead', width: 108, render: (_, row, i) => input(row, i, 'overhead', '制造杂费') },
    { title: '材料成本', dataIndex: 'material', width: 108, render: (_, row) => money(costs(row).material) },
    { title: '成品单位成本', dataIndex: 'total', width: 124, render: (_, row) => <strong className="line-total">{money(costs(row).total)}</strong> },
  ];
  if (editable) columns.push({ title: '操作', width: 60, render: (_, row, i) =>
    <Remove label={`删除成品方案 ${i + 1}`} remove={() => update({ ...value, rows: value.rows.filter((item) => item.id !== row.id) })} /> });
  return <>
    <div className="table-heading"><div><h3>样品成品成本汇总</h3><p>单位成本由 BOM、人工和制造杂费合计。</p></div>
      {editable && <button type="button" className="secondary" onClick={() => {
        const row: CostRow = { id: crypto.randomUUID(), variant: '', labor: '0', overhead: '0', bom: [] };
        update({ ...value, rows: [...value.rows, row] });
        expand((current) => [...current, row.id]);
      }}><Plus size={15} />添加成品方案</button>}
    </div>
    <div className="working-table" role="region" aria-label="成品成本汇总">
      <Table rowKey="id" columns={columns} data={value.rows} pagination={false} size="small" noDataElement="暂无成品方案"
        expandedRowKeys={expanded} onExpandedRowsChange={expand}
        expandProps={{ width: 38, rowExpandable: () => true }}
        expandedRowRender={(row) => <BomTable lines={row.bom} edit={editable ? (bom) => modify(row, { bom }) : undefined} />} />
    </div>
    <Notes value={value.notes} edit={editable ? (notes) => update({ ...value, notes }) : undefined} />
  </>;
}

export function TestingFields({ value, editable, update }: EditorProps<ModuleValues['testing']>) {
  const input = (row: TestRow, index: number, key: 'scope' | 'standard' | 'price', label: string) =>
    <Cell value={row[key]} label={`${label} ${index + 1}`} decimal={key === 'price'}
      edit={editable ? (text) => update({ ...value, rows: value.rows.map((line) => line.id === row.id ? { ...line, [key]: text } : line) }) : undefined} />;
  const columns: ColumnProps<TestRow>[] = [
    { title: '检测项目范围', dataIndex: 'scope', width: 230, render: (_, row, i) => input(row, i, 'scope', '检测项目范围') },
    { title: '检测依据 / 标准', dataIndex: 'standard', width: 214, render: (_, row, i) => input(row, i, 'standard', '检测依据') },
    { title: '项目价格（¥）', dataIndex: 'price', width: 133, render: (_, row, i) => input(row, i, 'price', '项目价格') },
  ];
  if (editable) columns.push({ title: '操作', width: 60, render: (_, row, i) =>
    <Remove label={`删除检测项目 ${i + 1}`} remove={() => update({ ...value, rows: value.rows.filter((item) => item.id !== row.id) })} /> });
  return <>
    <div className="table-heading"><div><h3>检测项目范围与价格</h3><p>检测费用合计 {money(value.rows.reduce((total, row) => total + (scaledValue(row.price, 2) ?? 0), 0))}</p></div>
      {editable && <button type="button" className="secondary" onClick={() =>
        update({ ...value, rows: [...value.rows, { id: crypto.randomUUID(), scope: '', standard: '', price: '' }] })}><Plus size={15} />添加检测项目</button>}
    </div>
    <div className="working-table" role="region" aria-label="检测项目">
      <Table rowKey="id" columns={columns} data={value.rows} pagination={false} size="small" noDataElement="暂无检测项目" />
    </div>
    <Notes value={value.notes} edit={editable ? (notes) => update({ ...value, notes }) : undefined} />
  </>;
}

function DrawingImage({ drawing }: { drawing: Drawing }) {
  const [url, setUrl] = useState('');
  const [unavailable, setUnavailable] = useState(false);
  useEffect(() => {
    let active = true;
    let objectUrl: string | undefined;
    getDrawing(drawing.id).then((blob) => {
      if (!active) return;
      if (blob) { objectUrl = URL.createObjectURL(blob); setUrl(objectUrl); }
      else setUnavailable(true);
    }).catch(() => { if (active) setUnavailable(true); });
    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [drawing.id]);
  return <div className="drawing-image">{url ? <img src={url} alt={drawing.name} /> : <span>{unavailable ? '图片文件不可用' : '正在读取图片…'}</span>}</div>;
}

export function DesignFields({ value, editable, update, onBusy, onError }: EditorProps<ModuleValues['design']>) {
  const [busy, setBusy] = useState(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function upload(files: File[]) {
    if (!files.length) return;
    onBusy(true);
    setBusy(true);
    onError('');
    try {
      const newDrawings = await Promise.all(files.map(addDrawing));
      if (mounted.current) update({ ...value, drawings: [...value.drawings, ...newDrawings] });
    } catch (reason) {
      if (mounted.current) onError(reason instanceof Error ? reason.message : '无法保存设计图。');
    } finally {
      if (mounted.current) { setBusy(false); onBusy(false); }
    }
  }

  return <>
    <div className="table-heading"><div><h3>设计图</h3><p>将图片和变更说明保存到同一版本。</p></div>
      {editable && <label className="secondary upload-button"><ImagePlus size={15} />{busy ? '上传中…' : '上传设计图'}
        <input type="file" multiple accept="image/png,image/jpeg,image/webp" disabled={busy} onChange={(event) => {
          const files = Array.from(event.target.files ?? []);
          event.target.value = '';
          void upload(files);
        }} />
      </label>}
    </div>
    <div className="drawing-grid">
      {value.drawings.map((drawing, i) => <article className="drawing-card" key={drawing.id}>
        <DrawingImage drawing={drawing} />
        <div className="drawing-caption"><strong title={drawing.name}>{drawing.name}</strong>
          {editable && !busy && <Remove label={`移除设计图 ${i + 1}`} remove={() =>
            update({ ...value, drawings: value.drawings.filter((item) => item.id !== drawing.id) })} />}</div>
        <label className="field"><span>图片说明</span><input value={drawing.note} readOnly={!editable || busy} maxLength={300}
          onChange={(event) => update({ ...value, drawings: value.drawings.map((item) => item.id === drawing.id ? { ...item, note: event.target.value } : item) })} /></label>
      </article>)}
    </div>
    {!value.drawings.length && <p className="module-empty">暂无设计图。</p>}
    <Notes value={value.notes} edit={editable && !busy ? (notes) => update({ ...value, notes }) : undefined} />
  </>;
}
