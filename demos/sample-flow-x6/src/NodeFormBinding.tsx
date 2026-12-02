import { FilePenLine, FileText } from 'lucide-react';
import { lazy, Suspense, useEffect, useState } from 'react';
import { Field } from './FormParts';
import { isFlowNode } from './flow';
import {
  canReuseNodeTemplate, formNumbers, libraryForms, nodeBindingStorageKey, numberedFormTitle, parseLibrary, parseNodeBindings,
  saveNodeTemplate, templateStorageKey, type TemplateLibrary,
} from './form-designer/library';
import { nodeFormIds } from './form-designer/nodeTemplates';
import { newSchema, type FormSchema } from './form-designer/schema';

const Preview = lazy(() => import('./form-designer/FormPreview').then(module => ({ default: module.FormPreview })));
const Editor = lazy(() => import('./NodeFormEditor').then(module => ({ default: module.NodeFormEditor })));
const useDefault = '@default';

function nodeForms(node: string, library: TemplateLibrary, bindings: Record<string, string>) {
  const forms = libraryForms(library);
  const numbers = formNumbers(forms);
  const byId = new Map(forms.map(form => [form.id, form]));
  const defaults = isFlowNode(node) ? nodeFormIds[node] : [];
  const defaultForm = byId.get(defaults[0]);
  const override = bindings[node];
  const selection = override ?? (defaultForm ? useDefault : '');
  const id = override ?? defaultForm?.id;
  const bound = id ? byId.get(id) : undefined;
  const archivedIds = new Set(library.archivedIds);
  const form = bound?.fields.length ? bound : undefined;
  const options = forms.filter(template => template.fields.length && !archivedIds.has(template.id));
  return {
    selection, defaultForm, form, options, numbers,
    sources: defaults.flatMap(templateId => {
      const template = byId.get(templateId);
      return template?.fields.length && template.id !== form?.id ? [template] : [];
    }),
    archivedIds,
    status: id && archivedIds.has(id) ? '已归档' : id && !form ? '不可用' : '',
    label: bound ? numberedFormTitle(bound, numbers) : id ? '原表单' : '未关联表单',
    error: '',
  };
}

function readNodeForms(node: string) {
  try {
    return nodeForms(node, parseLibrary(localStorage.getItem(templateStorageKey)),
      parseNodeBindings(localStorage.getItem(nodeBindingStorageKey)));
  } catch {
    return {
      selection: '', defaultForm: undefined, form: undefined, options: [], sources: [],
      numbers: new Map<string, string>(), archivedIds: new Set<string>(), status: '', label: '', error: '暂时无法读取表单设计。',
    };
  }
}

type EditSession = {
  draft: FormSchema;
  sourceTitle?: string;
  displayTitle?: string;
  startingPane: 'edit' | 'preview';
  selection: string;
  source: string | undefined;
  status: string;
};

