import { ClipboardCheck, Download, Eye, Pencil, Plus, Save, Undo2, Workflow } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import { mockApprovalMembers } from './approval-preview';
import { editNode, edgeId, linkProblem, loadDiagram, makeNode, nodeSubtitle, nodeTitle, placeNode, removeNode,
  saveDiagram, setNodeKind, type Diagram, type DiagramLink } from './diagram';
import { isFlowNode } from './flow';
import { readNodeFormLibrary } from './form-designer/nodeBinding';
import { NodeFormBinding } from './NodeFormBinding';
import { OnsiteReleaseSettings } from './OnsiteReleaseSettings';
import { StepPanel } from './StepPanel';
import type { Actor, Sample } from './sample';
import { WorkflowLinkSettings, WorkflowNodeSettings } from './WorkflowSettings';
import { downloadWorkflowFile, workflowReleaseJson } from './workflow-release';

const FlowCanvas = lazy(() => import('./FlowCanvas').then((module) => ({ default: module.FlowCanvas })));

type Props = {
  diagram: Diagram;
  onEdit: (diagram: Diagram) => void;
  sample?: Sample;
  actor: Actor;
  selected: string;
  onSelect: (node: string) => void;
  onChangeSample: (sample: Sample) => void;
  showCode: () => void;
};

