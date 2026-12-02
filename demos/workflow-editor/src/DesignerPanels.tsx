import { useState } from 'react';
import { formTargets, getConditionFields, nodeKinds } from './model';
import type { Comparison, Draft, FieldMode, FieldType, FormDefinition, FormField, Transition, WorkflowNode } from './model';

const fieldTypes: Record<FieldType, string> = { short: '单行文本', long: '多行文本', choice: '单选', reference: '样品引用' };
const modes: Record<FieldMode, string> = { read: '仅查看', record: '节点记录', write: '写回样品' };
const comparisons: Record<Comparison, string> = { equals: '等于', notEquals: '不等于', empty: '未填写' };

export function NodePanel({ draft, node, edit, remove, connect, selectEdge, openForm, addLane }: {
  draft: Draft; node: WorkflowNode; edit: (patch: Partial<WorkflowNode>) => void; remove: () => void;
  connect: (target: string) => void; selectEdge: (id: string) => void; openForm: (id: string) => void; addLane: () => void;
}) {
  const [target, setTarget] = useState('');
  const form = draft.forms.find(item => item.id === node.formId);
  const routes = draft.transitions.filter(edge => edge.from === node.id);
  return (
    <aside className="inspector" aria-label="节点配置">
      <div className="panel-title"><h2>节点配置</h2><span className="badge">{nodeKinds[node.kind]}</span></div>
      <label>节点名称<input value={node.title} onChange={event => edit({ title: event.target.value })} /></label>
      <label>负责岗位<input value={node.owner} onChange={event => edit({ owner: event.target.value })} placeholder="指定办理岗位" /></label>
      {['decision', 'task', 'lane'].includes(node.kind) && (
        <section className="panel-section">
          <h3>办理表单</h3>
          <label>选择表单
            <select value={node.formId} onChange={event => edit({ formId: event.target.value })}>
              <option value="">不挂表单</option>
              {draft.forms.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          {form && <button className="text-button" onClick={() => openForm(form.id)}>编排表单字段 ↗</button>}
        </section>
      )}
      {node.kind === 'group' && <section className="panel-section">
        <h3>并行任务</h3>
        <button className="button small" onClick={addLane}>新增子任务</button>
      </section>}
      {routes.length > 0 && (
        <section className="panel-section">
          <h3>出口与条件</h3>
          <div className="route-list">{routes.map(edge => (
            <button key={edge.id} className="route-row" onClick={() => selectEdge(edge.id)}>
              <span>{edge.title}</span><small>{draft.nodes.find(node => node.id === edge.to)?.title ?? '缺少目标'}</small>
            </button>
          ))}</div>
        </section>
      )}
      {node.kind !== 'end' && node.kind !== 'lane' && (
        <section className="panel-section">
          <label>连接到节点<select value={target} onChange={event => setTarget(event.target.value)}>
            <option value="">选择目标</option>
            {draft.nodes.filter(item => item.id !== node.id && !['lane', 'start'].includes(item.kind)).map(item =>
              <option key={item.id} value={item.id}>{item.title || '未命名节点'}</option>)}
          </select></label>
          <button className="button small" disabled={!target} onClick={() => { connect(target); setTarget(''); }}>新增连线</button>
        </section>
      )}
      {node.kind !== 'start' && <button className="text-button danger panel-section" onClick={remove}>删除节点</button>}
    </aside>
  );
}

export function EdgePanel({ draft, edge, edit, remove, raise, openNode }: {
  draft: Draft; edge: Transition; edit: (patch: Partial<Transition>) => void; remove: () => void;
  raise: () => void; openNode: (id: string) => void;
}) {
  const node = draft.nodes.find(item => item.id === edge.from);
  const fields = node ? getConditionFields(draft, node) : [];
  const rule = edge.condition;
  const field = fields.find(item => item.id === rule?.fieldId);
  const earlier = draft.transitions.filter(item => item.from === edge.from).findIndex(item => item.id === edge.id);
  const withCondition = () => {
    const first = fields[0];
    edit({
      fallback: false,
      condition: rule ?? { fieldId: first?.id ?? 'action', operator: 'equals', value: first?.options[0]?.id ?? '' },
    });
  };
  return (
    <aside className="inspector" aria-label="分支条件">
      <div className="panel-title"><h2>分支条件</h2><span className="badge muted">{edge.rework ? '人工退回' : '流程连线'}</span></div>
      <button className="text-button" onClick={() => openNode(edge.from)}>← {node?.title || '来源节点'}</button>
      <label>分支名称<input value={edge.title} onChange={event => edit({ title: event.target.value })} /></label>
      <label>目标节点<select value={edge.to} onChange={event => edit({ to: event.target.value, targetPort: undefined })}>
        {draft.nodes.filter(item => item.id !== edge.from && !['start', 'lane'].includes(item.kind)).map(item =>
          <option key={item.id} value={item.id}>{item.title}</option>)}
      </select></label>
      <section className="panel-section">
        <label>触发方式<select value={edge.fallback ? 'fallback' : rule ? 'condition' : 'always'} onChange={event => {
          if (event.target.value === 'condition') withCondition();
          else edit({ condition: undefined, fallback: event.target.value === 'fallback' });
        }}>
          <option value="condition">满足条件</option><option value="fallback">默认去向</option>
          <option value="always">办结后流转</option>
        </select></label>
        {!edge.fallback && rule && (<div className="rule">
          <label>条件字段<select value={field?.id ?? ''} onChange={event => {
            const next = fields.find(item => item.id === event.target.value);
            if (next) edit({ condition: { ...rule, fieldId: next.id, value: next.options[0]?.id ?? '' } });
          }}>
            {!field && <option value="">请选择有效字段</option>}
            {fields.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
          </select></label>
          <div className="two-inputs">
            <label>比较<select value={rule.operator} onChange={event => edit({ condition: { ...rule, operator: event.target.value as Comparison } })}>
              {Object.entries(comparisons).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
            </select></label>
            {rule.operator !== 'empty' && <label>值<select value={field?.options.some(item => item.id === rule.value) ? rule.value : ''} onChange={event => edit({ condition: { ...rule, value: event.target.value } })}>
              <option value="">请选择</option>
              {field?.options.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
            </select></label>}
          </div>
        </div>)}
        <label className="check"><input type="checkbox" checked={!!edge.rework} onChange={event => edit({ rework: event.target.checked })} />人工退回</label>
        <p className="helper">{edge.fallback ? '没有命中其他条件时进入此分支。' : `同节点按顺序匹配。当前第 ${earlier + 1} 条。`}</p>
        {!!rule && earlier > 0 && <button className="button small" onClick={raise}>提高优先级</button>}
      </section>
      <button className="text-button danger panel-section" onClick={remove}>删除连线</button>
    </aside>
  );
}

export function FieldInput({ field, value, onChange }: {
  field: FormField; value: string; onChange: (value: string) => void;
}) {
  if (field.type === 'reference' || field.mode === 'read') {
    return <input value={field.options.find(option => option.id === value)?.label ?? value} readOnly />;
  }
  if (field.type === 'choice') {
    return <select value={value} onChange={event => onChange(event.target.value)} required={field.required}>
      <option value="">请选择</option>
      {field.options.map(option => <option value={option.id} key={option.id}>{option.label}</option>)}
    </select>;
  }
  return field.type === 'long'
    ? <textarea value={value} onChange={event => onChange(event.target.value)} rows={2} required={field.required} />
    : <input value={value} onChange={event => onChange(event.target.value)} required={field.required} />;
}

export function FormDesigner({ forms, form, activeId, values, selectForm, selectField, addForm, addField, edit, remove, reorder, updateValue, preview }: {
  forms: FormDefinition[]; form: FormDefinition; activeId: string; values: Record<string, string>;
  selectForm: (id: string) => void; selectField: (id: string) => void; addForm: () => void;
  addField: (type: FieldType) => void; edit: (patch: Partial<FormField>) => void;
  remove: () => void; reorder: (amount: number) => void; updateValue: (id: string, value: string) => void;
  preview: () => void;
}) {
  const field = form.fields.find(entry => entry.id === activeId);
  const index = form.fields.findIndex(entry => entry.id === activeId);
  const [narrow, setNarrow] = useState(false);
  return (
    <div className="workspace">
      <aside className="rail" aria-label="表单工具">
        <h2>表单库</h2>
        <select aria-label="当前表单" value={form.id} onChange={event => selectForm(event.target.value)}>
          {forms.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select>
        <button className="text-button" onClick={addForm}>＋ 新建表单</button>
        <section className="panel-section">
          <h2>新增字段</h2>
          <div className="palette">{(Object.entries(fieldTypes) as [FieldType, string][]).map(([type, label]) => (
            <button className="button small" key={type} onClick={() => addField(type)}>＋ {label}</button>
          ))}</div>
        </section>
        <section className="panel-section">
          <h2>字段列表</h2>
          <div className="rail-list">{form.fields.map(item => (
            <button className={`rail-item${item.id === activeId ? ' active' : ''}`} key={item.id} onClick={() => selectField(item.id)}>{item.label}</button>
          ))}</div>
        </section>
      </aside>
      <main className="form-area">
        <div className="canvas-bar"><strong>表单预览</strong><div className="segmented" aria-label="预览宽度">
          <button className={!narrow ? 'active' : ''} onClick={() => setNarrow(false)}>桌面端</button>
          <button className={narrow ? 'active' : ''} onClick={() => setNarrow(true)}>小程序</button>
        </div></div>
        <div className="form-bed"><div className={`form-sheet${narrow ? ' narrow' : ''}`}>
          <header><h2>{form.name}</h2><p>候选样品　SY-0248 · 随行杯 500mL</p></header>
          <div className="form-fields">
            {form.fields.map(item => (
              <div key={item.id} className={`form-field${item.id === activeId ? ' active' : ''}`} onClick={() => selectField(item.id)}>
                <label><span className="field-caption"><span>{item.label}{item.required && <em> *</em>}</span><span className="badge">{modes[item.mode]}</span></span>
                  <FieldInput field={item} value={values[item.id] ?? (item.type === 'reference' ? values.sample : '')}
                    onChange={value => updateValue(item.id, value)} />
                </label>
              </div>
            ))}
            {form.fields.length === 0 && <p className="helper">从左侧新增字段。</p>}
          </div>
          <footer><button className="button primary" onClick={preview}>查看模拟写回</button></footer>
        </div></div>
      </main>
      <aside className="inspector" aria-label="字段设置">
        <div className="panel-title"><h2>字段设置</h2></div>
        {!field ? <p className="helper">选择一个字段查看属性。</p> : <>
          <label>字段名称<input value={field.label} onChange={event => edit({ label: event.target.value })} /></label>
          <label>控件类型<input value={fieldTypes[field.type]} readOnly /></label>
          <label className="check"><input type="checkbox" checked={field.required} disabled={field.type === 'reference' || field.mode === 'read'}
            onChange={event => edit({ required: event.target.checked })} />必填</label>
          <section className="panel-section">
            <h3>数据绑定</h3>
            <label>数据用途<select value={field.mode} disabled={field.type === 'reference'} onChange={event => {
              const mode = event.target.value as FieldMode;
              edit({ mode, ...(mode === 'read' ? { required: false } : {}), ...(mode === 'write' ? { target: field.target || 'packaging' } : {}) });
            }}>
              {Object.entries(modes).map(([id, label]) => <option value={id} key={id}>{label}</option>)}
            </select></label>
            {field.mode === 'write' && <>
              <label>目标批次<input value="SY-0248 · 初样" readOnly /></label>
              <label>样品扩展字段<select value={field.target} onChange={event => edit({ target: event.target.value })}>
                {formTargets.map(item => <option value={item.id} key={item.id}>{item.label}</option>)}
              </select></label>
            </>}
          </section>
          {field.type === 'choice' && <section className="panel-section">
            <h3>选项</h3>
            {field.options.map((option, position) => (
              <label key={option.id}>选项 {position + 1}<input value={option.label} onChange={event => {
                edit({ options: field.options.map(item => item.id === option.id ? { ...item, label: event.target.value } : item) });
              }} /></label>
            ))}
            <button className="button small" onClick={() => edit({ options: [...field.options, { id: crypto.randomUUID(), label: '新选项' }] })}>新增选项</button>
          </section>}
          <div className="panel-section actions">
            <button className="button small" disabled={index === 0} onClick={() => reorder(-1)}>上移</button>
            <button className="button small" disabled={index === form.fields.length - 1} onClick={() => reorder(1)}>下移</button>
            <button className="text-button danger" onClick={remove}>删除字段</button>
          </div>
        </>}
      </aside>
    </div>
  );
}
