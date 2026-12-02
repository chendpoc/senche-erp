import { parseDefinition, validatePublished, type Definition } from '../../../cloudfunctions/sencheWarehouse/workflow/definition.ts';
import { edgeId, nodeTitle, readDiagram, type Diagram, type DiagramLink, type DiagramNode } from './diagram.ts';
import type { TemplateLibrary } from './form-designer/library.ts';
import { nodeForms } from './form-designer/nodeBinding.ts';
import type { FormSchema, ScalarField } from './form-designer/schema.ts';

export function canBindWorkflowForm(kind: DiagramNode['kind']) {
  return kind === 'task' || kind === 'decision' || kind === 'lane';
}

export function workflowChoiceFields(form: FormSchema | undefined) {
  return form?.fields.filter((field): field is ScalarField => field.type === 'select' || field.type === 'radio') ?? [];
}

export function isReferenceLink(link: DiagramLink, from: DiagramNode, to: DiagramNode) {
  return link.route === 'reference' || from.kind === 'reference' || to.kind === 'reference'
    || (to.kind === 'lane' && to.parentId === from.id && !link.rework && !link.route);
}

export function buildWorkflowRelease(diagram: Diagram, library: TemplateLibrary, bindings: Record<string, string>): Definition {
  const { nodes, links } = readDiagram(diagram);
  const allNodes = new Map(nodes.map(node => [node.id, node]));
  const portableForms = new Map<string, FormSchema>();
  const workflowNodes = nodes.flatMap(node => {
    if (node.kind === 'reference') return [];
    const title = nodeTitle(node);
    if (!node.kind) throw new Error(`请设置「${title}」的节点类型，或标为仅作图示。`);
    if (canBindWorkflowForm(node.kind)) {
      const { form, label, status } = nodeForms(node.id, library, bindings);
      if (status) throw new Error(`「${title}」关联的${label}${status}，请重新选择表单。`);
      if (form) {
        const fields = form.fields.flatMap(field => field.type === 'repeat' ? field.columns : [field]);
        if (fields.some(field => field.type === 'file')) throw new Error(`「${title}」的表单含附件字段，请改用可发布的模板。`);
        if (form.fields.some(field => field.key === 'action') || fields.some(field => field.key === 'action')) {
          throw new Error(`「${title}」的表单使用了系统保留键 action，请在表单设计中修改。`);
        }
        portableForms.set(node.id, form);
      }
    } else if (bindings[node.id]) {
      throw new Error(`「${title}」的当前类型不能关联发布表单，请取消关联或修改节点类型。`);
    }
    return [{ id: node.id, kind: node.kind, title, owner: canBindWorkflowForm(node.kind) ? '管理员' : '', formId: '',
      ...(node.parentId ? { parentId: node.parentId } : {}) }];
  });

  const transitions = links.flatMap(link => {
    const from = allNodes.get(link.from)!;
    const to = allNodes.get(link.to)!;
    if (isReferenceLink(link, from, to)) return [];
    const id = edgeId(link);
    const title = link.label?.trim() || nodeTitle(to);
    const route = link.route ?? 'always';
    const edge = { id, from: link.from, to: link.to, title, port: link.rework ? 'back' : 'forward',
      ...(link.rework ? { rework: true } : {}) };
    if (route === 'action') return [{ ...edge, condition: { fieldId: 'action', operator: 'equals', value: id } }];
    if (route === 'fallback') return [{ ...edge, fallback: true }];
    if (route !== 'choice' && route !== 'empty') return [edge];
    const field = workflowChoiceFields(portableForms.get(from.id)).find(entry => entry.key === link.field);
    if (!field) throw new Error(`请为「${title}」选择起点表单中的单选字段。`);
    if (route === 'empty' && field.required) throw new Error(`「${title}」的必填字段不能使用空值条件。`);
    if (route === 'choice' && !field.options?.some(option => option.value === link.value)) {
      throw new Error(`请为「${title}」选择有效的表单选项。`);
    }
    return [{ ...edge, condition: { fieldId: field.key, operator: route === 'choice' ? 'equals' : 'empty', value: route === 'choice' ? link.value : '' } }];
  });
  const definition = parseDefinition({
    version: 1, nodes: workflowNodes, transitions, forms: [],
    portableForms: [...portableForms].map(([nodeId, schema]) => ({ nodeId, schema })),
    layout: Object.fromEntries(nodes.filter(node => node.kind !== 'reference').map(node => [node.id, { x: node.x, y: node.y }])),
  });
  for (const node of definition.nodes) {
    const outgoing = definition.transitions.filter(edge => edge.from === node.id);
    const actions = outgoing.filter(edge => edge.condition?.fieldId === 'action');
    if (actions.length && actions.length !== outgoing.length) {
      throw new Error(`「${node.title}」使用办理按钮时，每条出口都要配置为办理按钮。`);
    }
    const rules = outgoing.flatMap(edge => edge.condition && edge.condition.fieldId !== 'action' ? [edge.condition] : []);
    if (new Set(rules.map(rule => rule.fieldId)).size > 1
      || new Set(rules.map(rule => rule.operator === 'empty' ? '' : rule.value)).size !== rules.length) {
      throw new Error(`「${node.title}」的表单分支应使用同一个字段，且每个选项只出现一次。`);
    }
  }
  validatePublished(definition);
  return definition;
}

export function workflowReleaseJson(diagram: Diagram, library: TemplateLibrary, bindings: Record<string, string>) {
  const json = JSON.stringify(buildWorkflowRelease(diagram, library, bindings));
  if (new TextEncoder().encode(json).length > 60_000) throw new Error('流程和表单合计不能超过 60 KB。');
  return json;
}
