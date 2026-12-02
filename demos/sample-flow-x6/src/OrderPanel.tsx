import { ArrowRight, Check, History, LockKeyhole, Plus, Send } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Field } from './FormParts';
import {
  advanceOrder, canPrepareOrder, canViewOrders, contractLink, currencies, formatOrderAmount, newOrderValues, orderBuyer,
  orderProgress, orderReady, orderStages, orderTotal, saveOrderRecord, type OrderRecord,
} from './orders';
import type { Actor, Sample } from './sample';
import { actors } from './sample';

type Props = {
  sample: Sample;
  actor: Actor;
  onChange: (sample: Sample) => void;
  onPrepare?: () => void;
};

const timestamp = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
});
const eventLabels = { submitted: '提交审核', returned: '退回修改', approved: '审核通过', placed: '发出订货单', note: '跟进说明' };
const agentName = (id: Actor['id']) => actors.find(actor => actor.id === id)?.name ?? id;

function amount(values: OrderRecord['values']) {
  const total = orderTotal(values);
  if (total === null || !Object.hasOwn(currencies, values.currency)) return '—';
  return formatOrderAmount(total, values.currency as keyof typeof currencies);
}

function OrderEditor({ sample, actor, record, onSave, close }: Pick<Props, 'sample' | 'actor'> & {
  record?: OrderRecord;
  onSave: (sample: Sample, recordId?: string) => void;
  close: () => void;
}) {
  const [values, setValues] = useState(record?.values ?? newOrderValues(sample));
  const [error, setError] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const send = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'submit';
    try {
      const updated = saveOrderRecord(sample, actor, new FormData(event.currentTarget), send, record?.id);
      onSave(updated, record?.id ?? updated.order?.records.at(-1)?.id);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '保存订货记录失败。');
    }
  }
  return <form className="order-form form-enter" onSubmit={submit} onChange={(event) => {
    const data = new FormData(event.currentTarget);
    setValues(fresh => ({
      ...fresh, quantity: String(data.get('quantity') ?? ''), unitPrice: String(data.get('unitPrice') ?? ''),
      currency: String(data.get('currency') ?? ''),
    }));
    setError('');
  }}>
    <Field label="工厂 *"><input name="factory" defaultValue={values.factory} required maxLength={180} /></Field>
    <div className="form-row">
      <Field label="数量 *"><input name="quantity" type="number" min="1" step="1" defaultValue={values.quantity} required /></Field>
      <Field label="单价 *"><input name="unitPrice" type="number" min="0.01" step="0.01" defaultValue={values.unitPrice} required /></Field>
    </div>
    <div className="form-row">
      <Field label="币种 *"><select name="currency" defaultValue={values.currency} required>
        {Object.entries(currencies).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select></Field>
      <Field label="交期 *"><input name="delivery" type="date" defaultValue={values.delivery} required /></Field>
    </div>
    <Field label="合同链接 *"><input name="contract" type="url" defaultValue={values.contract} required maxLength={1000} placeholder="https://…" /></Field>
    <dl className="detail-list"><div><dt>本次金额</dt><dd><output aria-live="polite">{amount(values)}</output></dd></div></dl>
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="form-actions order-form-actions">
      <button type="button" className="secondary" onClick={close}>取消</button>
      <button type="submit" className="secondary" value="draft" formNoValidate>保存草稿</button>
      <button type="submit" className="primary" value="submit">提交审核</button>
    </div>
  </form>;
}

function OrderDetail({ record }: { record: OrderRecord }) {
  const { values } = record;
  const approval = record.events.findLast(event => event.action === 'approved');
  const placed = record.events.findLast(event => event.action === 'placed');
  const contract = contractLink(values.contract);
  return <dl className="detail-list">
      <div><dt>规格</dt><dd>{record.spec}</dd></div>
      <div><dt>工厂</dt><dd>{values.factory || '—'}</dd></div>
      <div><dt>数量 / 单价</dt><dd>{values.quantity || '—'} / {values.unitPrice || '—'} {values.currency}</dd></div>
      <div><dt>本次金额</dt><dd>{amount(values)}</dd></div>
      <div><dt>交期</dt><dd>{values.delivery || '—'}</dd></div>
      <div><dt>合同资料</dt><dd>{contract ? <a href={contract} target="_blank" rel="noreferrer">查看合同</a> : '—'}</dd></div>
      {approval && <div><dt>审核人</dt><dd>{agentName(approval.actor)}</dd></div>}
      {placed && <div><dt>下单时间</dt><dd>{timestamp.format(new Date(placed.at))}</dd></div>}
    </dl>;
}

function OrderHistory({ record }: { record: OrderRecord }) {
  return <>
    {record.events.length > 0 && <details className="decision-history order-history">
      <summary><History size={14} /> 办理记录（{record.events.length}）</summary>
      <ol>{record.events.map((event, index) => <li key={index}>
        <strong>{eventLabels[event.action]}</strong>
        <small>{agentName(event.actor)} · {timestamp.format(new Date(event.at))}</small>
        {event.values && <p>{event.values.quantity} 件 · {amount(event.values)}</p>}
        {event.note && <p>{event.note}</p>}
      </li>)}</ol>
    </details>}
    {record.notices.length > 0 && <details className="decision-history order-history">
      <summary><Send size={14} /> 通知演示记录（{record.notices.length}）</summary>
      <ol>{record.notices.map((notice, index) => <li key={index}>
        <strong>{notice.recipient}</strong><small>{timestamp.format(new Date(notice.at))}</small><p>{notice.message} · 模拟发送</p>
      </li>)}</ol>
    </details>}
  </>;
}

