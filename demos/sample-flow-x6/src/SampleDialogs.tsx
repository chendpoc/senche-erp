import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, FileImage, QrCode, Smartphone } from 'lucide-react';
import { Field, Modal } from './FormParts';
import { qrPayload, type Sample } from './sample';

export type DialogKind = 'create' | 'scan' | 'qr';

function SampleCode({ sample, close }: { sample: Sample; close: () => void }) {
  const [image, setImage] = useState('');
  const [failed, setFailed] = useState(false);
  const payload = qrPayload(sample);
  useEffect(() => {
    let active = true;
    import('qrcode').then((encoder) => encoder.toDataURL(payload, { width: 248, margin: 3 }))
      .then((url) => { if (active) setImage(url); })
      .catch(() => { if (active) setFailed(true); });
    return () => { active = false; };
  }, [payload]);
  return <Modal title="样品二维码" caption={sample.name} close={close}>
    <div className="qr-preview">
      {image ? <img src={image} width={248} height={248} alt={`${sample.id} 样品二维码`} />
        : <p role="status">{failed ? '样品码生成失败' : '正在生成二维码…'}</p>}
      <strong className="mono">{sample.id}</strong>
      {image && <a className="secondary" href={image} download={`${sample.id}.png`}>下载二维码</a>}
    </div>
  </Modal>;
}

async function decodeImage(file: File) {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('当前浏览器无法读取图片。');
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const data = context.getImageData(0, 0, canvas.width, canvas.height);
    const { default: decode } = await import('jsqr');
    const result = decode(data.data, data.width, data.height)?.data;
    if (!result) throw new Error('图片中未识别到二维码。');
    return result;
  } finally {
    bitmap.close();
  }
}

function ScanForm({ close, lookup }: { close: () => void; lookup: (query: string) => boolean }) {
  const [query, setQuery] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);

  function find(text: string) {
    if (lookup(text)) close();
    else setError('查无可见样品。');
  }

  async function scan(file?: File) {
    if (!file) return;
    setError('');
    setReading(true);
    try {
      const result = await decodeImage(file);
      if (mounted.current) find(result);
    } catch (reason) {
      if (mounted.current) setError(reason instanceof Error ? reason.message : '无法识别图片。');
    } finally {
      if (mounted.current) setReading(false);
    }
  }

  return <Modal title="扫码查样品" caption="可扫描二维码图片，也可按样品编号查找。" close={close}>
    <form onSubmit={(event) => { event.preventDefault(); find(query); }}>
      <Field label="样品编号或二维码内容"><input required value={query} onChange={(event) => { setQuery(event.target.value); setError(''); }} placeholder="例如 SP-2041" /></Field>
      <div className="dialog-actions">
        <label className="secondary upload-button"><FileImage size={16} /> 识别二维码图片
          <input type="file" accept="image/*" disabled={reading} onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            void scan(file);
          }} />
        </label>
        <button className="primary" type="submit" disabled={reading}><QrCode size={16} /> 查找样品</button>
      </div>
      {reading && <p role="status" className="form-success">正在识别二维码…</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </form>
  </Modal>;
}

function CreateForm({ close, create }: { close: () => void; create: (data: FormData) => void }) {
  const [error, setError] = useState('');
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      create(new FormData(event.currentTarget));
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : '提交失败。');
    }
  }
  return <Modal title="提交样品" caption="小程序表单预览" close={close}>
    <form onSubmit={submit}>
      <p className="mini-note"><Smartphone size={16} /> 提交成功后生成样品编号与二维码，同时启动入库和审核。</p>
      <Field label="样品名称"><input required name="name" maxLength={100} placeholder="输入样品名称" /></Field>
      <Field label="供应商"><input required name="supplier" maxLength={100} placeholder="输入供应商名称" /></Field>
      <Field label="规格"><input required name="spec" maxLength={120} placeholder="填写颜色、尺寸或规格" /></Field>
      <Field label="数量"><input required name="quantity" type="number" step="1" min="1" defaultValue="1" /></Field>
      {error && <p className="form-error" role="alert">{error}</p>}
      <div className="dialog-actions"><button className="secondary" type="button" onClick={close}>取消</button>
        <button className="primary" type="submit">提交并生成样品码 <ArrowRight size={16} /></button>
      </div>
    </form>
  </Modal>;
}

export function SampleDialogs({ kind, sample, close, create, lookup }: {
  kind: DialogKind; sample?: Sample; close: () => void; create: (data: FormData) => void; lookup: (query: string) => boolean;
}) {
  if (kind === 'create') return <CreateForm close={close} create={create} />;
  if (kind === 'scan') return <ScanForm close={close} lookup={lookup} />;
  return sample ? <SampleCode sample={sample} close={close} /> : null;
}
