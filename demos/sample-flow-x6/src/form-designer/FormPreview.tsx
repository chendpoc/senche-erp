import { Check, Monitor, Plus, RotateCcw, Smartphone, Trash2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Modal } from '../FormParts';
import './designer.css';
import { maxRows, previewErrors, previewName, type DesignerField, type DetailField, type FormSchema, type Rows, type ScalarField } from './schema.ts';

export function FieldControl({ field, name, error }: { field: ScalarField; name: string; error?: string }) {
  const props = { name, 'aria-invalid': error ? true : undefined, 'aria-describedby': error ? `${name}-error` : undefined };
  const label = <>{field.label.trim() || '未命名字段'}{field.required && <span className="fd-required" aria-hidden="true"> *</span>}</>;
  const message = error && <span className="fd-field-error" id={`${name}-error`}>{error}</span>;
  if (field.type === 'radio' || field.type === 'checkbox') {
    return <fieldset className="fd-preview-field" aria-describedby={props['aria-describedby']}>
      <legend>{label}</legend>
      <div className="fd-choices">
        {field.options?.map((option, index) => <label key={option.value}>
          <input {...props} type={field.type} value={option.value} />{option.label.trim() || `选项 ${index + 1}`}
        </label>)}
      </div>
      {message}
    </fieldset>;
  }
  return <label className="fd-preview-field">
    <span>{label}</span>
    {field.type === 'textarea' ? <textarea {...props} required={field.required} rows={2} placeholder={field.placeholder} />
      : field.type === 'select' ? <select {...props} required={field.required} defaultValue="">
        <option value="">{field.placeholder || '请选择'}</option>
        {field.options?.map((option, index) => <option key={option.value} value={option.value}>{option.label.trim() || `选项 ${index + 1}`}</option>)}
      </select>
      : <input {...props} required={field.required} type={field.type} placeholder={field.placeholder}
        min={field.min} max={field.max} step={field.type === 'number' ? 'any' : undefined} />}
    {message}
  </label>;
}

export function FieldMock({ field }: { field: DesignerField }) {
  if (field.type === 'repeat') return <div className="fd-table-mock" aria-hidden="true">
    {field.columns.length ? field.columns.map((column) => <span key={column.id}>{column.label || '未命名'}{column.required && <i> *</i>}</span>) : <span>添加明细列</span>}
  </div>;
  return <fieldset className="fd-control-mock" aria-hidden="true" disabled>
    <FieldControl field={field} name={`mock-${field.id}`} />
  </fieldset>;
}

function DetailPreview({ field, rows, errors, add, remove }: {
  field: DetailField; rows: string[]; errors: Record<string, string>; add: () => void; remove: (row: string) => void;
}) {
  const label = field.label.trim() || '未命名明细表';
  return <fieldset className="fd-preview-detail">
    <legend>{label}{field.required && <span className="fd-required"> *</span>}</legend>
    {errors[field.id] && <p className="fd-field-error">{errors[field.id]}</p>}
    {rows.map((row, index) => <section className="fd-detail-row" key={row}>
      <div className="fd-detail-head"><strong>第 {index + 1} 行</strong>
        <button className="icon-button" aria-label={`删除${label}第 ${index + 1} 行`} onClick={() => remove(row)} type="button"><Trash2 size={14} /></button></div>
      <div className="fd-preview-grid">
        {field.columns.map((column) => {
          const name = previewName(column, field, row);
          return <div key={`${column.id}:${column.type}`} data-width={column.width}><FieldControl field={column} name={name} error={errors[name]} /></div>;
        })}
      </div>
    </section>)}
    <button className="secondary" type="button" data-preview-repeat={field.id} onClick={add} disabled={rows.length >= maxRows}><Plus size={14} />添加一行</button>
  </fieldset>;
}

type TrialResult = { fields: FormSchema['fields']; errors: Record<string, string>; passed: boolean };

