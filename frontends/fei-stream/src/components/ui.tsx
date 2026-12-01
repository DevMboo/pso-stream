import { useEffect, useRef, type ReactNode } from "react";
import type { IconType } from "react-icons";
import { FiLoader } from "react-icons/fi";
import type { StreamState } from "../app/types";
import { STATE_LABEL } from "../app/format";

export function Avatar({ src, name, size = 32 }: { src: string | undefined; name: string; size?: number }) {
  const initial = name.trim().charAt(0).toUpperCase() || "?";
  return src ? (
    <img src={src} alt="" width={size} height={size} referrerPolicy="no-referrer" className="shrink-0 rounded-full bg-surface-2 object-cover" style={{ width: size, height: size }} />
  ) : (
    <span aria-hidden="true" className="grid shrink-0 place-items-center rounded-full bg-surface-2 text-xs font-semibold text-muted" style={{ width: size, height: size }}>{initial}</span>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <span role="status" className="inline-flex items-center gap-2 text-sm text-muted">
      <FiLoader className="h-4 w-4 animate-spin" aria-hidden="true" />
      <span>{label}</span>
    </span>
  );
}

const TONE: Record<StreamState, string> = {
  CREATED: "bg-surface-2 text-muted", WAITING_CAPTURE: "bg-surface-2 text-warn", LIVE: "bg-bad text-white", RECONNECTING: "bg-warn text-black",
  ENDING: "bg-surface-2 text-muted", ENDED: "bg-surface-2 text-muted", EXPIRED: "bg-surface-2 text-muted", FAILED: "bg-surface-2 text-bad",
};

export function StateBadge({ state }: { state: StreamState }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded px-2 py-0.5 text-xs font-bold uppercase tracking-wide ${TONE[state]}`}>
      {state === "LIVE" ? <span className="live-dot bg-white" aria-hidden="true" /> : null}
      {STATE_LABEL[state]}
    </span>
  );
}

/** A full-panel state: loading, empty, denied, error, ended... */
export function StatePanel({ icon: Icon, title, children, tone = "text-muted", actions }: { icon: IconType; title: string; children?: ReactNode; tone?: string; actions?: ReactNode }) {
  return (
    <section role="status" aria-live="polite" className="card mx-auto mt-10 w-full max-w-lg p-8 text-center">
      <Icon className={`mx-auto h-10 w-10 ${tone}`} aria-hidden="true" />
      <h1 className="mt-4 text-lg font-semibold">{title}</h1>
      {children ? <div className="mt-2 text-sm text-muted">{children}</div> : null}
      {actions ? <div className="mt-6 flex flex-wrap justify-center gap-3">{actions}</div> : null}
    </section>
  );
}

/** Accessible confirmation (native <dialog>: focus trapped, Escape closes). */
export function ConfirmDialog({ open, title, children, confirmLabel, onConfirm, onCancel, danger }: { open: boolean; title: string; children: ReactNode; confirmLabel: string; onConfirm(): void; onCancel(): void; danger?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} onCancel={(e) => { e.preventDefault(); onCancel(); }} aria-labelledby="confirm-title" className="card m-auto w-[min(28rem,calc(100vw-2rem))] p-6 text-fg backdrop:bg-black/70">
      <h2 id="confirm-title" className="text-lg font-semibold">{title}</h2>
      <div className="mt-2 text-sm text-muted">{children}</div>
      <div className="mt-6 flex justify-end gap-3">
        <button type="button" className="btn btn-secondary" onClick={onCancel} autoFocus>Cancelar</button>
        <button type="button" className={`btn ${danger ? "btn-danger" : "btn-primary"}`} onClick={onConfirm}>{confirmLabel}</button>
      </div>
    </dialog>
  );
}

export function Stat({ label, value, icon: Icon }: { label: string; value: ReactNode; icon?: IconType }) {
  return (
    <div className="flex min-w-0 items-center gap-3 rounded-pso bg-surface-2 px-3 py-2">
      {Icon ? <Icon className="h-4 w-4 shrink-0 text-muted" aria-hidden="true" /> : null}
      <div className="min-w-0">
        <div className="text-[11px] font-semibold uppercase tracking-wide text-muted">{label}</div>
        <div className="truncate text-sm font-medium">{value}</div>
      </div>
    </div>
  );
}
