import { ArrowRight, Calculator, Check, History, LockKeyhole, Palette, ShieldCheck } from 'lucide-react';
import { lazy, Suspense, useState, type FormEvent } from 'react';
import { Field } from './FormParts';
import { canEditConfirmation, confirmationComplete, confirmationForms, confirmationGroups, confirmationProgress, confirmationValues, moduleLabels, outcomeLabels, productPhase, readModule,
  recordDecision, saveConfirmation, type ConfirmationDefinition, type ConfirmationForm, type Outcome, type RetentionModule } from './product';
import type { ProductNode } from './flow';
import { actors, type Actor, type Sample } from './sample';

const ModuleWorkbench = lazy(() => import('./ModuleWorkbench'));
const moduleIcons = { costing: Calculator, testing: ShieldCheck, design: Palette };
const moduleRows = Object.keys(moduleLabels) as RetentionModule[];
type Props = { sample: Sample; actor: Actor; onChange: (sample: Sample) => void };

function DecisionForm({ sample, actor, onChange, outcomes }: Props & { outcomes: Outcome[] }) {
  const [outcome, setOutcome] = useState<Outcome>();
  const [error, setError] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!outcome) { setError('请选择决策结果。'); return; }
    try {
      const reason = String(new FormData(event.currentTarget).get('reason') ?? '');
      onChange(recordDecision(sample, actor, outcome, reason));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '决策保存失败。');
    }
  }

  if (actor.role !== 'admin') return <p className="access-note"><LockKeyhole size={14} />由管理员记录决策</p>;
  return <form className="decision-form" onSubmit={submit} onChange={() => setError('')}>
    <fieldset>
      <legend>决策结果</legend>
      <div className="outcome-choices">{outcomes.map((value) => <label key={value} className={outcome === value ? 'is-chosen' : ''}>
        <input type="radio" name="outcome" value={value} checked={outcome === value} onChange={() => setOutcome(value)} />
        {outcomeLabels[value]}
      </label>)}</div>
    </fieldset>
    <Field label={outcome === 'eliminated' ? '淘汰原因' : '决策说明'}><textarea name="reason" required={outcome === 'eliminated'}
      maxLength={1200} rows={2} placeholder={outcome === 'eliminated' ? '填写淘汰原因' : '记录判断依据（选填）'} /></Field>
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="primary" type="submit">提交决策 <ArrowRight size={15} /></button>
  </form>;
}

function DecisionHistory({ sample }: { sample: Sample }) {
  if (!sample.product?.decisions.length) return null;
  return <section className="decision-history" aria-label="决策记录">
    <h3><History size={14} /> 决策记录</h3>
    <ol>{sample.product.decisions.map((entry) => <li key={entry.outcome}>
      <strong>{outcomeLabels[entry.outcome]}</strong>
      <small>{actors.find((person) => person.id === entry.actor)?.name} · {new Intl.DateTimeFormat('zh-CN', {
        timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
      }).format(new Date(entry.at))}</small>
      {entry.reason && <p>{entry.reason}</p>}
    </li>)}</ol>
  </section>;
}

function ConfirmFields({ sample, actor, onChange, form }: Props & { form: ConfirmationForm }) {
  const values = confirmationValues(sample, form);
  const definition: ConfirmationDefinition = confirmationForms[form];
  const editable = canEditConfirmation(sample, actor, form);
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      onChange(saveConfirmation(sample, actor, form, new FormData(event.currentTarget)));
      setMessage({ text: '资料已保存。', error: false });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '保存失败。', error: true });
    }
  }
  return <form className="confirm-fields form-enter" onSubmit={submit} onChange={() => setMessage(undefined)}>
    <h3>{definition.label}</h3>
    {!editable && <p className="access-note"><LockKeyhole size={14} />{form === 'buyer' ? '由提交该样品的买手补充' : '由管理员补充'}</p>}
    <fieldset disabled={!editable}>
      {definition.fields.map((field) => <Field key={field.key} label={`${field.label}${field.required ? ' *' : '（选填）'}`}>{field.multiline
        ? <textarea name={field.key} defaultValue={values[field.key]} required={field.required} rows={2} maxLength={1200} />
        : <input name={field.key} defaultValue={values[field.key]} required={field.required} maxLength={180} />}</Field>)}
      {editable && <button type="submit" className="primary"><Check size={15} />保存资料</button>}
    </fieldset>
    {message && <p className={message.error ? 'form-error' : 'form-success'} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
  </form>;
}

