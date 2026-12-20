import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { CircleCheck, CircleX, Info, Loader2, TriangleAlert, X } from 'lucide-react';
import type { Tone } from '../lib/format';
import { dismissToast, useToasts } from '../lib/toast';

type BtnVariant = 'default' | 'primary' | 'ghost' | 'danger' | 'ok';

export function Button({
  variant = 'default',
  size,
  block,
  icon,
  loading,
  children,
  className = '',
  ...rest
}: ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: BtnVariant;
  size?: 'sm' | 'lg';
  block?: boolean;
  icon?: ReactNode;
  loading?: boolean;
}) {
  const cls = ['btn', variant !== 'default' && variant, size, block && 'block', !children && 'icon', className].filter(Boolean).join(' ');
  return (
    <button type="button" className={cls} {...rest} disabled={rest.disabled || loading} aria-busy={loading || undefined}>
      {loading ? <Loader2 size={15} className="spin" aria-hidden /> : icon}
      {children}
    </button>
  );
}

export function Badge({ tone = 'neutral', children, dot, pulse, title }: { tone?: Tone; children: ReactNode; dot?: boolean; pulse?: boolean; title?: string }) {
  return (
    <span className={`badge ${tone}`} title={title}>
      {dot && <span className={`dot ${tone} ${pulse ? 'pulse' : ''}`} aria-hidden />}
      {children}
    </span>
  );
}

export function Dot({ tone, pulse }: { tone: Tone; pulse?: boolean }) {
  return <span className={`dot ${tone} ${pulse ? 'pulse' : ''}`} aria-hidden />;
}

export function Panel({
  title,
  icon,
  actions,
  children,
  flush,
  className = '',
  bodyClassName = ''
}: {
  title?: ReactNode;
  icon?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  flush?: boolean;
  className?: string;
  bodyClassName?: string;
}) {
  return (
    <section className={`panel ${className}`}>
      {(title || actions) && (
        <header className="panel-head">
          {title && (
            <h2 className="panel-title">
              {icon}
              {title}
            </h2>
          )}
          {actions && <div className="panel-actions">{actions}</div>}
        </header>
      )}
      <div className={`panel-body ${flush ? 'flush' : ''} ${bodyClassName}`}>{children}</div>
    </section>
  );
}

export function Metric({
  label,
  value,
  unit,
  foot,
  icon,
  tone,
  missing,
  small
}: {
  small?: boolean;
  label: ReactNode;
  value: ReactNode;
  unit?: string;
  foot?: ReactNode;
  icon?: ReactNode;
  tone?: 'warn' | 'danger';
  missing?: boolean;
}) {
  return (
    <div className={`metric ${tone ?? ''}`}>
      <div className="metric-label">
        {icon}
        {label}
      </div>
      <div className={`metric-value ${missing ? 'missing' : ''} ${small ? 'small' : ''}`}>
        {value}
        {unit && !missing && <span className="unit">{unit}</span>}
      </div>
      <div className="metric-foot">{foot}</div>
    </div>
  );
}

