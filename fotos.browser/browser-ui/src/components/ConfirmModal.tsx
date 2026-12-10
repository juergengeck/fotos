import { useCallback, useEffect, useId, useRef, useState } from 'react';

export interface ConfirmModalProps {
    open: boolean;
    title: string;
    message: string;
    confirmLabel?: string;
    cancelLabel?: string;
    isDestructive?: boolean;
    onConfirm: () => void | Promise<void>;
    onCancel: () => void;
}

export function ConfirmModal({
    open,
    title,
    message,
    confirmLabel = 'Confirm',
    cancelLabel = 'Cancel',
    isDestructive = false,
    onConfirm,
    onCancel,
}: ConfirmModalProps) {
    const confirmRef = useRef<HTMLButtonElement>(null);
    const cancelRef = useRef<HTMLButtonElement>(null);
    const dialogRef = useRef<HTMLDivElement>(null);
    const previouslyFocusedRef = useRef<HTMLElement | null>(null);
    const titleId = useId();
    const descriptionId = useId();
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Preserve the invoking control and focus the safer action on open.
    useEffect(() => {
        if (!open) return;
        setPending(false);
        setError(null);
        previouslyFocusedRef.current = document.activeElement instanceof HTMLElement
            ? document.activeElement
            : null;
        const frame = requestAnimationFrame(() => cancelRef.current?.focus());
        return () => {
            cancelAnimationFrame(frame);
            const previous = previouslyFocusedRef.current;
            previouslyFocusedRef.current = null;
            if (previous?.isConnected) previous.focus();
        };
    }, [open]);

    const handleConfirm = useCallback(async () => {
        if (pending) return;
        setPending(true);
        setError(null);
        try {
            await onConfirm();
        } catch (confirmError) {
            setError(confirmError instanceof Error ? confirmError.message : String(confirmError));
            setPending(false);
        }
    }, [onConfirm, pending]);

    // Close on Escape
    useEffect(() => {
        if (!open) return;
        const handler = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                if (pending) return;
                e.stopPropagation();
                onCancel();
            }
        };
        window.addEventListener('keydown', handler, true);
        return () => window.removeEventListener('keydown', handler, true);
    }, [open, onCancel, pending]);

    // Trap focus within the modal
    const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
        if (e.key !== 'Tab') return;
        const focusable = dialogRef.current?.querySelectorAll<HTMLElement>(
            'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])',
        );
        if (!focusable || focusable.length === 0) return;

        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (e.shiftKey) {
            if (document.activeElement === first) {
                e.preventDefault();
                last.focus();
            }
        } else {
            if (document.activeElement === last) {
                e.preventDefault();
                first.focus();
            }
        }
    }, []);

    if (!open) return null;

    return (
        <div
            className="fixed inset-0 z-[100] flex items-center justify-center bg-scrim backdrop-blur-sm animate-[fadeIn_150ms_ease]"
            onClick={pending ? undefined : onCancel}
            role="presentation"
        >
            {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
            <div
                ref={dialogRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby={titleId}
                aria-describedby={descriptionId}
                className="w-full max-w-sm mx-4 rounded-xl border border-line bg-card p-5 shadow-float animate-[fadeIn_150ms_ease]"
                onClick={e => e.stopPropagation()}
                onKeyDown={handleKeyDown}
            >
                <h2
                    id={titleId}
                    className="font-display text-base font-semibold text-ink"
                >
                    {title}
                </h2>
                <p id={descriptionId} className="mt-2 text-xs leading-relaxed text-ink-secondary">
                    {message}
                </p>
                {error && (
                    <p role="alert" className="mt-3 rounded-md border border-danger-border bg-danger-soft px-3 py-2 text-xs leading-relaxed text-danger-fg">
                        {error}
                    </p>
                )}

                <div className="mt-5 flex items-center justify-end gap-2">
                    <button
                        ref={cancelRef}
                        type="button"
                        onClick={onCancel}
                        disabled={pending}
                        className="min-h-11 rounded-md border border-line bg-subtle px-4 py-2 text-xs text-ink-secondary transition-colors hover:bg-hover hover:text-ink"
                    >
                        {cancelLabel}
                    </button>
                    <button
                        ref={confirmRef}
                        type="button"
                        onClick={() => { void handleConfirm(); }}
                        disabled={pending}
                        className={`min-h-11 rounded-md px-4 py-2 text-xs font-medium transition-colors ${
                            isDestructive
                                ? 'bg-danger text-white hover:bg-danger-hover'
                                : 'bg-accent text-ink-on-accent hover:bg-accent-hover'
                        }`}
                    >
                        {pending ? 'Applying…' : confirmLabel}
                    </button>
                </div>
            </div>
        </div>
    );
}
