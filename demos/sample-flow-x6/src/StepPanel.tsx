import { ArrowRight, Check, ClipboardCheck, LockKeyhole } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { flowNodes, isProductNode, type FlowNode } from './flow';
import { Field } from './FormParts';
import { NodeFormBinding } from './NodeFormBinding';
import { ConfirmationPanel, ProductPanel } from './ProductPanel';
import { OrderPanel } from './OrderPanel';
import { productPhase } from './product';
import { actors, canEdit, progress, qualityLabels, saveStep, type Actor, type EditableNode, type Sample } from './sample';

type StepPanelProps = {
  sample: Sample;
  selected: FlowNode;
  actor: Actor;
  onChange: (sample: Sample) => void;
  onSelect: (node: FlowNode) => void;
  hasNode: (node: FlowNode) => boolean;
  showCode: () => void;
  title?: string;
  summary?: string;
};

function Detail({ entries }: { entries: [string, string | number | undefined][] }) {
  return <dl className="detail-list">{entries.map(([label, value]) =>
    <div key={label}><dt>{label}</dt><dd>{value === undefined || value === '' ? '—' : value}</dd></div>
  )}</dl>;
}

function StepForm({ node, sample, actor, onChange }: {
  node: EditableNode; sample: Sample; actor: Actor; onChange: (sample: Sample) => void;
}) {
  const [message, setMessage] = useState<{ text: string; error: boolean }>();
  const editable = canEdit(actor, sample, node);
  const { receipt, quality, pricing } = sample;
  const done = progress(sample);
  const isComplete = node === 'quality' ? done.quality : done.pricing;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const action = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') ?? 'draft';
    try {
      const updated = saveStep(sample, actor, node, new FormData(event.currentTarget), action === 'complete' || isComplete);
      onChange(updated);
      setMessage({ text: node === 'inbound' ? '已确认入库。' : action === 'complete' ? '已完成并保存。' : '已保存。', error: false });
    } catch (error) {
      setMessage({ text: error instanceof Error ? error.message : '保存失败，请重试。', error: true });
    }
  }

  return <form onSubmit={submit} onChange={() => setMessage(undefined)}>
    {!editable && <p className="access-note"><LockKeyhole size={14} /> {node === 'inbound' && receipt ? '入库已确认' : `仅${node === 'quality' ? '品控专员' : '管理员'}可编辑`}</p>}
    <fieldset disabled={!editable}>
      {node === 'inbound' && <>
        <Field label="物流公司"><input name="carrier" defaultValue={receipt?.carrier} placeholder="如：顺丰速运" required maxLength={80} /></Field>
        <Field label="运单号"><input name="tracking" defaultValue={receipt?.tracking} placeholder="输入运单号" required maxLength={100} /></Field>
        <div className="form-row">
          <Field label="货架位置"><input name="shelf" defaultValue={receipt?.shelf} placeholder="如：A-02-01" required maxLength={80} /></Field>
          <Field label="实收数量"><input name="quantity" type="number" min="1" max={sample.quantity} step="1" defaultValue={receipt?.quantity ?? sample.quantity} required /></Field>
        </div>
      </>}
      {node === 'quality' && <>
        <Field label="供应商资质审核"><select name="qualification" defaultValue={quality?.qualification ?? 'not_started'}>
          {Object.entries(qualityLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select></Field>
        <Field label="产能"><input name="capacity" defaultValue={quality?.capacity} placeholder="如：20,000 件 / 月" maxLength={140} /></Field>
        <Field label="生产资质"><textarea name="credentials" defaultValue={quality?.credentials} placeholder="录入已核验的证照和资质" rows={2} maxLength={1200} /></Field>
      </>}
      {node === 'pricing' && <>
        <Field label="市场报价（¥）"><input name="market" type="number" min="0" step="0.01" defaultValue={pricing?.market ?? ''} placeholder="0.00" /></Field>
        <Field label="核定报价（¥）"><input name="verified" type="number" min="0" step="0.01" defaultValue={pricing?.verified ?? ''} placeholder="0.00" /></Field>
      </>}
      <Field label="补充说明"><textarea name="notes" defaultValue={(node === 'quality' ? quality : node === 'pricing' ? pricing : receipt)?.notes} placeholder="选填" rows={2} maxLength={1200} /></Field>
      {editable && <div className="form-actions">
        {node !== 'inbound' && !isComplete && <button className="secondary" type="submit" value="draft">保存进度</button>}
        <button className="primary" type="submit" value="complete">
          <Check size={15} />{node === 'inbound' ? '确认入库' : isComplete ? '保存更新' : node === 'quality' ? '完成品控' : '完成核价'}
        </button>
      </div>}
    </fieldset>
    {message && <p className={message.error ? 'form-error' : 'form-success'} role={message.error ? 'alert' : 'status'}>{message.text}</p>}
  </form>;
}

const description: Record<FlowNode, string> = {
  created: '小程序提交表单后生成样品档案及二维码。',
  inbound: '确认实物收到后，登记物流、货架和实收数量。',
  received: '查看实物入库记录。',
  review: '品控资质审核与核价在样品创建后同时开始。',
  quality: '将供应商资质、产能与生产资质记录在样品档案。',
  pricing: '记录市场报价和核定报价，金额单位为人民币。',
  decision: '品控与核价均完成后，记录产品决策。',
  retained: '核价、深度品控与设计可并行更新。',
  confirmed: '查看产品会的确认结论。',
  eliminated: '查看淘汰结论及原因。',
  orderPrepare: '提交各项详细信息后即可进入订货。',
  orderDraft: '同一订单下集中办理首订和补订。',
};

function StepView({ sample, selected, actor, onChange, onSelect, hasNode, showCode, title, summary }: StepPanelProps) {
  const node = flowNodes(sample)[selected];
  const { quality, pricing } = progress(sample);
  const receipt = sample.receipt;
  const openDetails = hasNode('orderPrepare') ? () => onSelect('orderPrepare') : undefined;
  const openOrder = hasNode('orderDraft') ? () => onSelect('orderDraft') : undefined;
  return <>
    <div className="step-title"><h2>{title || node.title}</h2><span className={`status-pill ${node.tone}`}>{node.status}</span></div>
    <p className="step-description">{summary ?? description[selected]}</p>
    <NodeFormBinding node={selected} nodeLabel={title || node.title} editable={actor.role === 'admin'} />
    <div className="step-content">
      {isProductNode(selected) && <ProductPanel sample={sample} actor={actor}
        node={selected} onChange={onChange} onSelect={onSelect} openDetails={openDetails} />}
      {selected === 'orderPrepare' && (productPhase(sample) === 'confirmed'
        ? <ConfirmationPanel sample={sample} actor={actor} onChange={onChange} openOrder={openOrder} />
        : <p className="access-note"><LockKeyhole size={14} />样品确认后可填写。</p>)}
      {selected === 'orderDraft' && <OrderPanel sample={sample} actor={actor} onChange={onChange} onPrepare={openDetails} />}
      {selected === 'created' && <>
        <Detail entries={[
          ['样品编号', sample.id], ['样品名称', sample.name], ['供应商', sample.supplier],
          ['规格', sample.spec], ['提交数量', sample.quantity],
          ['提交人', actors.find((person) => person.id === sample.submitterId)?.name],
        ]} />
        <button className="secondary" type="button" onClick={showCode}>查看样品码<ArrowRight size={15} /></button>
      </>}
      {selected === 'received' && (receipt ? <Detail entries={[
        ['物流公司', receipt.carrier], ['运单号', receipt.tracking], ['货架位置', receipt.shelf],
        ['实收数量', receipt.quantity], ['补充说明', receipt.notes],
      ]} /> : <button className="secondary" type="button" onClick={() => onSelect('inbound')}>查看待入库表单<ArrowRight size={15} /></button>)}
      {(selected === 'inbound' || selected === 'quality' || selected === 'pricing') &&
        <StepForm node={selected} sample={sample} actor={actor} onChange={onChange} />}
      {selected === 'review' && <div className="review-checklist">
        <button className="check-link" type="button" onClick={() => onSelect('quality')}>
          <span>品控资质审核</span><span className={`status-pill ${quality ? 'done' : 'active'}`}>{quality ? '已完成' : '待完成'}</span><ArrowRight size={15} />
        </button>
        <button className="check-link" type="button" onClick={() => onSelect('pricing')}>
          <span>核价</span><span className={`status-pill ${pricing ? 'done' : 'active'}`}>{pricing ? '已完成' : '待完成'}</span><ArrowRight size={15} />
        </button>
      </div>}
    </div>
  </>;
}

export function StepPanel(props: StepPanelProps) {
  const { sample, actor, selected } = props;
  return <aside className="step-panel" aria-label="节点详情">
    <div className="step-caption"><ClipboardCheck size={15} /> 节点详情</div>
    <div key={`${sample.id}:${actor.id}:${selected}`} className="step-page">
      <StepView {...props} />
    </div>
  </aside>;
}