export function NodeFormBinding({ node, nodeLabel, editable }: { node: string; nodeLabel: string; editable: boolean }) {
  const [config, setConfig] = useState(() => readNodeForms(node));
  const [preview, setPreview] = useState<FormSchema>();
  const [editor, setEditor] = useState<EditSession>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    function refresh(event: StorageEvent) {
      if (event.key === templateStorageKey || event.key === nodeBindingStorageKey || event.key === null) {
        setConfig(readNodeForms(node));
        setPreview(undefined);
      }
    }
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [node]);

  function choose(selection: string) {
    if (!editable) return;
    const current = readNodeForms(node);
    if (current.error) {
      setConfig(current);
      return;
    }
    const selectedId = selection === useDefault ? current.defaultForm?.id : selection;
    if (selection && !current.options.some(form => form.id === selectedId)) {
      setConfig(current);
      setError('此表单已不可选，请重新选择。');
      return;
    }
    try {
      const bindings = parseNodeBindings(localStorage.getItem(nodeBindingStorageKey));
      if (selection === useDefault || (!selection && !current.defaultForm)) delete bindings[node];
      else bindings[node] = selection;
      localStorage.setItem(nodeBindingStorageKey, JSON.stringify(bindings));
      setConfig(readNodeForms(node));
      setPreview(undefined);
      setError('');
      setNotice('');
    } catch {
      setError('关联未保存，请重试。');
    }
  }

  function edit() {
    try {
      const library = parseLibrary(localStorage.getItem(templateStorageKey));
      const bindings = parseNodeBindings(localStorage.getItem(nodeBindingStorageKey));
      const { form, selection, status, numbers } = nodeForms(node, library, bindings);
      const suffix = `（${nodeLabel.slice(0, 24)}）`;
      const draft = form ? structuredClone(form) : { ...newSchema(), title: `${nodeLabel.slice(0, 76)}表单` };
      const reuse = form && canReuseNodeTemplate(library, bindings, node, form.id);
      if (form && !reuse) {
        draft.title = `${form.title.slice(0, 80 - suffix.length)}${suffix}`;
      }
      setError('');
      setNotice('');
      const sourceTitle = form && numberedFormTitle(form, numbers);
      setEditor({ draft, selection, status, source: form && JSON.stringify(form),
        sourceTitle, displayTitle: reuse ? sourceTitle : undefined, startingPane: form ? 'preview' : 'edit' });
    } catch {
      setError('暂时无法读取表单设计。');
    }
  }

  function save(draft: FormSchema, copy: boolean) {
    if (!editable || !editor) throw new Error('当前无法编辑节点表单。');
    const storedLibrary = localStorage.getItem(templateStorageKey);
    const library = parseLibrary(storedLibrary);
    const bindings = parseNodeBindings(localStorage.getItem(nodeBindingStorageKey));
    const current = nodeForms(node, library, bindings);
    if (copy) {
      const { library: next } = saveNodeTemplate(library, {}, node, { ...draft, title: `${draft.title.slice(0, 76)}（另存）` });
      localStorage.setItem(templateStorageKey, JSON.stringify(next));
      setConfig(nodeForms(node, next, bindings));
      setNotice('已另存到表单设计器。');
      return;
    }
    if (current.selection !== editor.selection || current.status !== editor.status
      || (current.form && JSON.stringify(current.form)) !== editor.source) {
      throw new Error('节点表单已更新。可以把当前修改另存到表单设计器。', { cause: 'template-conflict' });
    }
    const next = saveNodeTemplate(library, bindings, node, draft);
    const serialized = JSON.stringify(next.library);
    localStorage.setItem(templateStorageKey, serialized);
    try {
      if (next.bindings[node] !== bindings[node]) localStorage.setItem(nodeBindingStorageKey, JSON.stringify(next.bindings));
    } catch (reason) {
      if (localStorage.getItem(templateStorageKey) === serialized) {
        if (storedLibrary === null) localStorage.removeItem(templateStorageKey);
        else localStorage.setItem(templateStorageKey, storedLibrary);
      }
      throw reason;
    }
    setConfig(nodeForms(node, next.library, next.bindings));
    setNotice('表单已保存。');
  }

  return <section className="node-form-binding" aria-label="节点表单">
    <h3 className="node-form-label">节点表单</h3>
    {editable ? <Field label="关联表单">
      <select value={config.selection} disabled={Boolean(config.error)} onChange={event => choose(event.target.value)}>
        {config.defaultForm && <option value={useDefault}
          disabled={config.archivedIds.has(config.defaultForm.id) || !config.defaultForm.fields.length}>
          使用节点默认（{numberedFormTitle(config.defaultForm, config.numbers)}）
        </option>}
        <option value="">不关联表单</option>
        {config.status && config.selection !== useDefault &&
          <option value={config.selection} disabled>{config.label}（{config.status}）</option>}
        {config.options.length > 0 && <optgroup label="表单设计器">
          {config.options.map(form => <option key={form.id} value={form.id}>{numberedFormTitle(form, config.numbers)}</option>)}
        </optgroup>}
      </select>
    </Field> : config.label && <p className="node-form-name">{config.label}</p>}
    {config.status && <p className="step-description">关联表单{config.status}。{config.form && '可查看原表单。'}</p>}
    {(error || config.error) && <p className="form-error" role="alert">{error || config.error}</p>}
    {notice && <p className="form-success" role="status">{notice}</p>}
    {(config.form || editable) && <div className="node-form-actions">
      {config.form && <button type="button" className="secondary" onClick={editable ? edit : () => setPreview(config.form)}>
        <FileText size={15} />查看表单
      </button>}
      {editable && !config.form && <button type="button" className="secondary" onClick={edit} disabled={Boolean(config.error)}>
        <FilePenLine size={15} />添加表单
      </button>}
    </div>}
    {config.sources.length > 0 && <details className="node-form-sources">
      <summary>节点内置表单（{config.sources.length}）</summary>
      <ul className="node-form-source-list">
        {config.sources.map(form => <li key={form.id}>
          <button type="button" className="secondary" onClick={() => setPreview(form)}>
            查看 {numberedFormTitle(form, config.numbers)}{config.archivedIds.has(form.id) && '（已归档）'}
          </button>
        </li>)}
      </ul>
    </details>}
    {preview && <Suspense fallback={<p role="status">正在打开表单…</p>}>
      <Preview schema={preview} displayTitle={numberedFormTitle(preview, config.numbers)} close={() => setPreview(undefined)} presentation="drawer" />
    </Suspense>}
    {editor && <Suspense fallback={<p role="status">正在打开表单编辑…</p>}>
      <Editor schema={editor.draft} sourceTitle={editor.sourceTitle} displayTitle={editor.displayTitle}
        startingPane={editor.startingPane} onSave={save} close={() => setEditor(undefined)} />
    </Suspense>}
  </section>;
}
