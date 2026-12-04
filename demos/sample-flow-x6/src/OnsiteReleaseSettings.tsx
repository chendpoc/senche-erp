import { Download, Plus, Save, Trash2, Workflow } from 'lucide-react';
import { lazy, Suspense, useState } from 'react';
import {
  createDefaultOnsiteRelease, parseOnsiteRelease, type OnsiteAction, type OnsiteRelease,
} from '../../../cloudfunctions/sencheWarehouse/workflow/onsite-definition.ts';
import { Field } from './FormParts';
import { downloadWorkflowFile } from './workflow-release';

const storageKey = 'senche.sample-flow.onsite-release.v1';
const NodeFormEditor = lazy(() => import('./NodeFormEditor').then(module => ({ default: module.NodeFormEditor })));
const OnsiteReleaseTrial = lazy(() => import('./OnsiteReleaseTrial').then(module => ({ default: module.OnsiteReleaseTrial })));

function loadDraft() {
  try {
    const saved = localStorage.getItem(storageKey);
    return { release: saved ? parseOnsiteRelease(JSON.parse(saved)) : createDefaultOnsiteRelease(), error: '' };
  } catch {
    return { release: createDefaultOnsiteRelease(), error: '本机现场草稿无法读取。正在显示初始模板。' };
  }
}

export function OnsiteReleaseSettings() {
  const [draft, setDraft] = useState(loadDraft);
  const [selectedId, setSelectedId] = useState(draft.release.actions[0].id);
  const [editingForm, setEditingForm] = useState(false);
  const [showTrial, setShowTrial] = useState(false);
  const [feedback, setFeedback] = useState<{ message: string; error: boolean }>();
  const { release } = draft;
  const selected = release.actions.find(action => action.id === selectedId) ?? release.actions[0];
  const nodeTitle = (id: string) => release.nodes.find(node => node.id === id)?.title || '未命名节点';
  const receipt = selected.command === 'registerOnsiteReceipt';

  function replaceAction(action: OnsiteAction, validate = false) {
    const next = { ...release, actions: release.actions.map(entry => entry.id === action.id ? action : entry) };
    setDraft({ release: validate ? parseOnsiteRelease(next) : next, error: '' });
    setFeedback(undefined);
  }

  function addAction() {
    const id = crypto.randomUUID();
    const action = { ...selected, id, title: selected.title ? `${selected.title.slice(0, 75)}（副本）` : '新建动作',
      form: { ...selected.form, id } };
    setDraft({ release: { ...release, actions: [...release.actions, action] }, error: '' });
    setSelectedId(id);
    setFeedback(undefined);
  }

  function removeAction() {
    const actions = release.actions.filter(action => action.id !== selected.id);
    setDraft({ release: { ...release, actions }, error: '' });
    setSelectedId(actions.find(action => action.fromNodeId === selected.fromNodeId)?.id ?? actions[0].id);
    setFeedback(undefined);
  }

  function finish(deliver: (validated: OnsiteRelease) => void, message: string) {
    try {
      const validated = parseOnsiteRelease(release);
      deliver(validated);
      setDraft({ release: validated, error: '' });
      setFeedback({ message, error: false });
    } catch (error) {
      setFeedback({ message: error instanceof Error ? error.message : '无法验证现场办理配置。', error: true });
    }
  }

  return <aside className="step-panel diagram-inspector" aria-label="现场办理配置" data-onsite-release-editor>
    <div className="step-caption"><Workflow size={15} /> 现场办理配置</div>
    <h2>收样与确认入库</h2>
    <div className="step-content">
      {release.nodes.map(node => <Field key={node.id} label={createNodeLabel(node.phase)}>
        <input value={node.title} maxLength={80} onChange={event => {
          const title = event.target.value;
          setDraft({ release: { ...release, nodes: release.nodes.map(row => row.id === node.id ? { ...row, title } : row) }, error: '' });
          setFeedback(undefined);
        }} />
      </Field>)}
    </div>
    <div className="step-content">
      <Field label="配置动作">
        <select value={selected.id} onChange={event => { setSelectedId(event.target.value); setFeedback(undefined); }}>
          {release.actions.map(action => <option key={action.id} value={action.id}>
            {nodeTitle(action.fromNodeId)} · {action.title || '未命名动作'}
          </option>)}
        </select>
      </Field>
      <Field label="动作名称">
        <input value={selected.title} maxLength={80} onChange={event => replaceAction({ ...selected, title: event.target.value })} />
      </Field>
      <dl className="detail-list">
        <div><dt>办理角色</dt><dd>管理员</dd></div>
        <div><dt>办结去向</dt><dd>{nodeTitle(selected.nextNodeId)}</dd></div>
        {selected.reviewNodeId && <div><dt>待核对去向</dt><dd>{nodeTitle(selected.reviewNodeId)}</dd></div>}
        <div><dt>业务结果</dt><dd>{receipt ? '保存实收记录，库存增量为零' : '一次确认整批实收量并生成库存单件'}</dd></div>
        <div><dt>表单</dt><dd>{selected.form.fields.map(field => field.label).join('、')}</dd></div>
      </dl>
      <div className="form-actions node-form-actions">
        <button type="button" className="secondary" onClick={() => setEditingForm(true)}>编辑动作表单</button>
        <button type="button" className="secondary" aria-expanded={showTrial}
          onClick={() => setShowTrial(value => !value)}>试办本动作</button>
        <button type="button" className="secondary" disabled={release.actions.length >= 24} onClick={addAction}><Plus size={14} />复制动作</button>
        <button type="button" className="secondary" disabled={release.actions.filter(action => action.fromNodeId === selected.fromNodeId).length < 2}
          onClick={removeAction}><Trash2 size={14} />删除</button>
      </div>
      {draft.error && <p className="form-error" role="alert">{draft.error}</p>}
      {feedback && <p className={feedback.error ? 'form-error' : 'form-success'} role={feedback.error ? 'alert' : 'status'}>{feedback.message}</p>}
      <div className="form-actions">
        <button type="button" className="secondary" onClick={() => finish(value => localStorage.setItem(storageKey, JSON.stringify(value)), '现场草稿已保存到本机。')}>
          <Save size={15} />保存现场草稿
        </button>
        <button type="button" className="primary" onClick={() => finish(value => downloadWorkflowFile('onsite-workflow.json', JSON.stringify(value)),
          '现场配置已导出。可在管理后台发布。')}><Download size={15} />导出现场 JSON</button>
      </div>
    </div>
    {showTrial && <Suspense fallback={<p role="status">正在打开试办表单…</p>}>
      <OnsiteReleaseTrial key={selected.id} release={release} action={selected} />
    </Suspense>}
    {editingForm && <Suspense fallback={<p role="status">正在打开动作表单…</p>}>
      <NodeFormEditor schema={selected.form} sourceTitle={selected.title} startingPane="edit"
        onSave={form => replaceAction({ ...selected, form }, true)} close={() => setEditingForm(false)} />
    </Suspense>}
  </aside>;
}

function createNodeLabel(phase: OnsiteRelease['nodes'][number]['phase']) {
  return { awaitingReceipt: '待收样状态名称', awaitingStock: '待入库状态名称',
    needsReview: '待核对状态名称', stocked: '入库完成状态名称' }[phase];
}
