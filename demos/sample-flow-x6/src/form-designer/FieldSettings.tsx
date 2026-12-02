import { ArrowDown, ArrowLeft, ArrowUp, Plus, Trash2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Field } from '../FormParts';
import { fieldLabels, hasOptions, hasPlaceholder, maxChoices, maxColumns, moveField, newScalar,
  type DesignerField, type DetailField, type FormSchema, type ScalarType } from './schema.ts';

type Props = {
  schema: FormSchema; field: DesignerField; parent?: DetailField;
  change: (field: DesignerField) => void;
  updateTable: (table: DetailField) => void;
  select: (id?: string, columnId?: string) => void;
  move: (direction: -1 | 1) => void;
  remove: () => void;
};

const scalarTypes = (Object.keys(fieldLabels) as (keyof typeof fieldLabels)[]).filter((type): type is ScalarType => type !== 'repeat');

function Columns({ table, update, select }: {
  table: DetailField; update: (table: DetailField) => void; select: (id: string, columnId: string) => void;
}) {
  const [type, setType] = useState<ScalarType>('text');
  return <section className="fd-setting-group">
    <h3>明细列</h3>
    <div className="fd-column-list">
      {table.columns.map((column, index) => <div className="fd-column-item" key={column.id}>
        <button type="button" className="fd-column-name" onClick={() => select(table.id, column.id)}>
          <strong>{column.label || '未命名列'}</strong><span>{fieldLabels[column.type]}</span>
        </button>
        <button className="icon-button" type="button" aria-label={`上移${column.label}`} disabled={index === 0}
          onClick={() => update({ ...table, columns: moveField(table.columns, index, index - 1) })}><ArrowUp size={14} /></button>
        <button className="icon-button" type="button" aria-label={`下移${column.label}`} disabled={index === table.columns.length - 1}
          onClick={() => update({ ...table, columns: moveField(table.columns, index, index + 2) })}><ArrowDown size={14} /></button>
        <button className="icon-button" type="button" aria-label={`删除${column.label}`} disabled={table.columns.length === 1}
          onClick={() => update({ ...table, columns: table.columns.filter((entry) => entry.id !== column.id) })}><Trash2 size={14} /></button>
      </div>)}
    </div>
    <div className="fd-add-column">
      <select aria-label="明细列类型" value={type} onChange={(event) => {
        const selected = scalarTypes.find((entry) => entry === event.target.value);
        if (selected) setType(selected);
      }}>{scalarTypes.map((entry) => <option key={entry} value={entry}>{fieldLabels[entry]}</option>)}</select>
      <button className="secondary" type="button" disabled={table.columns.length >= maxColumns} onClick={() => {
        const column = newScalar(type, table.columns);
        update({ ...table, columns: [...table.columns, column] });
        select(table.id, column.id);
      }}><Plus size={14} />添加列</button>
    </div>
  </section>;
}

export function FieldSettings({ schema, field, parent, change, updateTable, select, move, remove }: Props) {
  const position = (parent?.columns ?? schema.fields).findIndex((entry) => entry.id === field.id);
  const last = (parent?.columns ?? schema.fields).length - 1;
  const options = field.type !== 'repeat' ? field.options : undefined;
  const nameInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (window.matchMedia('(min-width: 860px)').matches) {
      nameInput.current?.focus({ preventScroll: true });
      nameInput.current?.select();
    }
  }, [field.id]);

  return <div className="fd-inline-settings" aria-label="字段设置">
    {parent && <button className="secondary fd-back-to-table" type="button" onClick={() => select(parent.id)}>
      <ArrowLeft size={14} />返回明细表
    </button>}
    <div className="fd-inline-name">
      <input ref={nameInput} aria-label="字段名称" placeholder="字段名称" value={field.label} maxLength={80}
        onChange={(event) => change({ ...field, label: event.target.value })} />
      <label className="fd-required-toggle"><input type="checkbox" checked={field.required}
        onChange={(event) => change({ ...field, required: event.target.checked })} />必填</label>
    </div>
    {field.type !== 'repeat' && options && <section className="fd-setting-group">
      <div className="fd-option-labels">
        {options.map((option, index) => <div className="fd-option-label-row" key={index}>
          <input aria-label={`选项 ${index + 1}`} placeholder={`选项 ${index + 1}`} value={option.label} maxLength={80}
            onChange={(event) => change({ ...field, options: options.map((entry, i) => i === index ? { ...entry, label: event.target.value } : entry) })} />
          <button className="icon-button" type="button" aria-label={`删除选项 ${index + 1}`} disabled={options.length === 1}
            onClick={() => change({ ...field, options: options.filter((_, i) => i !== index) })}><Trash2 size={14} /></button>
        </div>)}
      </div>
      <button className="secondary" type="button" disabled={options.length >= maxChoices} onClick={() => {
        let index = options.length + 1;
        while (options.some((entry) => entry.value === `option_${index}`)) index += 1;
        change({ ...field, options: [...options, { label: `选项 ${index}`, value: `option_${index}` }] });
      }}><Plus size={14} />加选项</button>
    </section>}
    {field.type === 'repeat' && <Columns key={field.id} table={field} update={updateTable} select={select} />}
    <div className="fd-inline-footer">
      <details className="fd-advanced" key={field.id}>
        <summary>高级设置</summary>
        <div className="fd-advanced-body">
          <Field label="字段键"><input className="mono" spellCheck={false} value={field.key} maxLength={64}
            onChange={(event) => change({ ...field, key: event.target.value })} /></Field>
          <Field label="宽度"><select value={field.width} onChange={(event) => change({ ...field, width: event.target.value === 'half' ? 'half' : 'full' })}>
            <option value="full">整行</option><option value="half">半行</option>
          </select></Field>
          {field.type !== 'repeat' && hasPlaceholder(field.type) && <Field label="填写提示">
            <input value={field.placeholder ?? ''} maxLength={160} onChange={(event) => change({ ...field, placeholder: event.target.value })} />
          </Field>}
          {field.type === 'number' && <div className="fd-numeric-settings">
            <Field label="最小值"><input type="number" step="any" value={field.min ?? ''} onChange={(event) =>
              change({ ...field, min: Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : undefined })} /></Field>
            <Field label="最大值"><input type="number" step="any" value={field.max ?? ''} onChange={(event) =>
              change({ ...field, max: Number.isFinite(event.target.valueAsNumber) ? event.target.valueAsNumber : undefined })} /></Field>
          </div>}
          {field.type !== 'repeat' && options?.map((option, index) => <Field key={index} label={`选项 ${index + 1} 的提交值`}>
            <input className="mono" value={option.value} maxLength={80}
              onChange={(event) => change({ ...field, options: options.map((entry, i) => i === index ? { ...entry, value: event.target.value } : entry) })} />
          </Field>)}
        </div>
      </details>
      <div className="fd-field-actions">
        <button className="icon-button" type="button" aria-label="上移" title="上移" disabled={position <= 0} onClick={() => move(-1)}><ArrowUp size={15} /></button>
        <button className="icon-button" type="button" aria-label="下移" title="下移" disabled={position >= last} onClick={() => move(1)}><ArrowDown size={15} /></button>
        <button className="icon-button fd-danger" disabled={Boolean(parent && parent.columns.length === 1)}
          type="button" aria-label="删除字段" title="删除字段" onClick={remove}><Trash2 size={15} /></button>
      </div>
    </div>
  </div>;
}
