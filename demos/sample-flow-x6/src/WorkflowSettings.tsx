import { Field } from './FormParts';
import { nodeTitle, workflowKinds, type DiagramLink, type DiagramNode, type LinkRoute, type WorkflowKind } from './diagram';
import { nodeForms, readNodeFormLibrary } from './form-designer/nodeBinding';
import { canBindWorkflowForm, isReferenceLink, workflowChoiceFields } from './workflow-release';

export function WorkflowNodeSettings({ node, nodes, disabled, setKind, setParent }: {
  node: DiagramNode;
  nodes: DiagramNode[];
  disabled: boolean;
  setKind: (kind: WorkflowKind | undefined) => void;
  setParent: (parentId: string | undefined) => void;
}) {
  const groups = nodes.filter(candidate => candidate.kind === 'group');
  return <>
    <Field label="节点类型">
      <select aria-label="节点类型" disabled={disabled} value={node.kind ?? ''} onChange={event => {
        const kind = Object.keys(workflowKinds).find(candidate => candidate === event.target.value) as WorkflowKind | undefined;
        setKind(kind);
      }}>
        <option value="">请选择节点类型</option>
        {Object.entries(workflowKinds).map(([kind, label]) => <option key={kind} value={kind}>{label}</option>)}
      </select>
    </Field>
    {node.kind === 'lane' && <Field label="所属并行组">
      <select aria-label="所属并行组" disabled={disabled} value={node.parentId ?? ''} onChange={event => setParent(event.target.value || undefined)}>
        <option value="">{groups.length ? '请选择并行组' : '请先配置一个并行组'}</option>
        {groups.map(group => <option key={group.id} value={group.id}>{nodeTitle(group)}</option>)}
      </select>
    </Field>}
    {node.kind && <p className="step-description">{canBindWorkflowForm(node.kind) ? '发布后由管理员办理。'
      : node.kind === 'reference' ? '此节点保留在画布，不加入发布流程。'
        : '业务表单可以关联到办理、决策或并行任务。'}</p>}
  </>;
}

const routeLabels: Record<LinkRoute, string> = {
  always: '直接流转', action: '点击办理按钮', choice: '匹配表单选项', empty: '表单字段未填', fallback: '默认去向', reference: '仅作图示',
};

function readChoices(node: string) {
  try {
    const { library, bindings } = readNodeFormLibrary(localStorage);
    const binding = nodeForms(node, library, bindings);
    return workflowChoiceFields(binding.status ? undefined : binding.form);
  } catch {
    return [];
  }
}

export function WorkflowLinkSettings({ link, from, to, change }: {
  link: DiagramLink;
  from: DiagramNode;
  to: DiagramNode;
  change: (link: DiagramLink) => void;
}) {
  const route = link.route ?? 'always';
  const fields = route === 'choice' || route === 'empty' ? readChoices(link.from).filter(field => route !== 'empty' || !field.required) : [];
  const field = fields.find(entry => entry.key === link.field);
  return <>
    <Field label="连线名称">
      <input value={link.label ?? ''} maxLength={80} placeholder={nodeTitle(to)} onChange={event => change({ ...link, label: event.target.value })} />
    </Field>
    {from.kind === 'reference' || to.kind === 'reference' ? <p className="step-description">仅作图示的节点和连线不会加入发布流程。</p> : <>
      <Field label="分支方式">
        <select aria-label="分支方式" value={route} onChange={event => {
          const next = Object.keys(routeLabels).find(candidate => candidate === event.target.value) as LinkRoute | undefined;
          if (next) change({ ...link, route: next, field: undefined, value: undefined });
        }}>
          {Object.entries(routeLabels).filter(([key]) => !link.rework || ['action', 'reference'].includes(key))
            .map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </Field>
      {isReferenceLink(link, from, to) && <p className="step-description">此连线供画布查看，不加入发布流程。</p>}
      {(route === 'choice' || route === 'empty') && <>
        <Field label="起点表单字段">
          <select aria-label="起点表单字段" value={field?.key ?? ''} onChange={event => change({ ...link, field: event.target.value, value: undefined })}>
            <option value="">{fields.length ? '请选择字段' : '请先关联有可用选项的表单'}</option>
            {fields.map(entry => <option key={entry.key} value={entry.key}>{entry.label}</option>)}
          </select>
        </Field>
        {route === 'choice' && <Field label="匹配选项">
          <select aria-label="匹配选项" value={link.value ?? ''} disabled={!field} onChange={event => change({ ...link, value: event.target.value })}>
            <option value="">请选择选项</option>
            {field?.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
          </select>
        </Field>}
      </>}
    </>}
  </>;
}
