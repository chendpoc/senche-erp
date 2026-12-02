import { exampleForms, parseSchema, schemaJson, type FormSchema } from './schema.ts';
import { nodeForms } from './nodeTemplates.ts';

export const templateStorageKey = 'senche.form-designer.v1';
export const nodeBindingStorageKey = 'senche.sample-flow.form-bindings.v1';

export function parseNodeBindings(raw: string | null): Record<string, string> {
  const saved: unknown = JSON.parse(raw ?? '{}');
  if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new Error('无法读取节点表单关联。');
  return Object.fromEntries(Object.entries(saved).filter(([, id]) => typeof id === 'string'));
}

export type TemplateLibrary = { templates: FormSchema[]; archivedIds: string[] };
export type LibraryAction = 'save' | 'archive' | 'restore';

export function upsert(entries: FormSchema[], form: FormSchema) {
  return entries.some((entry) => entry.id === form.id)
    ? entries.map((entry) => entry.id === form.id ? form : entry)
    : [...entries, form];
}

const nodeFormIds = new Set(nodeForms.map(form => form.id));
export const builtInForms = [...nodeForms, ...exampleForms.filter(form => !nodeFormIds.has(form.id))];

export function formNumbers(forms: readonly FormSchema[]): Map<string, string> {
  return new Map(forms.map((form, index) => [form.id, String(index + 1).padStart(2, '0')]));
}

export function numberedFormTitle(form: FormSchema, numbers: ReadonlyMap<string, string>) {
  const title = form.title || '未命名表单';
  const number = numbers.get(form.id);
  return number ? `${number} ${title}` : title;
}

export function parseLibrary(raw: string | null): TemplateLibrary {
  if (raw === null) return { templates: [], archivedIds: [] };
  const saved: unknown = JSON.parse(raw);
  // The first local editor build saved templates as a plain array.
  if (Array.isArray(saved)) return { templates: saved.map(parseSchema), archivedIds: [] };
  if (!saved || typeof saved !== 'object' || !('templates' in saved) || !('archivedIds' in saved)
    || !Array.isArray(saved.templates) || !Array.isArray(saved.archivedIds)) throw new Error('模板库格式无效。');
  const templates = saved.templates.map(parseSchema);
  const ids = new Set(templates.map((entry) => entry.id));
  if (ids.size !== templates.length || saved.archivedIds.some((id) => typeof id !== 'string' || !ids.has(id))) {
    throw new Error('模板库包含无效的模板引用。');
  }
  return { templates, archivedIds: [...new Set<string>(saved.archivedIds)] };
}

export function libraryForms(library: TemplateLibrary) {
  return library.templates.reduce((forms, form) => {
    const original = form.fields.length ? undefined : builtInForms.find(template => template.id === form.id);
    return upsert(forms, original ? { ...form, fields: original.fields } : form);
  }, builtInForms);
}

export function updateLibrary(library: TemplateLibrary, form: FormSchema, action: LibraryAction): TemplateLibrary {
  const isArchived = library.archivedIds.includes(form.id);
  if (isArchived && action !== 'restore') throw new Error('此模板已归档，请恢复后再编辑。');
  if (action === 'restore') {
    if (!isArchived) return library;
    return { ...library, archivedIds: library.archivedIds.filter((id) => id !== form.id) };
  }
  if (!form.fields.length && builtInForms.some(template => template.id === form.id)) {
    throw new Error('节点内置模板至少需要一个字段。');
  }
  return {
    templates: upsert(library.templates, parseSchema(form)),
    archivedIds: action === 'archive' ? [...library.archivedIds, form.id] : library.archivedIds,
  };
}

export function canReuseNodeTemplate(library: TemplateLibrary, bindings: Record<string, string>, node: string, id: string) {
  return bindings[node] === id && library.templates.some(form => form.id === id)
    && !library.archivedIds.includes(id) && !builtInForms.some(template => template.id === id)
    && !Object.entries(bindings).some(([other, formId]) => other !== node && formId === id);
}

export function saveNodeTemplate(library: TemplateLibrary, bindings: Record<string, string>, node: string, draft: FormSchema) {
  if (!draft.fields.length) throw new Error('请至少添加一个表单项。');
  const id = canReuseNodeTemplate(library, bindings, node, draft.id) ? draft.id : crypto.randomUUID();
  const form = { ...draft, id };
  schemaJson(form);
  return {
    library: updateLibrary(library, form, 'save'),
    bindings: { ...bindings, [node]: id },
  };
}
