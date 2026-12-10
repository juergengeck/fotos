interface BreadcrumbItem {
    key: string;
    label: string;
    onClick?: () => void;
}

interface GalleryBreadcrumbsProps {
    items: BreadcrumbItem[];
    summary?: string;
}

export function GalleryBreadcrumbs({ items, summary }: GalleryBreadcrumbsProps) {
    return (
        <div className="sticky top-0 z-20 border-b border-line-subtle bg-canvas/90 backdrop-blur-md">
            <div className="flex min-h-11 items-center gap-3 px-3 py-2">
                <nav
                    aria-label="Breadcrumb"
                    className="hide-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto text-xs uppercase tracking-[0.18em]"
                >
                    {items.map((item, index) => {
                        const isCurrent = index === items.length - 1;
                        const content = (
                            <span className={`block max-w-[14rem] truncate ${isCurrent ? 'text-ink font-medium' : 'text-ink-muted'}`}>
                                {item.label}
                            </span>
                        );

                        return (
                            <div key={item.key} className="flex items-center gap-1 shrink-0">
                                {index > 0 && (
                                    <span className="text-ink-muted" aria-hidden="true">
                                        /
                                    </span>
                                )}
                                {item.onClick ? (
                                    <button
                                        type="button"
                                        onClick={item.onClick}
                                        className="rounded-full px-1.5 py-0.5 transition-colors hover:bg-hover hover:text-ink"
                                    >
                                        {content}
                                    </button>
                                ) : (
                                    <span className="px-1.5 py-0.5">{content}</span>
                                )}
                            </div>
                        );
                    })}
                </nav>
                {summary ? (
                    <div className="shrink-0 text-xs uppercase tracking-[0.18em] text-ink-muted">
                        {summary}
                    </div>
                ) : null}
            </div>
        </div>
    );
}
