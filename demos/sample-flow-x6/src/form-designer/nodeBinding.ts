import { isFlowNode } from '../flow.ts';
import { formNumbers, libraryForms, nodeBindingStorageKey, numberedFormTitle, parseLibrary, parseNodeBindings,
  templateStorageKey, type TemplateLibrary } from './library.ts';
import { nodeFormIds } from './nodeTemplates.ts';

export const useDefaultNodeForm = '@default';

export function nodeForms(node: string, library: TemplateLibrary, bindings: Record<string, string>) {
  const forms = libraryForms(library);
  const numbers = formNumbers(forms);
  const byId = new Map(forms.map(form => [form.id, form]));
  const defaults = isFlowNode(node) ? nodeFormIds[node] : [];
  const defaultForm = byId.get(defaults[0]);
  const override = bindings[node];
  const selection = override ?? (defaultForm ? useDefaultNodeForm : '');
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

export function readNodeFormLibrary(storage: Pick<Storage, 'getItem'>) {
  return { library: parseLibrary(storage.getItem(templateStorageKey)), bindings: parseNodeBindings(storage.getItem(nodeBindingStorageKey)) };
}
