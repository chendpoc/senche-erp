import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}

export function Modal({ title, caption, close, canDismiss, children, className }: {
  title: string; caption: string; close: () => void; canDismiss?: () => boolean; children: ReactNode; className?: string;
}) {
  const element = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = element.current;
    dialog?.showModal();
    return () => dialog?.close();
  }, []);
  function dismiss() {
    if (canDismiss && !canDismiss()) return;
    element.current?.close();
    close();
  }
  return <dialog className={className} ref={element} onCancel={(event) => { event.preventDefault(); dismiss(); }} aria-labelledby="dialog-title">
    <div className="dialog-head"><div><h2 id="dialog-title">{title}</h2><p>{caption}</p></div>
      <button type="button" className="icon-button" aria-label="关闭" onClick={dismiss}><X size={19} /></button>
    </div>
    {children}
  </dialog>;
}
