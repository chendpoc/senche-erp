import { useState, type FormEvent } from 'react';
import {
  onsiteFormForShelves, type OnsiteAction, type OnsiteRelease,
} from '../../../cloudfunctions/sencheWarehouse/workflow/onsite-definition.ts';
import { Field } from './FormParts';
import { FieldControl } from './form-designer/FormPreview';
import { onsiteTrialShelves, trialOnsiteAction } from './onsite-trial';

export function OnsiteReleaseTrial({ release, action }: { release: OnsiteRelease; action: OnsiteAction }) {
  const [role, setRole] = useState('admin');
  const [result, setResult] = useState<{ release: OnsiteRelease; text: string; error: boolean }>();
  const form = onsiteFormForShelves(action, onsiteTrialShelves);
  const quantityLabel = action.command === 'registerOnsiteReceipt' ? '模拟申报量' : '模拟已核对实收量';
  const feedback = result?.release === release ? result : undefined;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const values = Object.fromEntries(form.fields.map(field => [field.key, data.get(field.key)]));
    try {
      const outcome = trialOnsiteAction(release, action.id, role, Number(data.get('trialQuantity')), values);
      setResult({ release, text: `将进入「${outcome.nextLabel}」。${outcome.effect}`, error: false });
    } catch (error) {
      setResult({ release, text: error instanceof Error ? error.message : '无法试办这个动作。', error: true });
    }
  }

  return <form className="step-content" onSubmit={submit} onChange={() => setResult(undefined)} noValidate data-onsite-action-trial>
    <p className="step-description">用模拟批次核对流向和库存增量。试办不会写入仓库。</p>
    <Field label="试办角色">
      <select value={role} onChange={event => setRole(event.target.value)}>
        <option value="admin">管理员</option>
        <option value="buyer">买手</option>
      </select>
    </Field>
    <Field label={quantityLabel}>
      <input type="number" name="trialQuantity" min={1} max={10000} step={1} defaultValue={3} />
    </Field>
    <div className="fd-preview-grid">
      {form.fields.map(field => field.type !== 'repeat' && <div key={field.id} data-width={field.width}>
        <FieldControl field={field} name={field.key} />
      </div>)}
    </div>
    <div className="form-actions"><button type="submit" className="primary">验证试办结果</button></div>
    {feedback && <p className={feedback.error ? 'form-error' : 'form-success'} role={feedback.error ? 'alert' : 'status'}>{feedback.text}</p>}
  </form>;
}
