import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  ArrowRight, ChevronRight, ClipboardList, Download, FileCheck2, ListOrdered, Play, Redo2, Save, Undo2, Workflow,
} from 'lucide-react';
import '@xyflow/react/style.css';
import type { Selection } from './Canvas';
import { arrangeChain } from './chain-layout';
import { EdgePanel, FieldInput, FormDesigner, NodePanel } from './DesignerPanels';
import {
  actions, checkDraft, exampleValues, formTargets, matchTransition, nodeKinds, readDraft, seedDraft, storageKey,
} from './model';
import type { Draft, FieldType, FormDefinition, FormField, NodeKind, Point, Transition, WorkflowNode } from './model';
import './styles.css';

type History = { past: Draft[]; current: Draft; future: Draft[] };
const WorkflowCanvas = lazy(() => import('./Canvas').then(module => ({ default: module.WorkflowCanvas })));
type Result = {
  route: string;
  destination: string;
  lanes: string[];
  writes: { field: string; value: string }[];
  recorded: string[];
} | { message: string };

function Dialog({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => { ref.current?.showModal(); }, []);
  return <dialog ref={ref} onCancel={close}>
    <header className="dialog-heading"><h2>{title}</h2><button className="button small" onClick={close}>关闭</button></header>
    <div className="dialog-body">{children}</div>
  </dialog>;
}

function simulate(draft: Draft, node: WorkflowNode, values: Record<string, string>, laneId: string, completed: ReadonlySet<string>): Result {
  const form = draft.forms.find(item => item.id === node.formId);
  if (node.kind === 'group') {
    const pending = draft.nodes.filter(entry => entry.parentId === node.id && !completed.has(entry.id));
    if (pending.length) return { message: `汇合等待：${pending.map(entry => entry.title).join('、')}` };
  }
  const route = matchTransition(draft, node, values);
  if (!route) return { message: '没有匹配的分支。请检查条件或默认去向。' };
  const target = draft.nodes.find(entry => entry.id === route.to);
  if (!target) return { message: '目标节点不存在。' };
  const writes = (form?.fields ?? []).filter(field => field.mode === 'write' && values[field.id]?.trim()).map(field => ({
    field: formTargets.find(entry => entry.id === field.target)?.label ?? field.label,
    value: values[field.id],
  }));
  const recorded = (form?.fields ?? []).filter(field => field.mode === 'record' && values[field.id]?.trim()).map(field => field.label);
  const lanes = target.kind === 'group' ? draft.nodes.filter(lane => lane.parentId === target.id) : [];
  return {
    route: route.title,
    destination: target.title,
    lanes: lanes.filter(lane => !route.rework || lane.id === laneId).map(lane => lane.title),
    writes,
    recorded,
  };
}