export function FormPreviewContent({ schema, displayTitle, live = false, activeFieldId }: {
  schema: FormSchema; displayTitle?: string; live?: boolean; activeFieldId?: string;
}) {
  const [narrow, setNarrow] = useState(false);
  const [rows, setRows] = useState<Rows>({});
  const [generation, setGeneration] = useState(0);
  const [result, setResult] = useState<TrialResult>();
  const current = result?.fields === schema.fields ? result : undefined;
  const errors = current?.errors ?? {};

  function reset(success = false) {
    setRows({});
    setGeneration((value) => value + 1);
    setResult(success ? { fields: schema.fields, errors: {}, passed: true } : undefined);
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!schema.fields.length) return;
    const form = event.currentTarget;
    const found = previewErrors(schema, new FormData(form), rows);
    const controls = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')];
    for (const element of controls) {
      if (element instanceof HTMLInputElement && element.validity.badInput) found[element.name] = '请输入有效值。';
    }
    const names = Object.keys(found);
    if (!names.length) {
      reset(true);
      return;
    }
    setResult({ fields: schema.fields, errors: found, passed: false });
    const focus = controls.find(item => item.name === names[0])
      ?? [...form.querySelectorAll<HTMLButtonElement>('[data-preview-repeat]')].find(button => button.dataset.previewRepeat === names[0]);
    focus?.focus();
  }

  function changeRows(field: DetailField, update: (previous: string[]) => string[]) {
    const nextRows = update(rows[field.id] ?? []);
    setRows({ ...rows, [field.id]: nextRows });
    if (current) setResult({ ...current, passed: false, errors: Object.fromEntries(Object.entries(errors).filter(([name]) =>
      name !== field.id && (!name.startsWith(`${field.id}.`) || nextRows.includes(name.split('.')[1])))) });
  }

  return <>
    <div className="fd-preview-toolbar">
      {!live && <div className="fd-segments" aria-label="预览宽度">
        <button type="button" aria-pressed={!narrow} onClick={() => setNarrow(false)}><Monitor size={15} />桌面</button>
        <button type="button" aria-pressed={narrow} onClick={() => setNarrow(true)}><Smartphone size={15} />窄屏</button>
      </div>}
      {live && <h3>实时预览</h3>}
      {(!live || schema.fields.length > 0) &&
        <button className="secondary" type="button" onClick={() => reset()}><RotateCcw size={14} />清空试填</button>}
    </div>
    <div className={`fd-preview-stage${narrow ? ' is-narrow' : ''}`}>
      <form key={generation} className="fd-preview-sheet" onSubmit={submit} autoComplete="off" noValidate onChange={(event) => {
        if (!current) return;
        const target = event.nativeEvent.target;
        if (!(target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement)) return;
        const name = target.name;
        if (current.passed || errors[name]) setResult({ ...current, passed: false,
          errors: Object.fromEntries(Object.entries(errors).filter(([key]) => key !== name)) });
      }}>
        <header><h3>{displayTitle || schema.title || '未命名表单'}</h3>{schema.description && <p>{schema.description}</p>}</header>
        <div className="fd-preview-grid">
          {schema.fields.map((field) => <div key={`${field.id}:${field.type}`} data-width={field.width}
            data-preview-field-id={live ? field.id : undefined}
            className={live && activeFieldId === field.id ? 'is-current-field' : undefined}>
            {field.type === 'repeat'
              ? <DetailPreview field={field} rows={rows[field.id] ?? []} errors={errors}
                add={() => changeRows(field, (previous) => [...previous, crypto.randomUUID()])}
                remove={(row) => changeRows(field, (previous) => previous.filter((entry) => entry !== row))} />
              : <FieldControl field={field} name={previewName(field)} error={errors[previewName(field)]} />}
          </div>)}
        </div>
        {Object.keys(errors).length > 0 && <p role="alert" className="form-error">还有 {Object.keys(errors).length} 处需要检查。</p>}
        {current?.passed && <p role="status" className="form-success">校验通过。试填内容已清空，未保存提交数据。</p>}
        {schema.fields.length ? <div className="fd-preview-actions">
          {live && <span className="fd-preview-hint">试填数据仅用于检查</span>}
          <button type="submit" className={live ? 'secondary' : 'primary'}><Check size={16} />{live ? '检查试填' : '试提交'}</button>
        </div>
          : <p className="fd-empty-note">添加字段后即可预览。</p>}
      </form>
    </div>
  </>;
}

export function FormPreview({ schema, close, presentation = 'dialog', displayTitle }: {
  schema: FormSchema;
  close: () => void;
  presentation?: 'dialog' | 'drawer';
  displayTitle?: string;
}) {
  const previewClass = presentation === 'drawer' ? 'fd-preview-dialog fd-preview-drawer' : 'fd-preview-dialog';
  return <Modal title="表单预览" caption="试提交仅校验本次输入。试填内容在通过校验后清空。" close={close} className={previewClass}>
    <FormPreviewContent schema={schema} displayTitle={displayTitle} />
  </Modal>;
}
