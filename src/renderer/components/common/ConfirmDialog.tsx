import { useEffect, useRef } from 'react';

/**
 * Small yes/no dialog. Escape or clicking outside cancels; the confirm
 * button takes focus so Enter confirms.
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  busyLabel,
  busy = false,
  danger = false,
  confirmDisabled = false,
  autoFocusConfirm = true,
  onConfirm,
  onCancel,
}: {
  title: string;
  children: React.ReactNode;
  confirmLabel: string;
  busyLabel?: string;
  busy?: boolean;
  danger?: boolean;
  /** Disable only the confirm button (e.g. until a choice is made). */
  confirmDisabled?: boolean;
  /** Focus the confirm button on open (default); turn off when the body has its own input. */
  autoFocusConfirm?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}): React.ReactElement {
  const confirmRef = useRef<HTMLButtonElement>(null);

  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;

  // Focus once on open — not on every re-render.
  useEffect(() => {
    if (autoFocusConfirm) confirmRef.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        cancelRef.current();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-black/60 p-6 backdrop-blur-sm"
      onClick={onCancel}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="w-full max-w-sm rounded-xl border border-ne-line bg-ne-bg1 p-5 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-sm font-semibold text-ne-ink">{title}</h3>
        <div className="mt-2 space-y-2 text-xs leading-relaxed text-ne-ink-dim">{children}</div>
        <div className="mt-5 flex justify-end gap-2">
          <button
            type="button"
            onClick={onCancel}
            disabled={busy}
            className="rounded-md px-3 py-1.5 text-xs text-ne-ink-dim transition-colors hover:bg-ne-bg2 hover:text-ne-ink"
          >
            Cancel
          </button>
          <button
            ref={confirmRef}
            type="button"
            onClick={onConfirm}
            disabled={busy || confirmDisabled}
            className={`rounded-md px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-50 ${
              danger
                ? 'bg-ne-sable text-ne-bg0 hover:opacity-90'
                : 'bg-gradient-to-b from-ne-brass-hi to-ne-brass text-ne-bg0 hover:opacity-90'
            }`}
          >
            {busy ? (busyLabel ?? confirmLabel) : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
