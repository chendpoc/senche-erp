import { ChevronDown, Plus, Trash2, Undo2 } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react';
import { Field, Modal } from './FormParts';
import { FormPreviewContent } from './form-designer/FormPreview';
import {
  fieldLabels, hasOptions, hasPlaceholder, maxChoices, maxFields, newScalar,
  type DesignerField, type FormSchema, type ScalarField, type ScalarType,
} from './form-designer/schema';
import './form-designer/designer.css';
import './node-form-editor.css';

type EditorProps = {
  schema: FormSchema;
  sourceTitle?: string;
  displayTitle?: string;
  startingPane: 'edit' | 'preview';
  onSave: (draft: FormSchema, copy: boolean) => void;
  close: () => void;
};

const fieldTypes = (Object.keys(fieldLabels) as (keyof typeof fieldLabels)[])
  .filter((type): type is ScalarType => type !== 'repeat');

function changeType(field: ScalarField, type: ScalarType): ScalarField {
  if (field.type === type) return field;
  const { id, key, label, required, width } = field;
  const next = { ...newScalar(type, []), id, key, label, required, width };
  if (hasOptions(type) && hasOptions(field.type)) next.options = field.options ?? next.options;
  if (hasPlaceholder(type) && hasPlaceholder(field.type)) next.placeholder = field.placeholder;
  return next;
}

function Choices({ field, change }: { field: ScalarField; change: (next: DesignerField) => void }) {
  const options = field.options ?? [];
  if (!hasOptions(field.type)) return null;

  function addChoice() {
    let index = options.length + 1;
    while (options.some(option => option.value === `option_${index}`)) index += 1;
    change({ ...field, options: [...options, { value: `option_${index}`, label: '' }] });
  }

  return <fieldset className="node-form-choices">
    <legend>可选内容</legend>
    {options.map((option, index) => <div className="node-form-choice" key={option.value}>
      <input aria-label={`选项 ${index + 1}`} placeholder={`选项 ${index + 1}`} maxLength={80}
        value={option.label} required onChange={(event) => change({
          ...field,
          options: options.map(entry => entry === option ? { ...entry, label: event.target.value } : entry),
        })} />
      <button type="button" className="icon-button" aria-label={`删除选项 ${index + 1}`} title={`删除选项 ${index + 1}`}
        disabled={options.length === 1}
        onClick={() => change({ ...field, options: options.filter(entry => entry !== option) })}>
        <Trash2 size={15} />
      </button>
    </div>)}
    <button className="secondary" type="button" onClick={addChoice} disabled={options.length >= maxChoices}>
      <Plus size={15} />添加选项
    </button>
  </fieldset>;
}

function EditorField({ field, index, expanded, focusName, configurations, select, change, remove }: {
  field: DesignerField;
  index: number;
  expanded: boolean;
  focusName: boolean;
  configurations: Map<string, Map<ScalarType, ScalarField>>;
  select: () => void;
  change: (next: DesignerField) => void;
  remove: () => void;
}) {
  const id = useId();
  const name = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (expanded && focusName) name.current?.focus();
  }, [expanded, focusName]);

  return <li className={`node-form-edit-field${expanded ? ' is-expanded' : ''}`} data-editor-field-id={field.id}>
    <button type="button" className="node-form-field-summary" aria-controls={id} aria-expanded={expanded} onClick={select}>
      <span className="node-form-field-number">{String(index + 1).padStart(2, '0')}</span>
      <span className="node-form-field-label">{field.label.trim() || '未命名字段'}</span>
      <span className="node-form-field-meta">{fieldLabels[field.type]}{field.required && ' · 必填'}</span>
      <ChevronDown size={15} aria-hidden="true" />
    </button>
    <div className="node-form-field-settings" id={id} hidden={!expanded}>
      <div className="node-form-edit-inputs">
        <Field label="字段名称">
          <input ref={name} name="label" value={field.label} maxLength={80} required
            placeholder="例如：样品编号" onChange={(event) => change({ ...field, label: event.target.value })} />
        </Field>
        <Field label="填写类型">
          {field.type === 'repeat' ? <select name="type" value="repeat" disabled><option value="repeat">明细表</option></select>
            : <select name="type" value={field.type} onChange={(event) => {
              const type = fieldTypes.find(candidate => candidate === event.target.value);
              if (!type || type === field.type) return;
              const savedTypes = configurations.get(field.id) ?? new Map<ScalarType, ScalarField>();
              savedTypes.set(field.type, field);
              configurations.set(field.id, savedTypes);
              const remembered = savedTypes.get(type);
              if (!remembered) {
                change(changeType(field, type));
                return;
              }
              const next = { ...remembered, label: field.label, required: field.required };
              if (hasOptions(type) && hasOptions(field.type)) next.options = field.options;
              change(next);
            }}>
              {fieldTypes.map(type => <option value={type} key={type}>{fieldLabels[type]}</option>)}
            </select>
          }
        </Field>
      </div>
      {field.type === 'repeat' ? <p className="node-form-edit-help">明细列可在表单设计中编辑。</p> : <Choices field={field} change={change} />}
      <div className="node-form-edit-field-actions">
        <label>
          <input type="checkbox" checked={field.required}
            onChange={(event) => change({ ...field, required: event.target.checked })} />
          必填
        </label>
        <button type="button" className="icon-button" aria-label={`删除字段${field.label ? `：${field.label}` : ''}`}
          onClick={remove}><Trash2 size={15} />删除</button>
      </div>
    </div>
  </li>;
}

