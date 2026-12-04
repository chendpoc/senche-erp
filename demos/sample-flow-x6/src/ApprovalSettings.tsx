import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import { mockApprovalMembers, previewApproval, type ApprovalPreviewResult } from './approval-preview';
import { Field } from './FormParts';

type ApprovalTarget = { id: string; title: string };

export function ApprovalSettings({ candidates, target, disabled, change }: {
  candidates: readonly string[];
  target?: ApprovalTarget;
  disabled: boolean;
  change: (candidates: string[]) => void;
}) {
  const selectedNames = candidates.map(id => mockApprovalMembers.find(member => member.id === id)?.name ?? id);
  return <>
    <div className="field">
      <span id="approval-candidates-label">候选审核人</span>
      <details className="approval-dropdown">
        <summary aria-labelledby="approval-candidates-label approval-candidates-selection">
          <span id="approval-candidates-selection">{selectedNames.join('、') || '请选择候选人'}</span>
          <ChevronDown size={15} aria-hidden="true" />
        </summary>
        <fieldset aria-label="审核候选人" disabled={disabled}>
          {mockApprovalMembers.map(member => <label key={member.id}>
            <input type="checkbox" checked={candidates.includes(member.id)} onChange={event => {
              change(event.target.checked ? [...candidates, member.id] : candidates.filter(candidate => candidate !== member.id));
            }} />
            {member.name}
          </label>)}
        </fieldset>
      </details>
    </div>
    <p className="step-description">任一候选人通过即可推进。当前候选人为演示数据。</p>
    <p className="step-description">{target ? `通过后进入「${target.title}」` : '请为节点连接一条「直接流转」的通过去向。'}</p>
    <ApprovalTrial key={JSON.stringify([candidates, target?.id])} candidates={candidates} target={target?.title} disabled={disabled} />
  </>;
}

function ApprovalTrial({ candidates, target, disabled }: { candidates: readonly string[]; target?: string; disabled: boolean }) {
  const [actor, setActor] = useState<string>(mockApprovalMembers[0].id);
  const [result, setResult] = useState<ApprovalPreviewResult | null>(null);
  return <details className="approval-trial">
    <summary>试办审核</summary>
    <Field label="模拟审核人">
      <select value={actor} disabled={disabled} onChange={event => setActor(event.target.value)}>
        {mockApprovalMembers.map(member => <option value={member.id} key={member.id}>{member.name}</option>)}
      </select>
    </Field>
    <div className="form-actions">
      {result && <button type="button" className="secondary" disabled={disabled} onClick={() => setResult(null)}>重置试办</button>}
      <button type="button" className="primary" disabled={disabled || Boolean(result) || !target || !candidates.includes(actor)}
        onClick={() => setResult(current => previewApproval(current, candidates, actor, new Date().toISOString()))}>审核通过</button>
    </div>
    <div aria-live="polite">
      {result ? <ol className="approval-timeline" aria-label="审核时间线">
        <li><strong>{result.approver} · 审核通过</strong>
          <time dateTime={result.at}>{new Date(result.at).toLocaleString('zh-CN', { hour12: false })}</time>
          <span>已流转至「{target}」</span>
        </li>
      </ol> : <p className="step-description approval-trial-status">{candidates.includes(actor) ? '待审核' : '当前模拟成员未被选为候选人。'}</p>}
    </div>
  </details>;
}
