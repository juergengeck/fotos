import {useState, type ReactNode} from 'react';

export interface CollapsibleSectionProps {
    label: string;
    defaultOpen?: boolean;
    open?: boolean;
    onOpenChange?: (open: boolean) => void;
    actions?: ReactNode;
    contentClassName?: string;
    children: ReactNode;
}

export function CollapsibleSection({
    label,
    defaultOpen = true,
    open: controlledOpen,
    onOpenChange,
    actions,
    contentClassName,
    children,
}: CollapsibleSectionProps) {
    const [uncontrolledOpen, setUncontrolledOpen] = useState(defaultOpen);
    const isOpen = controlledOpen ?? uncontrolledOpen;

    const handleToggle = () => {
        const next = !isOpen;
        if (controlledOpen === undefined) {
            setUncontrolledOpen(next);
        }
        onOpenChange?.(next);
    };

    return (
        <div>
            <div className="flex items-center justify-between gap-2">
                <button
                    type="button"
                    onClick={handleToggle}
                    aria-expanded={isOpen}
                    className="flex min-w-0 flex-1 items-center gap-1 text-left text-xs text-ink-muted uppercase tracking-wider font-medium hover:text-ink transition-colors"
                >
                    <IconChevronDown className={`w-3 h-3 shrink-0 transition-transform ${isOpen ? '' : '-rotate-90'}`} />
                    <span className="truncate">{label}</span>
                </button>
                {actions ? <div className="flex shrink-0 items-center">{actions}</div> : null}
            </div>
            {isOpen && (
                <div className={contentClassName ? `mt-1.5 ${contentClassName}` : 'mt-1.5'}>
                    {children}
                </div>
            )}
        </div>
    );
}

function IconChevronDown({className}: {className?: string}) {
    return (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
            <path d="m6 9 6 6 6-6" />
        </svg>
    );
}
