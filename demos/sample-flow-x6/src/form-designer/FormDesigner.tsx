import { Archive, ArchiveRestore, ArrowDownToLine, CalendarDays, CheckSquare, ChevronDown, ChevronRight, CircleDot,
  Eye, FileJson, GripVertical, Hash, ListTodo, MoreHorizontal, Paperclip, Plus, Save, Table2, Type, Upload, WrapText } from 'lucide-react';
import { createPortal } from 'react-dom';
import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';
import { FieldSettings } from './FieldSettings';
import { FieldMock, FormPreview } from './FormPreview';
import { fieldLabels, importSchema, maxFields, maxSchemaBytes, moveField, newField, newSchema, parseSchema,
  schemaJson, type DesignerField, type DetailField, type FieldType, type FormSchema } from './schema.ts';
import { builtInForms, formNumbers, libraryForms, numberedFormTitle, parseLibrary, templateStorageKey, updateLibrary, upsert,
  type LibraryAction, type TemplateLibrary } from './library.ts';
import './designer.css';

const dragMime = 'application/x-senche-form-field';
const icons = {
  text: Type, textarea: WrapText, number: Hash, date: CalendarDays, select: ListTodo, radio: CircleDot,
  checkbox: CheckSquare, file: Paperclip, repeat: Table2,
};
const types = Object.keys(fieldLabels) as FieldType[];
type Selection = { id: string; columnId?: string };
type DragItem = { fieldId: string } | { type: FieldType };

function loadLibrary(): TemplateLibrary & { error?: string } {
  try {
    return parseLibrary(localStorage.getItem(templateStorageKey));
  } catch {
    return { templates: [], archivedIds: [], error: '无法读取本地表单列表。可从示例开始或导入 JSON。' };
  }
}

function templateSnapshot(library: TemplateLibrary, id: string) {
  return JSON.stringify([library.templates.find((entry) => entry.id === id), library.archivedIds.includes(id)]);
}

