'use client';

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { cn } from '@/lib/utils';

interface DialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  size?: 'sm' | 'md' | 'lg';
}

const SIZES = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-2xl',
} as const;

const FOOTER = cn(
  'flex flex-wrap justify-end gap-2.5 border-t border-border/25 px-6 py-3.5',
  // The muted wash, mixed to a solid so nothing shows through a pinned row.
  'bg-[color-mix(in_oklab,var(--color-surface-muted)_30%,var(--color-surface))]',
);

/**
 * The button row of a form that keeps its own submit button. Put it last in
 * the form: it stays at the bottom of the dialog while the fields scroll, so
 * it looks and behaves like `footer`. The negative offsets undo the padding of
 * the dialog's body, which sticky positioning would otherwise stop short of.
 */
export function DialogActions({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div data-dialog-actions className={cn(FOOTER, 'sticky -bottom-5 z-10 -mx-6 -mb-5', className)}>
      {children}
    </div>
  );
}

/**
 * Built on the native <dialog> element, so focus trapping, Esc handling and
 * inertness of the background come from the platform rather than a JS library.
 */
export function Dialog({ open, onClose, title, description, children, footer, size = 'md' }: DialogProps) {
  const ref = useRef<HTMLDialogElement>(null);
  // One page can hold several dialogs; each needs its own title id.
  const titleId = useId();

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    if (open && !element.open) {
      element.showModal();
    } else if (!open && element.open) {
      element.close();
    }
  }, [open]);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;

    // Fires for Esc as well as programmatic close — keeps React state in sync.
    const handleClose = () => onClose();
    element.addEventListener('close', handleClose);
    return () => element.removeEventListener('close', handleClose);
  }, [onClose]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onClick={(event) => {
        // Clicking the ::backdrop reports the <dialog> itself as the target.
        if (event.target === ref.current) onClose();
      }}
      className={cn(
        // `m-auto` is load-bearing. A modal <dialog> is centred by the user
        // agent's own `margin: auto`, which Tailwind's preflight resets to
        // `margin: 0` along with every other element's — which is why every
        // modal in the app opened pinned to the top-left corner.
        'm-auto w-[calc(100vw-2rem)] rounded-2xl border border-border/60 bg-surface p-0 text-ink shadow-[0_10px_40px_rgba(0,0,0,0.06)]',
        'backdrop:bg-black/25 backdrop:backdrop-blur-xs',
        SIZES[size],
      )}
    >
      <div className="flex items-start justify-between gap-4 border-b border-border/25 px-6 py-4">
        <div>
          <h2 id={titleId} className="text-sm font-semibold tracking-tight text-ink">
            {title}
          </h2>
          {description && <p className="mt-1 text-xs text-ink-muted">{description}</p>}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close dialog"
          className="-mr-1 -mt-1 rounded-full p-2.5 text-ink-subtle sm:p-1.5 transition-colors hover:bg-surface-muted hover:text-ink cursor-pointer"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="max-h-[65vh] overflow-y-auto px-6 py-5 scrollbar-thin has-[[data-dialog-actions]]:scroll-pb-32">{children}</div>

      {footer && (
        <div className={FOOTER}>
          {footer}
        </div>
      )}
    </dialog>
  );
}
