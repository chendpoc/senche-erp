import { Clock3, FilePenLine, LockKeyhole } from 'lucide-react';
import { useState, type ComponentType } from 'react';
import { Modal } from './FormParts';
import { CostFields, DesignFields, TestingFields, type EditorProps } from './ModuleFields';
import { canEditModule, freshModule, moduleLabels, moduleRoleNames, readModule, reviseModule, submitModule,
  type ModuleValues, type RetentionModule } from './product';
import { actors, type Actor, type Sample } from './sample';

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', dateStyle: 'medium', timeStyle: 'short',
});

type WorkbenchProps = {
  module: RetentionModule; sample: Sample; actor: Actor; close: () => void; onChange: (sample: Sample) => void;
};

function ModuleSession<K extends RetentionModule>({ module, sample, actor, close, onChange, Editor }: Omit<WorkbenchProps, 'module'> & {
  module: K; Editor: ComponentType<EditorProps<ModuleValues[K]>>;
}) {
  const state = readModule(sample, module);
  const latest = state.revisions.at(-1);
  const writable = canEditModule(sample, actor, module);
  const hasDraft = Boolean(state.draft) || (!latest && writable);
  const [version, setVersion] = useState<number | null>(hasDraft ? null : latest?.version ?? null);
  const [buffer, setBuffer] = useState(() => state.draft ?? freshModule(module));
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const snapshot = state.revisions.find((entry) => entry.version === version);
  const editable = writable && hasDraft && version === null;

  function save(lock: boolean) {
    setError('');
    setNotice('');
    try {
      const updated = submitModule(sample, actor, module, buffer, lock);
      onChange(updated);
      if (lock) setVersion(readModule(updated, module).revisions.at(-1)!.version);
      setNotice(lock ? '版本已锁定。' : '草稿已保存。');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '保存失败。');
    }
  }

  function revise() {
    setError('');
    setNotice('');
    try {
      const updated = reviseModule(sample, actor, module);
      onChange(updated);
      setBuffer(readModule(updated, module).draft!);
      setVersion(null);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '无法新建修订。');
    }
  }

  function open(value: number | null) {
    setVersion(value);
    setError('');
    setNotice('');
  }

  return <Modal title={moduleLabels[module]} caption={`${sample.id} · ${sample.name}`} close={close} className="module-dialog">
    <div className="module-layout">
      <section className="module-body" aria-label="模块数据">
        <div className="version-bar">
          <span className={`status-pill ${editable ? 'active' : 'done'}`}>
            {snapshot ? `V${snapshot.version} · 已锁定` : hasDraft ? '草稿' : '未开始'}
          </span>
          <span>{moduleRoleNames[module]}维护</span>
        </div>
        <div className="form-enter" key={version ?? 'draft'}>
          <Editor value={snapshot?.value ?? buffer} editable={editable}
            onBusy={setBusy} onError={setError} update={(value) => { setBuffer(value); setNotice(''); }} />
        </div>
      </section>
      <aside className="version-timeline" aria-label="版本时间线">
        <h3><Clock3 size={16} /> 版本时间线</h3>
        {hasDraft && <button type="button" aria-pressed={version === null} disabled={busy} onClick={() => open(null)}
          className="version-entry"><strong>当前草稿</strong><span>{state.draft ? '已保存' : '待保存'}</span></button>}
        {[...state.revisions].reverse().map((entry) => <button key={entry.version} type="button" aria-pressed={version === entry.version}
          disabled={busy} onClick={() => open(entry.version)} className="version-entry">
          <strong>V{entry.version} <LockKeyhole size={12} /></strong>
          <span>{dateFormat.format(new Date(entry.at))}</span>
          <span>{actors.find((person) => person.id === entry.actor)?.name ?? entry.actor}</span>
        </button>)}
        {!state.revisions.length && <p>暂无锁定版本</p>}
      </aside>
    </div>
    {notice && <p className="form-success" role="status">{notice}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <div className="module-footer">
      {editable ? <><p>锁定提交会在时间线保留一份只读版本。</p>
        <button type="button" className="secondary" disabled={busy} onClick={() => save(false)}>保存草稿</button>
        <button type="button" className="primary" disabled={busy} onClick={() => save(true)}><LockKeyhole size={15} />锁定提交</button></>
        : <><p>{snapshot ? '当前查看的是锁定版本。' : '当前为只读查看。'}</p>
          {writable && latest && !state.draft && <button type="button" className="primary" onClick={revise}><FilePenLine size={15} />新建修订</button>}</>}
    </div>
  </Modal>;
}

export default function ModuleWorkbench({ module, ...props }: WorkbenchProps) {
  if (module === 'costing') return <ModuleSession {...props} module="costing" Editor={CostFields} />;
  if (module === 'testing') return <ModuleSession {...props} module="testing" Editor={TestingFields} />;
  return <ModuleSession {...props} module="design" Editor={DesignFields} />;
}