export function DiagramWorkspace({ diagram, onEdit, sample, actor, selected, onSelect, onChangeSample, showCode }: Props) {
  const [editing, setEditing] = useState(false);
  const [onsiteEditing, setOnsiteEditing] = useState(false);
  const [saved, setSaved] = useState(() => JSON.stringify(loadDiagram()));
  const [selectedEdge, setSelectedEdge] = useState<string>();
  const [inlineNode, setInlineNode] = useState<string>();
  const [connectingRework, setConnectingRework] = useState(false);
  const [notice, setNotice] = useState<{ text: string; error: boolean }>();
  const active = diagram.nodes.find((node) => node.id === selected) ?? diagram.nodes[0];
  const edge = editing ? diagram.links.find((link) => edgeId(link) === selectedEdge) : undefined;
  const dirty = JSON.stringify(diagram) !== saved;
  const canAuthor = actor.role === 'admin';

  function labelFor(id: string) {
    const node = diagram.nodes.find((entry) => entry.id === id);
    return node ? nodeTitle(node) : '未知节点';
  }

  function mode(edit: boolean) {
    setEditing(edit);
    setOnsiteEditing(false);
    setSelectedEdge(undefined);
    setInlineNode(undefined);
    setConnectingRework(false);
    setNotice(undefined);
  }

  function pick(id: string) {
    if (!diagram.nodes.some((node) => node.id === id)) return;
    if (inlineNode !== id) setInlineNode(undefined);
    setSelectedEdge(undefined);
    setNotice(undefined);
    onSelect(id);
  }

  function pickEdge(id: string) {
    setSelectedEdge(id);
    setInlineNode(undefined);
    setNotice(undefined);
  }

  function editText(id: string) {
    pick(id);
    setInlineNode(id);
  }

  function commitText(id: string, title: string, subtitle: string) {
    onEdit(editNode(diagram, id, { title, subtitle }));
    setInlineNode(undefined);
  }

  function addNode() {
    const node = makeNode(diagram, active);
    onEdit({ ...diagram, nodes: [...diagram.nodes, node] });
    onSelect(node.id);
    setSelectedEdge(undefined);
    setInlineNode(node.id);
    setNotice(undefined);
  }

  function addLink(from: string, to: string, rework: boolean) {
    if (rework && !canAuthor) return;
    if (rework && diagram.nodes.some(node => node.id === from && node.kind === 'approval')) {
      setNotice({ text: '审核节点通过后进入下一节点，请使用普通连线。', error: true });
      return;
    }
    const error = linkProblem(diagram, from, to, rework);
    if (error) {
      setNotice({ text: error, error: true });
      return;
    }
    const link: DiagramLink = { from, to, ...(rework ? { rework: true, route: 'action' } : {}) };
    onEdit({ ...diagram, links: [...diagram.links, link] });
    setInlineNode(undefined);
    setNotice(undefined);
    setConnectingRework(false);
    setSelectedEdge(edgeId(link));
  }

  function deleteLink(id: string) {
    onEdit({ ...diagram, links: diagram.links.filter((link) => edgeId(link) !== id) });
    setSelectedEdge(undefined);
    setNotice({ text: '已删除连线。', error: false });
  }

  function deleteNode(id: string) {
    const next = removeNode(diagram, id);
    onEdit(next);
    setInlineNode(undefined);
    setNotice({ text: '已删除节点及其连线。', error: false });
    if (next.nodes[0]) onSelect(next.nodes[0].id);
  }

  function save() {
    try {
      saveDiagram(diagram);
      setSaved(JSON.stringify(diagram));
      setNotice({ text: '已保存到本机。', error: false });
    } catch (reason) {
      setNotice({ text: reason instanceof Error ? reason.message : '保存失败。', error: true });
    }
  }

  function exportRelease() {
    if (!canAuthor) return;
    try {
      const { library, bindings } = readNodeFormLibrary(localStorage);
      const json = workflowReleaseJson(diagram, library, bindings);
      downloadWorkflowFile('sample-workflow.json', json);
      const hasDemoCandidates = diagram.nodes.some(node => node.kind === 'approval'
        && mockApprovalMembers.some(member => node.candidateIds?.includes(member.id)));
      setNotice({ text: hasDemoCandidates ? '已导出演示流程。正式发布前需配置真实审核成员。'
        : '已导出流程和表单。可在管理后台的「流程发布」上传。', error: false });
    } catch (reason) {
      setNotice({ text: reason instanceof Error ? reason.message : '暂时无法导出流程。', error: true });
    }
  }

  const toolbar = <>
    <div className="diagram-modes" aria-label="画布模式">
      <button type="button" data-flow-preview aria-pressed={!editing} onClick={() => mode(false)}><Eye size={14} />预览态</button>
      <button type="button" aria-pressed={editing} onClick={() => mode(true)}><Pencil size={14} />编辑态</button>
    </div>
    {editing && <>
      <button type="button" className="secondary" onClick={addNode}><Plus size={15} />新增节点</button>
      {canAuthor && <>
        <button type="button" className="secondary workflow-rework-tool" aria-pressed={connectingRework}
          onClick={() => setConnectingRework(current => !current)}><Undo2 size={15} />退回连线</button>
        <button type="button" className="secondary" disabled={Boolean(inlineNode)} onClick={exportRelease}>
          <Download size={15} />导出流程 JSON
        </button>
        <button type="button" className="secondary" aria-pressed={onsiteEditing} disabled={Boolean(inlineNode)}
          onClick={() => setOnsiteEditing(current => !current)}><Workflow size={15} />现场办理配置</button>
      </>}
      <button type="button" className="primary" disabled={!dirty || Boolean(inlineNode)} onClick={save}><Save size={15} />保存流程图</button>
    </>}
  </>;

  return <>
    <Suspense fallback={<section className="canvas-panel canvas-loading" aria-live="polite">正在加载流转图…</section>}>
      <FlowCanvas sample={sample} diagram={diagram} editing={editing} selected={edge ? undefined : active?.id}
        tools={toolbar} inlineNode={editing ? inlineNode : undefined} selectedEdge={editing ? selectedEdge : undefined}
        connectingRework={editing && canAuthor && connectingRework}
        onSelect={pick} onSelectEdge={pickEdge} onMove={(id, point) => onEdit(placeNode(diagram, id, point))}
        onEditText={editText} onCancelText={() => setInlineNode(undefined)} onCommitText={commitText}
        onConnect={addLink} onDeleteNode={deleteNode} onDeleteEdge={deleteLink} />
    </Suspense>
    {editing && onsiteEditing && canAuthor ? <OnsiteReleaseSettings /> : editing ? <aside className="step-panel diagram-inspector" aria-label="画布属性">
      <div className="step-caption"><Pencil size={15} /> 画布属性</div>
      <h2>{edge ? '连线属性' : '节点属性'}</h2>
      <p className="step-description">{dirty ? '未保存的更改' : '本机流程图'}</p>
      {notice && <p className={notice.error ? 'form-error' : 'form-success'} role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
      {edge ? <div className="step-content">
        <dl className="detail-list"><div><dt>起点</dt><dd>{labelFor(edge.from)}</dd></div><div><dt>终点</dt><dd>{labelFor(edge.to)}</dd></div></dl>
        {canAuthor && <WorkflowLinkSettings link={edge} from={diagram.nodes.find(node => node.id === edge.from)!}
          to={diagram.nodes.find(node => node.id === edge.to)!} change={next => {
            onEdit({ ...diagram, links: diagram.links.map(link => link === edge ? next : link) });
            setNotice(undefined);
          }} />}
      </div> : active ? <div className="step-content">
        <div className="step-title"><h2>{nodeTitle(active)}</h2></div>
        {nodeSubtitle(active) && <p className="step-description">{nodeSubtitle(active)}</p>}
        {canAuthor && <WorkflowNodeSettings node={active} nodes={diagram.nodes} links={diagram.links} disabled={inlineNode === active.id} setKind={kind => {
          onEdit(setNodeKind(diagram, active.id, kind));
          setNotice(undefined);
        }} setParent={parentId => {
          onEdit({ ...diagram, nodes: diagram.nodes.map(node => node.id === active.id ? { ...node, parentId } : node) });
          setNotice(undefined);
        }} setCandidates={candidateIds => {
          onEdit({ ...diagram, nodes: diagram.nodes.map(node => node.id === active.id ? { ...node, candidateIds } : node) });
          setNotice(undefined);
        }} />}
        {active.kind !== 'approval' && <NodeFormBinding key={active.id} node={active.id} nodeLabel={nodeTitle(active)} editable={canAuthor} />}
      </div> : <p className="step-description">新增节点后即可关联表单。</p>}
    </aside> : active && sample && active.kind !== 'approval' && isFlowNode(active.id)
      ? <StepPanel sample={sample} selected={active.id} actor={actor} onChange={onChangeSample} onSelect={pick}
          hasNode={id => diagram.nodes.some(node => node.id === id)}
          showCode={showCode} title={active.title?.trim()} summary={active.subtitle} />
      : <aside className="step-panel" aria-label="节点详情">
        <div className="step-caption"><ClipboardCheck size={15} /> 节点详情</div>
        {active ? <div key={active.id} className="step-page">
          <div className="step-title"><h2>{nodeTitle(active)}</h2></div>
          <p className="step-description">{nodeSubtitle(active) || (active.kind === 'approval' ? '任一候选人审核通过后流转。'
            : sample ? '自定义节点' : '选择样品后可查看节点状态。')}</p>
          {active.kind !== 'approval' && <NodeFormBinding node={active.id} nodeLabel={nodeTitle(active)} editable={actor.role === 'admin'} />}
        </div> : <p className="step-description">画布暂无节点。</p>}
      </aside>}
  </>;
}