function OrderActions({ sample, actor, record, onChange }: Pick<Props, 'sample' | 'actor' | 'onChange'> & { record: OrderRecord }) {
  const [error, setError] = useState('');
  const stage = record.stage;
  const reviewing = stage === 'pending' && actor.role === 'reviewer';
  const sending = stage === 'approved' && orderBuyer(sample).id === actor.id;
  const tracking = stage === 'placed' && canPrepareOrder(actor, sample);
  if (!reviewing && !sending && !tracking) return stage === 'pending' || stage === 'approved'
    ? <p className="access-note"><LockKeyhole size={14} />{stage === 'pending' ? '等待订货审核专员处理' : `等待 ${orderBuyer(sample).name} 确认发单`}</p> : null;
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const intent = (event.nativeEvent as SubmitEvent).submitter?.getAttribute('value');
    const action = reviewing ? intent === 'return' ? 'return' : 'approve' : sending ? 'place' : 'note';
    try {
      onChange(advanceOrder(sample, actor, record.id, action, String(new FormData(form).get('note') ?? '')));
      form.reset();
      setError('');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : '处理订货记录失败。');
    }
  }
  return <form className="order-form" onSubmit={submit} onChange={() => setError('')}>
    {reviewing && <Field label="审核意见（退回时必填）"><textarea name="note" rows={2} maxLength={1200} /></Field>}
    {tracking && <Field label="跟进说明 *"><textarea name="note" required rows={2} maxLength={1200} /></Field>}
    {sending && <p className="mini-note">发单将写入本地演示记录。</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="form-actions order-form-actions">
      {reviewing && <button className="secondary" type="submit" value="return">退回修改</button>}
      <button className="primary" type="submit">{sending ? <Send size={14} /> : <Check size={14} />}
        {reviewing ? '审核通过' : sending ? '确认并发送订货单' : '追加跟进'}</button>
    </div>
  </form>;
}

export function OrderPanel({ sample, actor, onChange, onPrepare }: Props) {
  const [recordId, setRecordId] = useState<string>();
  const [editing, setEditing] = useState<'new' | 'existing'>();
  if (!canViewOrders(actor, sample)) return <p className="access-note"><LockKeyhole size={14} />当前角色无订货查看权限。</p>;
  if (!orderReady(sample)) return <>
    <p className="access-note"><LockKeyhole size={14} />完善详细信息后可订货。</p>
    {onPrepare && <button className="secondary" type="button" onClick={onPrepare}>完善详细信息 <ArrowRight size={14} /></button>}
  </>;
  const records = [...sample.order?.records ?? []].reverse();
  const { total, placed, inProgress } = orderProgress(sample);
  const canPrepare = canPrepareOrder(actor, sample);
  const preferred = actor.role === 'reviewer' ? records.find(row => row.stage === 'pending')
    : orderBuyer(sample).id === actor.id ? records.find(row => row.stage === 'approved') : undefined;
  const editable = canPrepare ? records.find(row => row.stage === 'draft' || row.stage === 'returned') : undefined;
  const record = records.find(row => row.id === recordId) ?? preferred ?? editable ?? records[0];

  function save(updated: Sample, id?: string) {
    onChange(updated);
    setRecordId(id);
    setEditing(undefined);
  }

  return <>
    <div className="confirmation-heading"><h3>{sample.order ? `订单 ${sample.order.id}` : '订货记录'}</h3>{total > 0 && <span>{total} 笔</span>}</div>
    {total > 0 && <p className="order-summary" aria-live="polite">{placed} 笔已下单 · {inProgress} 笔办理中</p>}
    {editing ? <OrderEditor sample={sample} actor={actor} record={editing === 'existing' ? record : undefined}
      onSave={save} close={() => setEditing(undefined)} />
      : <>
        {canPrepare && <div className="form-actions order-form-actions">
          <button className={total ? 'secondary' : 'primary'} type="button" onClick={() => setEditing('new')}>
            <Plus size={15} />{total ? '发起补订' : '发起首订'}
          </button>
        </div>}
        {record ? <>
          <ul className="order-record-list" aria-label="订货记录">
            {records.map(row => {
              const sequence = row.id.slice(row.id.lastIndexOf('-') + 1);
              return <li key={row.id}><button type="button" aria-pressed={row.id === record.id} onClick={() => setRecordId(row.id)}>
                <strong>{sequence === '01' ? '首订' : '补订'} {sequence}</strong>
                <span className={`status-pill ${row.stage === 'placed' ? 'done' : row.stage === 'draft' ? 'waiting' : 'active'}`}>{orderStages[row.stage]}</span>
                <small>{row.values.quantity ? `${row.values.quantity} 件` : '数量待填'} · {amount(row.values)}</small>
              </button></li>;
            })}
          </ul>
          <OrderDetail record={record} />
          {canPrepare && (record.stage === 'draft' || record.stage === 'returned') &&
            <button className="primary history-link" type="button" onClick={() => setEditing('existing')}>编辑本笔</button>}
          <OrderActions key={`actions-${record.id}`} sample={sample} actor={actor} record={record} onChange={updated => {
            onChange(updated);
            setRecordId(record.id);
          }} />
          <OrderHistory key={`history-${record.id}`} record={record} />
        </> : <p className="mini-note">首笔订货将建立该样品的订单。</p>}
      </>}
  </>;
}