function Trial({ draft, startingId, values, close }: {
  draft: Draft; startingId: string; values: Record<string, string>; close: () => void;
}) {
  const [nodeId, setNodeId] = useState(startingId);
  const [input, setInput] = useState<Record<string, string>>({ ...values, action: startingId === 'review' ? 'revise' : 'go' });
  const [laneId, setLaneId] = useState('design');
  const [completed, setCompleted] = useState(new Set<string>());
  const [result, setResult] = useState<Result>();
  const nodes = draft.nodes.filter(node => node.kind === 'decision' || node.kind === 'group');
  const node = nodes.find(entry => entry.id === nodeId);
  const form = draft.forms.find(entry => entry.id === node?.formId);
  const outgoing = draft.transitions.filter(edge => edge.from === nodeId);
  const returnGroups = outgoing.filter(edge => edge.rework).map(edge => edge.to);
  const lanes = draft.nodes.filter(lane => lane.parentId && returnGroups.includes(lane.parentId));
  const currentLanes = draft.nodes.filter(lane => lane.parentId === nodeId);
  const actionOptions = actions.filter(action => outgoing.some(edge => edge.condition?.fieldId === 'action' && edge.condition.value === action.id));
  const requiresAction = !form || outgoing.some(edge => edge.condition?.fieldId === 'action');
  const setValue = (id: string, value: string) => { setInput(previous => ({ ...previous, [id]: value })); setResult(undefined); };
  return <Dialog title="试跑流程" close={close}>
    <p className="helper">使用示例样品 SY-0248 查看分支、待办和预计写回。</p>
    <label>试跑节点<select value={nodeId} onChange={event => {
      setNodeId(event.target.value);
      setInput(previous => ({ ...previous, action: event.target.value === 'review' ? 'revise' : 'go' }));
      setResult(undefined);
    }}>
      {nodes.map(entry => <option key={entry.id} value={entry.id}>{entry.title}</option>)}
    </select></label>
    {requiresAction && node?.kind !== 'group' && <label>办理动作<select value={input.action} onChange={event => setValue('action', event.target.value)}>
      <option value="">未选择</option>
      {(actionOptions.length ? actionOptions : actions).map(action => <option key={action.id} value={action.id}>{action.label}</option>)}
    </select></label>}
    {form?.fields.filter(field => field.mode !== 'read').map(field => <label key={field.id}>{field.label}
      <FieldInput field={field} value={input[field.id] ?? ''} onChange={value => setValue(field.id, value)} />
    </label>)}
    {node?.kind === 'group' && <section className="panel-section">
      <h3>必需任务</h3>
      {currentLanes.map(lane => <label className="check" key={lane.id}>
        <input type="checkbox" checked={completed.has(lane.id)} onChange={event => {
          const checked = event.target.checked;
          setCompleted(previous => checked ? new Set([...previous, lane.id]) : new Set([...previous].filter(id => id !== lane.id)));
          setResult(undefined);
        }} />{lane.title}已完成
      </label>)}
    </section>}
    {lanes.length > 0 && <label>退回任务<select value={lanes.some(lane => lane.id === laneId) ? laneId : lanes[0].id}
      onChange={event => { setLaneId(event.target.value); setResult(undefined); }}>
      {lanes.map(lane => <option key={lane.id} value={lane.id}>{lane.title}</option>)}
    </select></label>}
    <button className="button primary trial-button" disabled={!node} onClick={() => {
      if (node) setResult(simulate(draft, node, input, lanes.some(lane => lane.id === laneId) ? laneId : lanes[0]?.id ?? '', completed));
    }}>运行这一步</button>
    {result && <section className="result" role="status">
      {'message' in result ? <p>{result.message}</p> : <>
        <h3>{result.route} → {result.destination}</h3>
        {result.lanes.length > 0 && <p>预计待办　{result.lanes.join('、')}</p>}
        {result.recorded.length > 0 && <p>办理记录　{result.recorded.join('、')}</p>}
        {result.writes.length > 0 && <ul>{result.writes.map((entry, index) => <li key={index}>预计写回 SY-0248 · {entry.field}　{entry.value}</li>)}</ul>}
      </>}
    </section>}
  </Dialog>;
}