export function ConfirmationPanel({ openOrder, ...props }: Props & { openOrder?: () => void }) {
  const [active, setActive] = useState<ConfirmationForm>(props.actor.role === 'buyer' ? 'buyer' : 'basic');
  const complete = confirmationProgress(props.sample);
  return <>
    <div className="confirmation-heading"><h3>详细信息</h3><span>{complete} / {confirmationGroups.length} 已完成</span></div>
    <div className="confirmation-tabs" aria-label="五类确认资料">{confirmationGroups.map((form) => <button type="button" key={form}
      aria-pressed={active === form} onClick={() => setActive(form)}>
      {confirmationForms[form].label}{confirmationComplete(props.sample, form) && <Check size={12} aria-label="已完成" />}
    </button>)}</div>
    <ConfirmFields key={active} form={active} {...props} />
    {complete < confirmationGroups.length && <p className="mini-note">详细信息全部提交后可发起订货。</p>}
    {complete === confirmationGroups.length && openOrder &&
      <button type="button" className="secondary history-link" onClick={openOrder}>进入订货 <ArrowRight size={14} /></button>}
  </>;
}

export function ProductPanel({ node, onSelect, openDetails, ...props }: Props & { node: ProductNode; onSelect: (node: ProductNode) => void; openDetails?: () => void }) {
  const { sample, actor, onChange } = props;
  const phase = productPhase(sample);
  const [module, setModule] = useState<RetentionModule>();
  const visitedRetention = sample.product?.decisions.some((entry) => entry.outcome === 'retained');
  if (node === 'decision') return <>
    {phase === 'reviewing' && <p className="access-note"><LockKeyhole size={14} />等待品控和核价均完成</p>}
    {phase === 'pending' && <DecisionForm {...props} outcomes={['retained', 'confirmed', 'eliminated']} />}
    {phase !== 'reviewing' && phase !== 'pending' && <button className="secondary" type="button" onClick={() => onSelect(phase)}>
      查看{outcomeLabels[phase]} <ArrowRight size={14} />
    </button>}
    <DecisionHistory sample={sample} />
  </>;
  if (node === 'retained' && visitedRetention) return <>
    <div className="retention-modules">{moduleRows.map((key) => {
      const Icon = moduleIcons[key];
      const state = readModule(sample, key);
      const last = state.revisions.at(-1);
      return <button className="module-link" type="button" key={key} onClick={() => setModule(key)}>
        <span className="module-mark"><Icon size={17} /></span>
        <span><strong>{moduleLabels[key]}</strong><small>{state.draft ? '草稿' : last ? `V${last.version} 已锁定` : '未开始'}</small></span>
        <ArrowRight size={15} />
      </button>;
    })}</div>
    {phase === 'retained' && <DecisionForm {...props} outcomes={['confirmed', 'eliminated']} />}
    <DecisionHistory sample={sample} />
    {module && <Suspense fallback={<p role="status" className="form-success">正在加载模块…</p>}>
      <ModuleWorkbench key={module} module={module} sample={sample} actor={actor} onChange={onChange} close={() => setModule(undefined)} />
    </Suspense>}
  </>;
  if (node === 'confirmed' && phase === 'confirmed') return <>
    <DecisionHistory sample={sample} />
    {openDetails && <button type="button" className="primary history-link" onClick={openDetails}>完善详细信息 <ArrowRight size={14} /></button>}
    {visitedRetention && <button type="button" className="secondary history-link" onClick={() => onSelect('retained')}>查看留样资料 <ArrowRight size={14} /></button>}
  </>;
  if (node === 'eliminated' && phase === 'eliminated') return <DecisionHistory sample={sample} />;
  return <p className="access-note"><LockKeyhole size={14} />当前样品未到达该节点。</p>;
}