export function Switch({ checked, onChange, label, disabled, id }: { checked: boolean; onChange: (v: boolean) => void; label: ReactNode; disabled?: boolean; id?: string }) {
  return (
    <label className="switch">
      <input id={id} type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

export function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: Array<{ value: T; label: ReactNode }>; onChange: (v: T) => void; label: string }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Field({ label, help, error, children, htmlFor, className }: { label: ReactNode; help?: ReactNode; error?: string | null; children: ReactNode; htmlFor?: string; className?: string }) {
  return (
    <div className={`field ${className ?? ''}`}>
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {error ? <div className="field-error">{error}</div> : help ? <div className="field-help">{help}</div> : null}
    </div>
  );
}

export function Notice({ tone = 'info', children, icon }: { tone?: 'info' | 'warn' | 'danger' | 'sim'; children: ReactNode; icon?: ReactNode }) {
  const Icon = tone === 'danger' ? CircleX : tone === 'warn' ? TriangleAlert : Info;
  return (
    <div className={`notice ${tone}`} role={tone === 'danger' ? 'alert' : 'note'}>
      {icon ?? <Icon size={16} />}
      <div>{children}</div>
    </div>
  );
}

export function Kbd({ children, on }: { children: ReactNode; on?: boolean }) {
  return <kbd className={`kbd ${on ? 'on' : ''}`}>{children}</kbd>;
}

export function Empty({ icon, title, children, action }: { icon?: ReactNode; title: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div className="empty">
      {icon}
      <h3>{title}</h3>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function Dialog({ title, icon, children, footer, onClose }: { title: string; icon?: ReactNode; children: ReactNode; footer: ReactNode; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  // Callers pass a fresh onClose on every render (snapshots re-render ~10–20×/s).
  // Reading it through a ref keeps the effect below mount-only: re-running it would
  // steal focus each render and cancel any HoldButton inside the dialog.
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    ref.current?.querySelector<HTMLElement>('button, input, select')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      prev?.focus?.();
    };
  }, []);
  return (
    <div className="backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} ref={ref}>
        <div className="dialog-head">
          {icon}
          <h2>{title}</h2>
          <span className="spacer" />
          <Button variant="ghost" size="sm" icon={<X size={16} />} aria-label="Close dialog" onClick={onClose} />
        </div>
        <div className="dialog-body">{children}</div>
        <div className="dialog-foot">{footer}</div>
      </div>
    </div>
  );
}

export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  danger,
  onConfirm,
  onClose
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title={title}
      icon={<TriangleAlert size={18} className={danger ? 'text-danger' : 'text-warn'} />}
      onClose={onClose}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <Button
            variant={danger ? 'danger' : 'primary'}
            onClick={() => {
              onConfirm();
              onClose();
            }}
          >
            {confirmLabel}
          </Button>
        </>
      }
    >
      {children}
    </Dialog>
  );
}

/**
 * Press-and-hold confirmation for deliberate actions (arming, e-stop reset).
 * Releasing early, leaving the button or losing focus cancels.
 */
export function HoldButton({
  holdMs,
  onConfirm,
  children,
  variant = 'primary',
  disabled,
  icon,
  size,
  label
}: {
  holdMs: number;
  onConfirm: () => void;
  children: ReactNode;
  variant?: BtnVariant;
  disabled?: boolean;
  icon?: ReactNode;
  size?: 'sm' | 'lg';
  label: string;
}) {
  const [progress, setProgress] = useState(0);
  const raf = useRef(0);
  const start = useRef(0);

  const cancel = () => {
    cancelAnimationFrame(raf.current);
    setProgress(0);
  };
  const begin = () => {
    if (disabled) return;
    start.current = performance.now();
    const step = () => {
      const p = Math.min(1, (performance.now() - start.current) / holdMs);
      setProgress(p);
      if (p >= 1) {
        setProgress(0);
        onConfirm();
        return;
      }
      raf.current = requestAnimationFrame(step);
    };
    raf.current = requestAnimationFrame(step);
  };
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  return (
    <button
      type="button"
      className={`btn ${variant} ${size ?? ''} block hold-btn`}
      disabled={disabled}
      aria-label={label}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        begin();
      }}
      onPointerUp={cancel}
      onPointerCancel={cancel}
      onLostPointerCapture={cancel}
      onKeyDown={(e) => {
        if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
          e.preventDefault();
          e.stopPropagation();
          begin();
        }
      }}
      onKeyUp={cancel}
      onBlur={cancel}
      style={{ ['--hold' as string]: progress }}
    >
      <span className="hold-fill" aria-hidden />
      {icon && <span style={{ display: 'inline-flex' }}>{icon}</span>}
      <span>{children}</span>
    </button>
  );
}

export function Toasts() {
  const toasts = useToasts();
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.kind}`} role={t.kind === 'error' ? 'alert' : 'status'}>
          {t.kind === 'error' ? <CircleX size={16} /> : t.kind === 'success' ? <CircleCheck size={16} /> : <Info size={16} />}
          <div style={{ flex: 1 }}>{t.text}</div>
          <button className="btn ghost sm icon" aria-label="Dismiss notification" onClick={() => dismissToast(t.id)}>
            <X size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