export default function FormDesigner({ active, sessionTarget }: { active: boolean; sessionTarget: HTMLElement | null }) {
  const more = useRef<HTMLDetailsElement>(null);
  const importer = useRef<HTMLInputElement>(null);
  const formName = useRef<HTMLInputElement>(null);
  const draftSnapshots = useRef(new Map<string, string>());
  const [library, setLibrary] = useState(loadLibrary);
  const [forms, setForms] = useState(() => libraryForms(library));
  const [currentId, setCurrentId] = useState(forms[0].id);
  const [archiveView, setArchiveView] = useState(false);
  const [selection, setSelection] = useState<Selection>();
  const [drag, setDrag] = useState<DragItem>();
  const [targetSlot, setTargetSlot] = useState<number>();
  const [preview, setPreview] = useState<FormSchema>();
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const [importing, setImporting] = useState(false);
  const shown = forms.filter((entry) => library.archivedIds.includes(entry.id) === archiveView);
  const hasForm = shown.length > 0;
  const form = shown.find((entry) => entry.id === currentId) ?? shown[0] ?? forms[0];
  const numbers = formNumbers(libraryForms(library));
  const number = numbers.get(form.id);
  const rootField = form.fields.find((field) => field.id === selection?.id);
  const parent = selection?.columnId && rootField?.type === 'repeat' ? rootField : undefined;
  const selected = parent ? parent.columns.find((field) => field.id === selection?.columnId) : rootField;
  const saved = library.templates.find((entry) => entry.id === form.id);
  const status = archiveView ? '已归档' : saved === form ? '已保存到本机' : builtInForms.includes(form) ? '节点内置模板' : '有未保存的更改';

  const refreshLibrary = useCallback((next: ReturnType<typeof loadLibrary>) => {
    setLibrary(next);
    setForms((current) => current.filter((entry) => draftSnapshots.current.has(entry.id)).reduce(upsert, libraryForms(next)));
  }, []);

  useEffect(() => {
    if (active) refreshLibrary(loadLibrary());
    else setPreview(undefined);
  }, [active, refreshLibrary]);

  useEffect(() => {
    function sync(event: StorageEvent) {
      if (event.storageArea === localStorage && (event.key === templateStorageKey || event.key === null)) {
        refreshLibrary(loadLibrary());
      }
    }
    window.addEventListener('storage', sync);
    return () => window.removeEventListener('storage', sync);
  }, [refreshLibrary]);

  function patchForm(patch: Partial<FormSchema>) {
    if (archiveView || !hasForm) return;
    if (!draftSnapshots.current.has(form.id)) draftSnapshots.current.set(form.id, templateSnapshot(library, form.id));
    setForms((entries) => entries.map((entry) => entry.id === form.id ? { ...entry, ...patch } : entry));
    setNotice(undefined);
  }

  function selectTemplate(entry: FormSchema) {
    setCurrentId(entry.id);
    setSelection(undefined);
    setNotice(undefined);
  }

  function addTemplate(entry: FormSchema) {
    draftSnapshots.current.set(entry.id, templateSnapshot(library, entry.id));
    setArchiveView(false);
    setForms((current) => [entry, ...current]);
    selectTemplate(entry);
    requestAnimationFrame(() => formName.current?.focus());
  }

  function switchLibrary(showArchived: boolean) {
    setArchiveView(showArchived);
    setSelection(undefined);
    setNotice(undefined);
  }

  function selectField(id?: string, columnId?: string) {
    setSelection(id ? { id, columnId } : undefined);
  }

  function addField(type: FieldType, slot = form.fields.length) {
    if (form.fields.length >= maxFields) return;
    const field = newField(type, form.fields);
    patchForm({ fields: [...form.fields.slice(0, slot), field, ...form.fields.slice(slot)] });
    selectField(field.id);
  }

  function updateRoot(next: DesignerField) {
    patchForm({ fields: form.fields.map((field) => field.id === next.id ? next : field) });
  }

  function updateField(next: DesignerField) {
    if (parent && next.type !== 'repeat') updateRoot({ ...parent, columns: parent.columns.map((column) => column.id === next.id ? next : column) });
    else updateRoot(next);
  }

  function moveSelected(direction: -1 | 1) {
    if (!selection) return;
    const offset = direction < 0 ? -1 : 2;
    if (parent) {
      const index = parent.columns.findIndex((column) => column.id === selection.columnId);
      updateRoot({ ...parent, columns: moveField(parent.columns, index, index + offset) });
    } else {
      const index = form.fields.findIndex((field) => field.id === selection.id);
      patchForm({ fields: moveField(form.fields, index, index + offset) });
    }
  }

  function removeSelected() {
    if (!selection) return;
    if (parent) {
      updateRoot({ ...parent, columns: parent.columns.filter((column) => column.id !== selection.columnId) });
      selectField(parent.id);
    } else {
      patchForm({ fields: form.fields.filter((entry) => entry.id !== selection.id) });
      selectField();
    }
  }

  function beginDrag(event: DragEvent, item: DragItem) {
    event.dataTransfer.setData(dragMime, JSON.stringify(item));
    event.dataTransfer.effectAllowed = 'fieldId' in item ? 'move' : 'copy';
    setDrag(item);
  }

  function endDrag() {
    setDrag(undefined);
    setTargetSlot(undefined);
  }

  function watchDrop(event: DragEvent, slot: number) {
    if (!drag || !event.dataTransfer.types.includes(dragMime)) return;
    if ('type' in drag && form.fields.length >= maxFields) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'type' in drag ? 'copy' : 'move';
    setTargetSlot(slot);
  }

  function drop(event: DragEvent, slot: number) {
    if (!drag || !event.dataTransfer.types.includes(dragMime)) return;
    event.preventDefault();
    if ('type' in drag) addField(drag.type, slot);
    else {
      const from = form.fields.findIndex((field) => field.id === drag.fieldId);
      patchForm({ fields: moveField(form.fields, from, slot) });
      selectField(drag.fieldId);
    }
    endDrag();
  }

  function cardSlot(event: DragEvent, index: number) {
    const box = event.currentTarget.getBoundingClientRect();
    return index + Number(event.clientY > box.top + box.height / 2);
  }

  function act(action: LibraryAction | 'export' | 'preview') {
    if (!hasForm) return;
    if (more.current) more.current.open = false;
    setNotice(undefined);
    try {
      const source = schemaJson(form, true);
      if (action === 'preview') {
        const parsed = parseSchema(form);
        if (!parsed.fields.length) throw new Error('请添加至少一个字段后再预览。');
        setPreview(parsed);
        return;
      }
      if (action !== 'export') {
        const latest = loadLibrary();
        if (latest.error) throw new Error('本地表单列表无法读取。请先导出 JSON 备份当前表单。');
        const original = draftSnapshots.current.get(form.id) ?? templateSnapshot(library, form.id);
        if (templateSnapshot(latest, form.id) !== original) {
          throw new Error('此表单的已保存版本已更新。请先导出当前草稿，再刷新后编辑。');
        }
        const next = updateLibrary(latest, form, action);
        localStorage.setItem(templateStorageKey, JSON.stringify(next));
        draftSnapshots.current.delete(form.id);
        refreshLibrary(next);
        if (action === 'archive' || action === 'restore') {
          setArchiveView(action === 'archive');
          setCurrentId(form.id);
          setSelection(undefined);
        }
        setNotice({
          text: action === 'archive' ? '表单已归档。' : action === 'restore' ? '表单已恢复，可以继续编辑。' : '表单已保存到本机。',
          error: false,
        });
        return;
      }
      const url = URL.createObjectURL(new Blob([source], { type: 'application/json' }));
      const link = document.createElement('a');
      link.href = url;
      link.download = `${form.title.trim().replace(/[\\/:*?"<>|]/g, '_')}.json`;
      link.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
      setNotice({ text: '已导出表单定义。', error: false });
    } catch (error) {
      if (!form.title.trim()) formName.current?.focus();
      setNotice({ text: error instanceof Error ? error.message : '操作失败，请重试。', error: true });
    }
  }

  async function loadFile(file?: File) {
    if (more.current) more.current.open = false;
    if (!file) return;
    setImporting(true);
    try {
      if (file.size > maxSchemaBytes) throw new Error('模板大小不能超过 500 KB。');
      addTemplate(importSchema(await file.text()));
      setNotice({ text: '已导入为新草稿，可继续编辑。', error: false });
    } catch (error) {
      setNotice({ text: error instanceof Error ? error.message : '无法读取模板文件。', error: true });
    } finally {
      setImporting(false);
    }
  }

  return (
    <main>
      {active && sessionTarget && createPortal(
        <section className="fd-sessions" aria-label="表单列表">
          <div className="fd-session-heading">
            <h2>{archiveView ? '已归档' : '表单'}</h2>
            <button type="button" className="icon-button" aria-label="新建表单" title="新建表单"
              onClick={() => addTemplate(newSchema())}><Plus size={17} /></button>
          </div>
          <div className="fd-session-list">
            {shown.map((entry) => {
              const title = numberedFormTitle(entry, numbers);
              return <button type="button" key={entry.id} className="fd-session"
                aria-current={entry.id === form.id ? 'true' : undefined} title={title} onClick={() => selectTemplate(entry)}>
                <FileJson size={15} /><span>{title}</span>
              </button>;
            })}
            {!hasForm && <p className="fd-empty-note">{archiveView ? '暂无归档表单' : '暂无表单'}</p>}
          </div>
          <button type="button" className="fd-sessions-archive" onClick={() => switchLibrary(!archiveView)}>
            {archiveView ? <ArchiveRestore size={14} /> : <Archive size={14} />}
            {archiveView ? '返回表单' : '已归档'}
          </button>
        </section>,
        sessionTarget,
      )}
      <nav className="breadcrumbs" aria-label="当前位置"><span>样品管理</span><ChevronRight size={12} /><strong>表单设计</strong></nav>
      <div className="page-title fd-page-title">
        <h1>表单设计</h1>
        <div className="page-actions fd-page-actions">
          <input ref={importer} type="file" accept=".json,application/json" aria-label="导入 JSON" hidden
            disabled={importing} onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; void loadFile(file); }} />
          <details className="fd-more" ref={more} onKeyDown={(event) => {
            if (event.key === 'Escape') { event.currentTarget.open = false; event.currentTarget.querySelector('summary')?.focus(); }
          }}>
            <summary className="secondary"><MoreHorizontal size={16} />更多</summary>
            <div className="fd-more-menu">
              <button type="button" disabled={importing} onClick={() => importer.current?.click()}><Upload size={15} />导入 JSON</button>
              <button type="button" data-action="export" disabled={!hasForm} onClick={() => act('export')}><ArrowDownToLine size={15} />导出 JSON</button>
              {!archiveView && <button type="button" disabled={!hasForm} onClick={() => act('archive')}><Archive size={15} />归档</button>}
            </div>
          </details>
          <button className="secondary" type="button" disabled={!hasForm} onClick={() => act('preview')}><Eye size={16} />预览</button>
          {archiveView
            ? <button className="primary" type="button" disabled={!hasForm} onClick={() => act('restore')}><ArchiveRestore size={16} />恢复</button>
            : <button className="primary" type="button" disabled={!hasForm} onClick={() => act('save')}><Save size={16} />保存</button>}
        </div>
      </div>
      {library.error && <p className="form-error fd-notice" role="alert">{library.error}</p>}
      {notice && <p className={`fd-notice ${notice.error ? 'form-error' : 'form-success'}`} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
      <div className={`fd-layout${archiveView || !hasForm ? ' is-readonly' : ''}`}>
        {!archiveView && hasForm && <aside className="fd-pane fd-sidebar" aria-label="字段组件">
            <div className="fd-panel-head fd-palette-head"><h2>添加字段</h2></div>
            <div className="fd-palette">
              {types.map((type) => {
                const Icon = icons[type];
                return <button key={type} type="button" className="fd-component" aria-label={`添加${fieldLabels[type]}`}
                  disabled={form.fields.length >= maxFields} draggable={form.fields.length < maxFields}
                  onDragStart={(event) => beginDrag(event, { type })} onDragEnd={endDrag} onClick={() => addField(type)}>
                  <Icon size={16} /><span>{fieldLabels[type]}</span><GripVertical size={13} className="fd-palette-grip" />
                </button>;
              })}
            </div>
        </aside>}
        {hasForm ? <>
        <section className={`fd-pane fd-canvas${drag ? ' is-dragging' : ''}`} aria-label="表单画布" onDragLeave={(event) => {
          if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setTargetSlot(undefined);
        }}>
          <div className="fd-canvas-stage">
            <div className="fd-sheet">
              <header className="fd-sheet-header">
                <div className="fd-sheet-name">
                  {number && <span className="fd-sheet-number" aria-label={`表单编号 ${number}`}>{number}</span>}
                  <input ref={formName} aria-label="表单名称" placeholder="输入表单名称" value={form.title} maxLength={80}
                    readOnly={archiveView} onChange={(event) => patchForm({ title: event.target.value })} />
                </div>
                <div className="fd-sheet-meta">
                  <details>
                    <summary>说明</summary>
                    <textarea aria-label="表单说明" rows={2} value={form.description} maxLength={360}
                      readOnly={archiveView} onChange={(event) => patchForm({ description: event.target.value })} />
                  </details>
                  <span>{status}</span>
                </div>
              </header>
              <div className="fd-canvas-grid">
                {form.fields.map((field, index) => {
                  const Icon = icons[field.type];
                  const active = selection?.id === field.id;
                  const before = targetSlot === index;
                  const after = targetSlot === index + 1 && index === form.fields.length - 1;
                  return <article key={field.id} data-field={field.id} data-width={field.width}
                    className={`fd-field-card${active ? ' is-selected' : ''}${before ? ' drop-before' : ''}${after ? ' drop-after' : ''}`}
                    onDragOver={(event) => watchDrop(event, cardSlot(event, index))}
                    onDrop={(event) => drop(event, cardSlot(event, index))}>
                    <div className="fd-card-head">
                      {!archiveView && <button className="fd-drag-handle" type="button" aria-label={`拖动${field.label}`} title="拖动排序，也可在属性面板上移或下移" draggable
                        onDragStart={(event) => beginDrag(event, { fieldId: field.id })} onDragEnd={endDrag}
                        onClick={() => selectField(field.id)}><GripVertical size={15} /></button>}
                      <button className="fd-card-title" type="button" aria-expanded={!archiveView && active} onClick={() => selectField(!active ? field.id : undefined)}>
                        <Icon size={14} /><strong>{active && !archiveView ? fieldLabels[field.type] : field.label || '未命名字段'}</strong>
                        {field.required && !active && <span className="fd-required" aria-label="必填">*</span>}
                        {!archiveView && <ChevronDown size={13} className={active ? 'fd-chevron-open' : ''} />}
                      </button>
                    </div>
                    {active && selected && !archiveView
                      ? <FieldSettings schema={form} field={selected} parent={parent} change={updateField} select={selectField}
                        move={moveSelected} remove={removeSelected} updateTable={(table: DetailField) => updateRoot(table)} />
                      : <div className="fd-field-mock-area" onClick={() => !archiveView && selectField(field.id)}><FieldMock field={field} /></div>}
                  </article>;
                })}
              </div>
              {!archiveView && (form.fields.length === 0 || drag) && <div className={`fd-drop-end${targetSlot === form.fields.length ? ' is-target' : ''}${form.fields.length ? '' : ' is-empty'}`}
                onDragOver={(event) => watchDrop(event, form.fields.length)} onDrop={(event) => drop(event, form.fields.length)}>
                <Plus size={15} />{form.fields.length ? '放在末尾' : '点选左侧字段，或拖到这里'}
              </div>}
            </div>
          </div>
        </section>
        </> : <div className="fd-pane fd-empty-library"><Archive size={28} /><h2>{archiveView ? '暂无归档表单' : '暂无表单'}</h2></div>}
      </div>
      {preview && <FormPreview schema={preview} displayTitle={numberedFormTitle(preview, numbers)} close={() => setPreview(undefined)} />}
    </main>
  );
}