export function NodeFormEditor({ schema, sourceTitle, displayTitle, startingPane, onSave, close }: EditorProps) {
  const editorId = useId();
  const [fields, setFields] = useState(schema.fields);
  const [activeField, setActiveField] = useState<string | undefined>(schema.fields[0]?.id);
  const [focusId, setFocusId] = useState<string>();
  const [removed, setRemoved] = useState<{ index: number; field: DesignerField }>();
  const [confirmDismiss, setConfirmDismiss] = useState(false);
  const [error, setError] = useState('');
  const [conflict, setConflict] = useState(false);
  const [pane, setPane] = useState(startingPane);
  const draft = useMemo(() => ({ ...schema, fields }), [schema, fields]);
  const changed = JSON.stringify(fields) !== JSON.stringify(schema.fields);
  const fieldLimitReached = fields.length >= maxFields;
  const editor = useRef<HTMLFormElement>(null);
  const preview = useRef<HTMLElement>(null);
  const keepButton = useRef<HTMLButtonElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  const lastFocus = useRef<HTMLElement | null>(null);
  const fieldConfigurations = useRef(new Map<string, Map<ScalarType, ScalarField>>());

  useEffect(() => {
    if (activeField) preview.current?.querySelector(`[data-preview-field-id="${CSS.escape(activeField)}"]`)
      ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [activeField, pane]);

  useEffect(() => {
    if (confirmDismiss) keepButton.current?.focus();
  }, [confirmDismiss]);

  function addField() {
    const field = { ...newScalar('text', removed ? [...fields, removed.field] : fields), label: '' };
    setFields(current => [...current, field]);
    setActiveField(field.id);
    setFocusId(field.id);
    setError('');
  }

  function selectField(id: string) {
    setActiveField(current => current === id ? undefined : id);
    setFocusId(undefined);
  }

  function removeField(index: number) {
    const remaining = fields.filter((_, current) => current !== index);
    if (removed) fieldConfigurations.current.delete(removed.field.id);
    setRemoved({ index, field: fields[index] });
    setFields(remaining);
    setFocusId(undefined);
    setActiveField(remaining[Math.min(index, remaining.length - 1)]?.id);
    setError('');
    requestAnimationFrame(() => {
      const summaries = [...editor.current?.querySelectorAll<HTMLButtonElement>('.node-form-field-summary') ?? []];
      (summaries[Math.min(index, summaries.length - 1)]
        ?? editor.current?.querySelector<HTMLButtonElement>('.node-form-add-field'))?.focus();
    });
  }

  function undoRemove() {
    if (!removed || fieldLimitReached) return;
    setFields(current => [...current.slice(0, removed.index), removed.field, ...current.slice(removed.index)]);
    setActiveField(removed.field.id);
    setRemoved(undefined);
    setPane('edit');
    setError('');
    requestAnimationFrame(() => {
      editor.current?.querySelector<HTMLButtonElement>(`[data-editor-field-id="${CSS.escape(removed.field.id)}"] button`)?.focus();
    });
  }

  function keepEditing() {
    setConfirmDismiss(false);
    requestAnimationFrame(() => (lastFocus.current?.isConnected ? lastFocus.current : cancelButton.current)?.focus());
  }

  function canDismiss() {
    if (!changed) return true;
    if (confirmDismiss) keepEditing();
    else {
      lastFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setConfirmDismiss(true);
    }
    return false;
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!fields.length) {
      setError('请至少添加一个字段。');
      setPane('edit');
      return;
    }
    const missing = [...event.currentTarget.querySelectorAll<HTMLInputElement>('input[required]')]
      .find(input => !input.value.trim());
    if (missing) {
      setError(missing.name === 'label' ? '请填写字段名称。' : '请填写选项名称。');
      setActiveField(missing.closest<HTMLElement>('[data-editor-field-id]')?.dataset.editorFieldId);
      setPane('edit');
      requestAnimationFrame(() => missing.focus());
      return;
    }
    try {
      const copy = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'copy';
      onSave(draft, copy);
      close();
    } catch (reason) {
      if (reason instanceof Error && reason.cause === 'template-conflict') setConflict(true);
      setError(reason instanceof Error ? reason.message : '暂时无法保存表单。');
      setPane('edit');
    }
  }

  return <Modal title="节点表单" caption={sourceTitle || schema.title || '为这个节点设置填写内容。'} close={close} canDismiss={canDismiss}
    className="fd-preview-dialog fd-preview-drawer node-form-live-drawer">
    <div className="node-form-pane-switch fd-segments" role="group" aria-label="表单视图" inert={confirmDismiss}>
      <button type="button" aria-controls={editorId} aria-pressed={pane === 'edit'} onClick={() => setPane('edit')}>编辑字段</button>
      <button type="button" aria-controls={`${editorId}-preview`} aria-pressed={pane === 'preview'} onClick={() => setPane('preview')}>实时预览</button>
    </div>
    <div className="node-form-live-workspace" data-pane={pane} inert={confirmDismiss}>
      <form id={editorId} ref={editor} className="node-form-editor" onSubmit={save} onChange={() => setError('')} noValidate>
        <div className="node-form-pane-heading">
          <h3>表单字段 <span>{fields.length} 项</span></h3>
          <button type="button" className="secondary node-form-add-field" onClick={addField} disabled={fieldLimitReached}>
            <Plus size={15} />添加字段
          </button>
        </div>
        <div className="node-form-edit-body">
          {fields.length > 0 ? <ul className="node-form-edit-list">
            {fields.map((field, index) => <EditorField key={field.id} field={field} index={index}
              focusName={focusId === field.id} expanded={activeField === field.id} configurations={fieldConfigurations.current}
              select={() => selectField(field.id)}
              change={next => setFields(current => current.map(entry => entry.id === field.id ? next : entry))}
              remove={() => removeField(index)} />)}
          </ul> : <p className="node-form-edit-help">添加字段，指定这个节点需要填写的内容。</p>}
        </div>
      </form>
      <section className="node-form-live-preview" id={`${editorId}-preview`} ref={preview} aria-label="实时预览">
        <FormPreviewContent schema={draft} displayTitle={changed ? displayTitle : sourceTitle} activeFieldId={activeField} live />
      </section>
    </div>
    <div className="node-form-edit-footer">
      {error && <p role="alert" className="form-error">{error}</p>}
      <div className="node-form-footer-row">
        <div className="node-form-footer-status">
          <span role="status">{confirmDismiss ? '放弃未保存的修改？' : changed ? '有未保存的修改' : ''}</span>
          {removed && !confirmDismiss && <>
            <button type="button" className="node-form-undo" onClick={undoRemove} disabled={fieldLimitReached}>
              <Undo2 size={14} />撤销删除
            </button>
            {fieldLimitReached && <span>已达字段上限</span>}
          </>}
        </div>
        <div className="node-form-edit-buttons">
          {confirmDismiss ? <>
            <button type="button" className="secondary node-form-discard" onClick={close}>放弃修改</button>
            <button type="button" className="primary" ref={keepButton} onClick={keepEditing}>继续编辑</button>
          </> : <>
            <button type="button" className="secondary" ref={cancelButton} onClick={() => { if (canDismiss()) close(); }}>取消</button>
            {conflict && <button type="submit" form={editorId} className="secondary" value="copy">另存为模板</button>}
            <button type="submit" form={editorId} className="primary" disabled={!changed}>保存表单</button>
          </>}
        </div>
      </div>
    </div>
  </Modal>;
}