function App() {
  const [history, setHistory] = useState<History>(() => ({ past: [], current: readDraft(), future: [] }));
  const draft = history.current;
  const [saved, setSaved] = useState(() => JSON.stringify(draft));
  const [tab, setTab] = useState<'workflow' | 'forms'>('workflow');
  const [selection, setSelection] = useState<Selection>({ kind: 'node', id: 'meeting' });
  const [formId, setFormId] = useState('meeting-form');
  const [fieldId, setFieldId] = useState('packaging');
  const [values, setValues] = useState({ ...exampleValues });
  const [collapsed, setCollapsed] = useState(() => new Set(draft.nodes.filter(node => node.kind === 'group').map(node => node.id)));
  const [dialog, setDialog] = useState<'trial' | 'check' | 'form'>();
  const [notice, setNotice] = useState('拖动节点或选择一条连线编辑。');
  const [canvasRevision, setCanvasRevision] = useState(0);
  const changed = JSON.stringify(draft) !== saved;
  const node = draft.nodes.find(item => item.id === selection.id) ?? draft.nodes.find(item => item.id === 'meeting') ?? draft.nodes[0];
  const edge = selection.kind === 'edge' ? draft.transitions.find(item => item.id === selection.id) : undefined;
  const form = draft.forms.find(item => item.id === formId) ?? draft.forms[0];
  const trialNode = draft.nodes.find(item => item.id === (edge?.from ?? node?.id) && ['decision', 'group'].includes(item.kind))
    ?? draft.nodes.find(item => ['decision', 'group'].includes(item.kind));

  function change(update: (current: Draft) => Draft) {
    setHistory(previous => {
      const current = update(previous.current);
      if (current === previous.current) return previous;
      return { past: [...previous.past.slice(-39), previous.current], current, future: [] };
    });
  }

  function undo() {
    setHistory(previous => {
      const current = previous.past.at(-1);
      return current ? { past: previous.past.slice(0, -1), current, future: [previous.current, ...previous.future] } : previous;
    });
  }

  function redo() {
    setHistory(previous => {
      const current = previous.future[0];
      return current ? { past: [...previous.past, previous.current], current, future: previous.future.slice(1) } : previous;
    });
  }

  function save() {
    try {
      const serialized = JSON.stringify(draft);
      localStorage.setItem(storageKey, serialized);
      setSaved(serialized);
      setNotice('草稿已保存到当前浏览器。');
    } catch (error) {
      console.info('无法保存本地原型草稿', error);
      setNotice('浏览器未允许保存草稿。当前编辑还在此页面。');
    }
  }

  function editNode(patch: Partial<WorkflowNode>) {
    change(current => ({
      ...current,
      nodes: current.nodes.map(item => item.id === node.id ? { ...item, ...patch } : item),
      transitions: patch.formId === '' && node.formId ? current.transitions.map(item => {
        if (item.from !== node.id || !item.condition || item.condition.fieldId === 'action'
          || !actions.some(action => action.id === item.condition?.value)) return item;
        return { ...item, condition: { ...item.condition, fieldId: 'action' } };
      }) : current.transitions,
    }));
  }

  function addNode(kind: NodeKind) {
    const id = crypto.randomUUID();
    const cursor = Object.values(draft.layout).length - 12;
    const position = { x: 25 + (Math.max(0, cursor) % 4) * 205, y: 540 + Math.floor(Math.max(0, cursor) / 4) * 105 };
    const entry: WorkflowNode = { id, kind, title: nodeKinds[kind], owner: '', formId: '' };
    change(current => ({ ...current, nodes: [...current.nodes, entry], layout: { ...current.layout, [id]: position } }));
    if (kind === 'group') setCollapsed(previous => new Set([...previous, id]));
    setSelection({ kind: 'node', id });
    setNotice('已新增节点。可在右侧设置属性，并连接至目标节点。');
  }

  function addLane(parentId: string) {
    const id = crypto.randomUUID();
    change(current => {
      const lanes = current.nodes.filter(item => item.parentId === parentId);
      const y = Math.max(21, ...lanes.map(item => current.layout[item.id]?.y ?? 21)) + 47;
      return {
        ...current,
        nodes: [...current.nodes, { id, parentId, kind: 'lane', title: '新并行任务', owner: '', formId: '' }],
        layout: { ...current.layout, [id]: { x: 13, y } },
      };
    });
    setCollapsed(previous => new Set([...previous].filter(item => item !== parentId)));
    setSelection({ kind: 'node', id });
  }

  function deleteNode(id: string) {
    change(current => {
      const ids = new Set([id, ...current.nodes.filter(entry => entry.parentId === id).map(entry => entry.id)]);
      return {
        ...current, nodes: current.nodes.filter(entry => !ids.has(entry.id)),
        transitions: current.transitions.filter(item => !ids.has(item.from) && !ids.has(item.to)),
        layout: Object.fromEntries(Object.entries(current.layout).filter(([key]) => !ids.has(key))),
      };
    });
    setSelection({ kind: 'node', id: 'meeting' });
  }

  function addEdge(from: string, to: string, port = 'forward', targetPort?: string) {
    const source = draft.nodes.find(entry => entry.id === from);
    const target = draft.nodes.find(entry => entry.id === to);
    if (!source || !target || from === to || ['end', 'lane'].includes(source.kind) || ['start', 'lane'].includes(target.kind)) return;
    if (draft.transitions.some(item => item.from === from && item.to === to && item.port === port)) {
      setNotice('所选出口已经连接到这个节点。');
      return;
    }
    const id = crypto.randomUUID();
    const entry: Transition = { id, from, to, port, targetPort, title: '新分支' };
    change(current => ({ ...current, transitions: [...current.transitions, entry] }));
    setSelection({ kind: 'edge', id });
  }

  function move(positions: Record<string, Point>) {
    change(current => {
      const changed = Object.entries(positions).some(([id, position]) => {
        const old = current.layout[id];
        return !old || old.x !== position.x || old.y !== position.y;
      });
      return changed ? { ...current, layout: { ...current.layout, ...positions } } : current;
    });
  }

  function arrange() {
    move(arrangeChain(draft).layout);
    setCanvasRevision(previous => previous + 1);
    setNotice('已按状态流转从左到右排列。');
  }

  function editEdge(patch: Partial<Transition>) {
    if (!edge) return;
    change(current => ({ ...current, transitions: current.transitions.map(entry => entry.id === edge.id ? { ...entry, ...patch } : entry) }));
  }

  function raiseEdge() {
    if (!edge) return;
    change(current => {
      const index = current.transitions.findIndex(item => item.id === edge.id);
      const previousIndex = current.transitions.findLastIndex((item, offset) => offset < index && item.from === edge.from);
      if (previousIndex < 0) return current;
      const transitions = current.transitions.slice();
      [transitions[index], transitions[previousIndex]] = [transitions[previousIndex], transitions[index]];
      return { ...current, transitions };
    });
  }

  function selectForm(id: string) {
    setFormId(id);
    setFieldId(draft.forms.find(entry => entry.id === id)?.fields[0]?.id ?? '');
  }

  function changeForm(update: (current: FormDefinition) => FormDefinition) {
    change(current => ({ ...current, forms: current.forms.map(entry => entry.id === form.id ? update(entry) : entry) }));
  }

  function addForm() {
    const id = crypto.randomUUID();
    change(current => ({ ...current, forms: [...current.forms, { id, name: `自定义表单 ${current.forms.length + 1}`, fields: [] }] }));
    setFormId(id);
    setFieldId('');
  }

  function addField(type: FieldType) {
    const id = crypto.randomUUID();
    changeForm(current => ({ ...current, fields: [...current.fields, {
      id, label: '新字段', type, mode: type === 'reference' ? 'read' : 'record', required: false, target: '',
      options: type === 'choice' ? [{ id: crypto.randomUUID(), label: '选项 1' }] : [],
    }] }));
    setFieldId(id);
  }

  function editField(patch: Partial<FormField>) {
    changeForm(current => ({
      ...current, fields: current.fields.map(entry => entry.id === fieldId ? { ...entry, ...patch } : entry),
    }));
  }

  const issues = dialog === 'check' ? checkDraft(draft) : [];

  return <div className="app">
    <header className="mast">
      <div className="brand"><span className="mark"><Workflow size={18} aria-hidden /></span><strong>森澈仓储</strong></div>
      <nav aria-label="编辑器">
        <button className={tab === 'workflow' ? 'active' : ''} onClick={() => setTab('workflow')}><Workflow size={16} aria-hidden />流程设计</button>
        <button className={tab === 'forms' ? 'active' : ''} onClick={() => setTab('forms')}><ClipboardList size={16} aria-hidden />表单库</button>
      </nav>
      <span className="local-tag"><i />本地原型</span>
    </header>
    <div className="breadcrumb"><span>样品管理</span><ChevronRight size={13} aria-hidden /><span>{tab === 'workflow' ? '流程设计' : '表单库'}</span></div>
    <section className="page-head">
      <div><div className="page-title"><h1>{tab === 'workflow' ? '样品选品流程' : form.name}</h1>
        <span className={`badge${changed ? ' amber' : ''}`}>{changed ? '未保存' : '草稿'}</span></div>
        <p>{tab === 'workflow' ? '产品会、并行完善与总办复核' : '字段编排、表单预览与样品写回'}</p></div>
      <div className="actions">
        <div className="toolbar-group">
          <button className="button" onClick={undo} disabled={!history.past.length}><Undo2 size={15} aria-hidden />撤销</button>
          <button className="button" onClick={redo} disabled={!history.future.length}><Redo2 size={15} aria-hidden />重做</button>
        </div>
        <button className="button" onClick={() => {
          const url = URL.createObjectURL(new Blob([JSON.stringify(draft, null, 2)], { type: 'application/json' }));
          const link = document.createElement('a');
          link.href = url;
          link.download = '样品流程.json';
          link.click();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        }}><Download size={15} aria-hidden />导出流程 JSON</button>
        <button className="button" onClick={save}><Save size={15} aria-hidden />保存草稿</button>
        <button className="button" onClick={() => setDialog('check')}><FileCheck2 size={15} aria-hidden />检查流程</button>
        <button className="button primary" disabled={!trialNode} onClick={() => setDialog('trial')}><Play size={14} aria-hidden />试跑</button>
      </div>
    </section>
    {tab === 'workflow' ? <div className="workspace">
      <aside className="rail" aria-label="节点工具">
        <h2>新增节点</h2>
        <div className="palette">
          {(['task', 'decision', 'group', 'end'] as const).map(kind => <button className="button small" key={kind} onClick={() => addNode(kind)}>＋ {nodeKinds[kind]}</button>)}
        </div>
        <section className="panel-section">
          <h2>节点列表</h2>
          <div className="rail-list">{draft.nodes.filter(entry => !entry.parentId || !collapsed.has(entry.parentId)).map(entry => (
            <button className={`rail-item${selection.kind === 'node' && node.id === entry.id ? ' active' : ''}${entry.parentId ? ' nested' : ''}`}
              key={entry.id} onClick={() => setSelection({ kind: 'node', id: entry.id })}>
              <span>{entry.title || '未命名节点'}</span><small>{entry.kind === 'group' ? '并行' : ''}</small>
            </button>
          ))}</div>
        </section>
      </aside>
      <main className="canvas-area">
        <div className="canvas-bar"><strong><Workflow size={15} aria-hidden />流程画布</strong>
          <div className="canvas-meta"><span>{draft.nodes.length} 个节点 · {draft.transitions.length} 条连线</span>
            <button className="button small" onClick={arrange}><ListOrdered size={15} aria-hidden />按流转排列</button></div>
        </div>
        <Suspense fallback={<div className="flow-canvas canvas-loading">加载画布…</div>}>
          <WorkflowCanvas key={canvasRevision} draft={draft} selection={selection} choose={setSelection}
            connect={addEdge} move={move} collapsed={collapsed} toggle={id => setCollapsed(previous =>
              previous.has(id) ? new Set([...previous].filter(item => item !== id)) : new Set([...previous, id]))} />
        </Suspense>
      </main>
      {edge ? <EdgePanel draft={draft} edge={edge} edit={editEdge}
        raise={raiseEdge} openNode={id => setSelection({ kind: 'node', id })}
        remove={() => { change(current => ({ ...current, transitions: current.transitions.filter(entry => entry.id !== edge.id) })); setSelection({ kind: 'node', id: edge.from }); }} />
        : <NodePanel key={node.id} draft={draft} node={node} edit={editNode} remove={() => deleteNode(node.id)}
          connect={target => addEdge(node.id, target)} selectEdge={id => setSelection({ kind: 'edge', id })}
          openForm={id => { selectForm(id); setTab('forms'); }} addLane={() => addLane(node.id)} />}
    </div> : <FormDesigner forms={draft.forms} form={form} activeId={fieldId}
      values={values} selectForm={selectForm} selectField={setFieldId} addForm={addForm} addField={addField} edit={editField}
      remove={() => { changeForm(current => ({ ...current, fields: current.fields.filter(entry => entry.id !== fieldId) })); setFieldId(''); }}
      reorder={amount => changeForm(current => {
        const fields = current.fields.slice();
        const from = fields.findIndex(entry => entry.id === fieldId);
        const to = from + amount;
        if (from < 0 || to < 0 || to >= fields.length) return current;
        [fields[from], fields[to]] = [fields[to], fields[from]];
        return { ...current, fields };
      })}
      updateValue={(id, value) => setValues(previous => ({ ...previous, [id]: value }))}
      preview={() => setDialog('form')} />}
    <footer className="statusbar"><span role="status">{notice}</span><button className="text-button" onClick={() => {
      change(() => seedDraft());
      setSelection({ kind: 'node', id: 'meeting' });
      setFormId('meeting-form');
      setFieldId('packaging');
      setValues({ ...exampleValues });
      setCollapsed(new Set(['work']));
      setCanvasRevision(previous => previous + 1);
      setNotice('已恢复示例。可撤销或保存当前草稿。');
    }}>恢复示例 <ArrowRight size={12} aria-hidden /></button></footer>
    {dialog === 'trial' && trialNode && <Trial draft={draft} values={values} startingId={trialNode.id} close={() => setDialog(undefined)} />}
    {dialog === 'check' && <Dialog title="草稿检查" close={() => setDialog(undefined)}>
      {issues.length ? <ul className="issue-list">{issues.map((issue, index) => <li key={index}>{issue}</li>)}</ul> : <p className="result">结构检查通过。可以使用示例数据试跑。</p>}
    </Dialog>}
    {dialog === 'form' && <Dialog title="预计写回" close={() => setDialog(undefined)}>
      <p className="helper">示例样品 SY-0248 · 初样</p>
      <ul className="issue-list">{form.fields.filter(field => field.mode !== 'read').map(field => (
        <li key={field.id}><strong>{field.label}</strong> → {field.mode === 'record' ? '节点记录' : `样品扩展字段 / ${formTargets.find(item => item.id === field.target)?.label ?? field.label}`}</li>
      ))}</ul>
    </Dialog>}
  </div>;
}

const root = document.getElementById('root');
if (!root) throw new Error('找不到编辑器入口');
createRoot(root).render(<App />);
